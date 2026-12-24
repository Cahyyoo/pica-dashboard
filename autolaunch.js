// autolaunch.js
// Semua yang membuat app ini menyala SENDIRI: task Windows Task Scheduler milik app,
// pembersihan task PICA lama, dan penanda "user sudah menutup app hari ini".
//
// Sengaja dipisah dari main.js dan sengaja tidak menyentuh Electron sama sekali, supaya
// bisa diuji dengan `node` biasa tanpa membuka jendela kiosk fullscreen.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// =========================================================
// PEMICU: SIAPA YANG MENYALAKAN APP
// =========================================================
// Setiap task milik app menyertakan argumen ini di action-nya. Peluncuran TANPA argumen
// ini (shortcut desktop, Start Menu, installer setelah update) dianggap manual dan selalu
// membuka app.
const AUTO_LAUNCH_ARG = '--auto-launch=';

const TRIGGER = Object.freeze({ LOGON: 'logon', DAILY: 'daily', UNLOCK: 'unlock' });

// Pemicu yang DILEWATI kalau hari itu user sudah menutup app. LOGON sengaja tidak ada di
// sini: laptop yang baru dinyalakan selalu membuka app, apa pun yang terjadi sebelumnya.
const SKIPPABLE_TRIGGERS = new Set([TRIGGER.DAILY, TRIGGER.UNLOCK]);

function autoLaunchArg(trigger) {
  return AUTO_LAUNCH_ARG + trigger;
}

// 'logon' | 'daily' | 'unlock', atau null untuk peluncuran manual. Nilai yang tidak dikenal
// juga jatuh ke null: salah membuka app jauh lebih aman daripada salah menolak membukanya.
function getAutoLaunchTrigger(argv) {
  const arg = argv.find((a) => typeof a === 'string' && a.startsWith(AUTO_LAUNCH_ARG));
  if (!arg) return null;
  const value = arg.slice(AUTO_LAUNCH_ARG.length);
  return Object.values(TRIGGER).includes(value) ? value : null;
}

// =========================================================
// PENANDA "USER SUDAH MENUTUP APP HARI INI"
// =========================================================
const STATE_FILE = 'auto-launch-state.json';

// Tanggal LOKAL (bukan toISOString yang UTC): "hari ini" harus berganti tepat tengah malam
// waktu device, bukan jam 08:00 WITA.
function localDateKey(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Dipanggil HANYA saat user menekan Exit App. Tidak pernah throw -- gagal mencatat tidak
// boleh menghalangi app ditutup; akibat terburuknya app terbuka sekali lagi hari itu.
function recordUserExit(userDataDir, now = new Date()) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(
      path.join(userDataDir, STATE_FILE),
      JSON.stringify({ userExitDate: localDateKey(now) })
    );
    return true;
  } catch (err) {
    return false;
  }
}

// Berkas tidak ada / rusak / bentuknya tak dikenal -> null, artinya "belum pernah ditutup".
function readUserExitDate(userDataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(userDataDir, STATE_FILE), 'utf8'));
    return typeof parsed.userExitDate === 'string' ? parsed.userExitDate : null;
  } catch (err) {
    return null;
  }
}

function shouldSkipAutoLaunch(trigger, userDataDir, now = new Date()) {
  return SKIPPABLE_TRIGGERS.has(trigger) && readUserExitDate(userDataDir) === localDateKey(now);
}

// =========================================================
// TASK SCHEDULER: TASK MILIK APP
// =========================================================
// Nama-nama ini BARU dan sengaja berbeda dari task lama ("PICA AutoStart", "PICA from LOCK",
// "PICA Scheduler"): dua yang pertama dibuat dengan hak Administrator, jadi app tidak bisa
// menimpanya lewat /create /f -- memakai ulang namanya berarti pendaftaran selalu ditolak.
const MANAGED_TASKS = Object.freeze([
  { trigger: TRIGGER.LOGON, name: 'PICA Startup' },
  { trigger: TRIGGER.DAILY, name: 'PICA Daily 10AM' },
  { trigger: TRIGGER.UNLOCK, name: 'PICA Unlock' },
]);

const TASK_DESCRIPTION = 'Managed by the PICA app. Do not edit: it is rewritten every time the app starts.';

// Jeda sebelum app dinyalakan setelah login. Meniru jeda alami entri Run registry yang
// digantikan task ini: tanpa jeda, cek backend pertama jalan sebelum WiFi selesai
// tersambung dan app mengira device ada di luar jaringan kantor.
const LOGON_DELAY = 'PT15S';

