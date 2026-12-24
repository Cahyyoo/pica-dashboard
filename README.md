# PICA System — Dashboard

Aplikasi desktop (Electron) untuk pelaporan dan pemantauan tindakan korektif (*Corrective Action*) di site tambang. PICA System adalah frontend dari sistem ini — backend-nya ada di repo terpisah, [`pica-backend`](../pica-backend) (NestJS + Prisma + MySQL).

> **Developer baru?** Mulai dari [Developer Guide Book](docs/developer-guide/README.md) (tersedia juga sebagai [PDF](docs/developer-guide/PICA-Developer-Guide.pdf)).

## Fitur Utama

- **Pelaporan Issue** — buat laporan baru lengkap dengan Corrective Action, Priority, Category, dan Due Date.
- **Update Progress** — PIC (Dept Head) mengisi update progres per poin, masing-masing dengan status sendiri (In Progress/Closed).
- **Monitoring Dashboard (MD)** — tabel semua issue dengan filter (status, department, category, tanggal), edit assignment, edit/delete issue, ubah priority/category/due date.
- **Task List (Dept Head)** — daftar tugas milik sendiri, dipilih lewat kartu per Category.
- **Manage Categories (MD)** — tambah/ubah/urutkan/nonaktifkan kategori issue, lengkap dengan **jadwal tampil/sembunyi** (harian/tiap N hari, mingguan per hari, bulanan per tanggal, tiap 3 bulan, tahunan/tiap N bulan, tampil selama N hari). Jadwal bisa di-override per issue (Follow category / Always shown / Custom) dari layar detail. Di luar jendela tampilnya, issue tersembunyi dari Dept Head & KTT dan tidak mengunci Logout; MD tetap melihat semuanya dengan penanda *Hidden* dan filter *Schedule*.
- **Export PDF & Excel** — format Minutes of Meeting (MOM), termasuk arsip MOM.
- **Import Excel** — bulk import issue dari file Excel.
- **Manajemen User & Department** — CRUD akun dan department (khusus MD).
- **Login Activity** — log jam setiap user membuka aplikasi (login manual maupun auto-resume sesi).
- **Kiosk Mode** — berjalan fullscreen terkunci di device site, dengan gerbang koneksi ke server kantor sebelum window ditampilkan.

## Role

| Role | Akses |
|---|---|
| **User** | Buat laporan baru, lihat riwayat laporan sendiri |
| **Dept Head** | Buat laporan, update progress task yang jadi tanggung jawabnya |
| **MD** | Akses penuh: monitoring dashboard, edit/delete issue, manajemen user & department, export, login activity |
| **KTT** | Review semua issue (read-only) |

## Tech Stack

- [Electron](https://www.electronjs.org/) — shell desktop (`nodeIntegration: true`, `contextIsolation: false`)
- Vanilla JS (ES Modules) — tanpa framework frontend
- [jsPDF](https://github.com/parallax/jsPDF) + [jspdf-autotable](https://github.com/simonbengtsson/jsPDF-AutoTable) — export PDF
- [ExcelJS](https://github.com/exceljs/exceljs) — export Excel (perlu cell styling, tidak bisa pakai `xlsx`/SheetJS CE)
- [electron-updater](https://www.electron.build/auto-update) + [electron-log](https://github.com/megahertz/electron-log) — auto-update

## Struktur Proyek

```
├── main.js                 # Entry point Electron (window kiosk, auto-update, gerbang koneksi server)
├── index.html               # Shell HTML, memuat semua view via loadComponent()
├── js/
│   ├── app.js                # Routing view & binding fungsi ke window
│   ├── config.js             # API_URL & auth headers
│   ├── auth.js                # Login, logout, manage user, login activity log
│   ├── issue-action.js        # Submit issue, update progress, edit/delete issue, dsb.
│   ├── issue-dashboard.js     # Render & filter tabel MD Dashboard + Task List Dept Head
│   ├── issue-detail.js        # Halaman detail issue & timeline riwayat
│   ├── issue-pdf.js           # Export PDF (single issue & MOM combined)
│   ├── issue-excel-export.js  # Export Excel (format MOM)
│   ├── issue-import.js        # Import bulk dari Excel
│   ├── issue-guard.js         # Validasi gembok harian (wajib update sebelum logout/exit)
│   ├── issue-state.js         # State global in-memory
│   ├── departements.js        # CRUD department
│   ├── categories.js          # Cache & CRUD kategori (Manage Categories), label & dropdown kategori
│   ├── schedule-form.js       # Form jadwal tampil/sembunyi (dipakai modal kategori & modal jadwal issue)
│   ├── issues.js              # Barrel re-export modul issue-*
│   └── utils.js               # Helper umum (WITA timezone, modal, alert, dll.)
├── views/                   # Fragmen HTML per screen (dimuat dinamis)
│   ├── auth.html
│   ├── menus.html
│   ├── dashboards.html
│   └── modals.html
└── public/                  # Aset statis (CSS, gambar, ikon)
```

## Menjalankan Secara Lokal

Pastikan [`pica-backend`](../pica-backend) sudah jalan (default `http://localhost:3000`), lalu sesuaikan `API_URL` di [`js/config.js`](js/config.js).

```bash
npm install
npm start
```

## Build & Rilis

Installer dibangun dan di-upload oleh **GitHub Actions** ([`.github/workflows/release.yml`](.github/workflows/release.yml)), bukan dari laptop.

1. Naikkan `version` di `package.json` (mis. `2.4.2`), commit, lalu push ke `main`.
2. Buat dan push tag yang sama persis dengan versinya:
   ```bash
   git tag v2.4.2
   git push origin v2.4.2
   ```
3. Pantau di tab **Actions** → workflow **Release** (±5–10 menit). Hasilnya langsung menjadi release aktif di **Releases** (`Cahyyoo/pica-dashboard`) berisi installer `.exe`, `.blockmap`, dan `latest.yml` — kiosk mendapat update pada pengecekan berikutnya.

Tag yang tidak sama dengan `version` di `package.json` membuat workflow berhenti sebelum build. GitHub membangun **persis dari isi repo**, jadi pastikan `API_URL` di `js/config.js` dan `main.js` yang ter-commit menunjuk ke server kantor.

Build di laptop hanya untuk uji coba (tidak meng-upload apa pun):

```bash
npm run build
```

## Catatan

- `API_URL` di `js/config.js` menentukan backend mana yang dipakai (office server vs lokal) — **cek dulu sebelum build/deploy**, jangan sampai keliru arah.
- Semua timestamp ditampilkan dalam zona waktu **WITA (Asia/Makassar, UTC+8)**, terlepas dari timezone device.
- Perubahan schema database dilakukan lewat `pica-backend` (Prisma) — lihat README di repo tersebut untuk detail migrasi.