// Program Windows dipanggil dengan path LENGKAP ke System32, tidak dicari lewat PATH. Dua
// alasan: PATH berbeda-beda antar device (di mesin yang memasang Git, `whoami` bisa jatuh ke
// versi Git yang tidak mengenal /user), dan program yang nanti diberi hak Administrator
// tidak boleh ditentukan oleh isi PATH.
const SYSTEM32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const SCHTASKS = path.join(SYSTEM32, 'schtasks.exe');
const WHOAMI = path.join(SYSTEM32, 'whoami.exe');
const POWERSHELL = path.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// Opsi standar semua pemanggilan perintah di modul ini. execFile (BUKAN exec/shell): argumen
// dikirim sebagai array, tidak pernah dirangkai jadi satu baris perintah. `windowsHide`
// WAJIB: tanpa itu jendela console hitam berkedip di atas app kiosk.
const COMMAND_TIMEOUT_MS = 15000;

// Tidak pernah reject -- kegagalan apa pun dikembalikan sebagai { ok: false }.
function run(file, args, timeout = COMMAND_TIMEOUT_MS) {
  return new Promise((resolve) => {
    try {
      execFile(file, args, { timeout, windowsHide: true }, (error, stdout, stderr) => {
        resolve({ ok: !error, stdout: stdout || '', stderr: (stderr || '').trim() });
      });
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: String(err && err.message ? err.message : err) });
    }
  });
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// Trigger logon dan unlock WAJIB menyebut user-nya. Tanpa <UserId> artinya "any user", dan
// mendaftarkan trigger semacam itu butuh hak Administrator. SID dipakai (bukan nama) karena
// nama akun AzureAD tidak selalu bisa diterjemahkan Windows saat device offline.
function buildTriggerXml(trigger, { userSid, now }) {
  switch (trigger) {
    case TRIGGER.LOGON:
      return `<LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${escapeXml(userSid)}</UserId>
      <Delay>${LOGON_DELAY}</Delay>
    </LogonTrigger>`;
    case TRIGGER.DAILY:
      // StartBoundary tanpa offset/zulu = waktu lokal device (diasumsikan sudah WITA).
      return `<CalendarTrigger>
      <StartBoundary>${localDateKey(now)}T10:00:00</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByDay>
        <DaysInterval>1</DaysInterval>
      </ScheduleByDay>
    </CalendarTrigger>`;
    case TRIGGER.UNLOCK:
      return `<SessionStateChangeTrigger>
      <Enabled>true</Enabled>
      <StateChange>SessionUnlock</StateChange>
      <UserId>${escapeXml(userSid)}</UserId>
    </SessionStateChangeTrigger>`;
    default:
      throw new Error('Pemicu tidak dikenal: ' + trigger);
  }
}

// Dua pengaturan di sini sengaja BERBEDA dari task "PICA Scheduler" lama, dan keduanya
// menyangkut hal yang sama -- Task Scheduler tidak boleh ikut memutuskan kapan app hidup:
//   - Tidak ada <RestartOnFailure>. Dulu 1 menit x3: app yang keluar dengan kode selain 0
//     dinyalakan ulang sendiri, persis kebalikan dari "sudah ditutup ya tetap tertutup".
//   - <ExecutionTimeLimit>PT0S</ExecutionTimeLimit> (tanpa batas). Tanpa elemen ini
//     default-nya 72 jam: app yang dinyalakan task lalu dibiarkan hidup tiga hari
//     dimatikan paksa oleh Task Scheduler.
// <UserId> principal sengaja tidak dicantumkan -- schtasks mengisinya dengan user yang
// mendaftarkan, jadi tidak ada akun yang di-hardcode.
function buildTaskXml({ trigger, exePath, userSid, now = new Date() }) {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>${escapeXml(TASK_DESCRIPTION)}</Description>
  </RegistrationInfo>
  <Triggers>
    ${buildTriggerXml(trigger, { userSid, now })}
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${escapeXml(exePath)}</Command>
      <Arguments>${escapeXml(autoLaunchArg(trigger))}</Arguments>
    </Exec>
  </Actions>
</Task>`;
}

// SID user yang sedang login, atau null. Format keluaran: "domain\nama","S-1-...".
async function getCurrentUserSid() {
  const hasil = await run(WHOAMI, ['/user', '/fo', 'csv', '/nh']);
  const cocok = hasil.stdout.match(/"(S-1-[0-9-]+)"/);
  return cocok ? cocok[1] : null;
}

// Daftarkan (atau timpa, /f) satu task. Mengembalikan true hanya kalau schtasks menerimanya.
async function registerTask(task, { exePath, userSid, log, now = new Date() }) {
  // Nama berkas menyertakan pid: dua instance yang menyala berbarengan saat login tidak
  // boleh saling menimpa XML-nya.
  const xmlPath = path.join(os.tmpdir(), `pica-task-${task.trigger}-${process.pid}.xml`);
  try {
    const xml = buildTaskXml({ trigger: task.trigger, exePath, userSid, now });
    // schtasks /xml WAJIB berkas UTF-16LE + BOM. BOM dibangun lewat fromCharCode (bukan
    // karakter literal di source) supaya tidak hilang kalau berkas ini lewat editor/diff lain.
    await fs.promises.writeFile(xmlPath, Buffer.from(String.fromCharCode(0xFEFF) + xml, 'utf16le'));

    const hasil = await run(SCHTASKS, ['/create', '/tn', task.name, '/xml', xmlPath, '/f']);
    if (hasil.ok) {
      log.info(`[AutoLaunch] Task "${task.name}" terdaftar.`);
    } else {
      log.error(`[AutoLaunch] Gagal mendaftarkan task "${task.name}":`, hasil.stderr);
    }
    return hasil.ok;
  } catch (err) {
    log.error(`[AutoLaunch] Gagal menyiapkan task "${task.name}":`, err);
    return false;
  } finally {
    fs.promises.unlink(xmlPath).catch(() => {}); // best-effort, sisa berkas temp tidak fatal
  }
}

// =========================================================
// TASK SCHEDULER: PEMBERSIHAN TASK PICA LAMA
// =========================================================
// "pica" sebagai KATA, bukan sekadar potongan huruf: task milik program lain seperti
// "Picasa Updater" atau "Typical..." juga mengandung p-i-c-a dan tidak boleh ikut terhapus.
// Batasnya huruf saja, jadi "PICA2", "PICA_v2", dan "pica-system" tetap kena.
const PICA_WORD = /(?<![a-z])pica(?![a-z])/i;

// Nama task di Windows tidak membedakan huruf besar/kecil.
const MANAGED_TASK_PATHS = new Set(MANAGED_TASKS.map((t) => ('\\' + t.name).toLowerCase()));

function isStaleTask(taskPath) {
  return PICA_WORD.test(taskPath) && !MANAGED_TASK_PATHS.has(taskPath.toLowerCase());
}

// Kolom pertama `schtasks /query /fo csv /nh` adalah path lengkap task ("\Nama" atau
// "\Folder\Nama"). Satu task muncul sekali per trigger, karena itu disatukan lewat Set.
function parseTaskPaths(csv) {
  const paths = new Set();
  for (const line of csv.split(/\r?\n/)) {
    const cocok = line.match(/^"((?:[^"]|"")*)"/);
    if (cocok && cocok[1].startsWith('\\')) paths.add(cocok[1].replace(/""/g, '"'));
  }
  return [...paths];
}

// Task PICA lama yang masih ada. Daftar tidak terbaca -> [] (tidak ada yang disentuh).
async function findStaleTasks() {
  // stdout tetap dibaca walau perintahnya melapor gagal: satu task rusak di device membuat
  // schtasks keluar dengan kode error padahal daftar selebihnya utuh.
  const hasil = await run(SCHTASKS, ['/query', '/fo', 'csv', '/nh']);
  return parseTaskPaths(hasil.stdout).filter(isStaleTask);
}

// Hapus yang diizinkan Windows; kembalikan yang DITOLAK. Task buatan Administrator hanya
// memberi user hak baca, jadi penolakan di sini wajar dan bukan error.
async function removeStaleTasks(log) {
  const tertolak = [];
  for (const taskPath of await findStaleTasks()) {
    const hasil = await run(SCHTASKS, ['/delete', '/tn', taskPath, '/f']);
    if (hasil.ok) {
      log.info(`[AutoLaunch] Task lama dihapus: ${taskPath}`);
    } else {
      tertolak.push(taskPath);
      log.warn(`[AutoLaunch] Tidak bisa menghapus ${taskPath} (butuh hak Administrator):`, hasil.stderr);
    }
  }
  return tertolak;
}

// Dipanggil tiap app start. Tidak pernah throw.
//   registered   : { logon, daily, unlock } -- task mana yang berhasil terdaftar
//   stalePending : task PICA lama yang masih ada karena butuh hak Administrator
async function reconcileScheduledTasks({ exePath, log }) {
  const registered = { [TRIGGER.LOGON]: false, [TRIGGER.DAILY]: false, [TRIGGER.UNLOCK]: false };
  try {
    const userSid = await getCurrentUserSid();
    if (!userSid) log.error('[AutoLaunch] SID user tidak terbaca -- task logon & unlock tidak didaftarkan.');

    for (const task of MANAGED_TASKS) {
      if (task.trigger !== TRIGGER.DAILY && !userSid) continue;
      registered[task.trigger] = await registerTask(task, { exePath, userSid, log });
    }

    // Task lama baru dihapus SETELAH ketiga penggantinya terbukti terdaftar. Kalau ada yang
    // gagal, task lama dibiarkan: device tidak boleh berakhir tanpa satu pun task yang
    // menyalakan app -- keadaan itu lebih buruk daripada yang sedang diperbaiki.
    if (!Object.values(registered).every(Boolean)) {
      log.warn('[AutoLaunch] Tidak semua task terdaftar -- task PICA lama dibiarkan apa adanya.');
      return { registered, stalePending: [] };
    }
    return { registered, stalePending: await removeStaleTasks(log) };
  } catch (err) {
    log.error('[AutoLaunch] Gagal merapikan task:', err);
    return { registered, stalePending: [] };
  }
}

// =========================================================
// PEMBERSIHAN DENGAN IZIN ADMINISTRATOR (PROMPT UAC)
// =========================================================
// Prompt UAC menutup sendiri (dianggap ditolak) setelah ~2 menit; batas ini sedikit di atasnya.
const UAC_TIMEOUT_MS = 150000;

// Skrip yang dijalankan dengan hak Administrator. Isinya TETAP: hanya memuat konstanta dari
// berkas ini. Nama task yang ditemukan di device TIDAK pernah disisipkan ke sini -- nama
// task boleh mengandung & % ^ ', dan menyisipkannya ke perintah yang berjalan sebagai
// Administrator akan membuka celah injeksi. Skrip mencari sendiri task-nya dengan aturan
// yang sama dengan isStaleTask().
function buildElevatedCleanupScript() {
  const dipertahankan = MANAGED_TASKS.map((t) => `'\\${t.name}'`).join(', ');
  return [
    `$dipertahankan = @(${dipertahankan})`,
    'Get-ScheduledTask | Where-Object {',
    '  $p = $_.TaskPath + $_.TaskName',
    `  ($p -match '${PICA_WORD.source}') -and ($dipertahankan -notcontains $p)`,
    '} | Unregister-ScheduledTask -Confirm:$false',
  ].join('\n');
}

// Minta izin Administrator lewat prompt UAC standar Windows, lalu hapus task PICA lama.
// Mengembalikan task yang MASIH tersisa -- [] berarti bersih. Hasilnya dibaca ulang dari
// Task Scheduler, bukan dari exit code: user yang menekan "No", prompt yang kedaluwarsa,
// dan skrip yang gagal semuanya berakhir sama, yaitu task-nya masih ada.
async function removeStaleTasksElevated({ log }) {
  // -EncodedCommand (base64 dari UTF-16LE) supaya skrip tidak perlu di-escape berlapis.
  const skrip = Buffer.from(buildElevatedCleanupScript(), 'utf16le').toString('base64');
  const perintah = `Start-Process -FilePath '${POWERSHELL.replace(/'/g, "''")}' `
    + `-ArgumentList '-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand','${skrip}' `
    + '-Verb RunAs -WindowStyle Hidden -Wait';

  const hasil = await run(
    POWERSHELL,
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', perintah],
    UAC_TIMEOUT_MS
  );
  if (!hasil.ok) log.info('[AutoLaunch] Izin Administrator tidak diberikan atau pembersihan gagal:', hasil.stderr);

  const tersisa = await findStaleTasks();
  if (tersisa.length === 0) {
    log.info('[AutoLaunch] Semua task PICA lama sudah dihapus.');
  } else {
    log.warn('[AutoLaunch] Task PICA lama masih tersisa:', tersisa.join(', '));
  }
  return tersisa;
}

module.exports = {
  TRIGGER,
  MANAGED_TASKS,
  autoLaunchArg,
  getAutoLaunchTrigger,
  recordUserExit,
  shouldSkipAutoLaunch,
  reconcileScheduledTasks,
  removeStaleTasksElevated,
  // Diekspor untuk verifikasi, sama seperti keyguard.js / contextmenu.js.
  localDateKey,
  buildTaskXml,
  buildElevatedCleanupScript,
  registerTask,
  getCurrentUserSid,
  parseTaskPaths,
  isStaleTask,
  findStaleTasks,
};
