# blok-m-3d — Kelurahan Melawai · Blok M 3D

Rebuild 3D **1:1 Kelurahan Melawai / Blok M, Jakarta Selatan** dari data OpenStreetMap
(1.120 bangunan, 381 jalan, 27 ruang hijau, landmark Blok M Square, Pasaraya Grande,
Terminal Blok M, Stasiun MRT Blok M, Menara Sentraya) di atas engine Vue 2 + Three.js +
GSAP + Howler. Palet & aset visual memakai gaya asli Chartogne-Taillet, dengan konten
dan locale **EN / FR / JP / ID**.

- **Zero dependency** — hanya butuh Node.js 18+.
- **Generator deterministik** — `scripts/theme-melawai.mjs` membangun ulang 7 GLB, tekstur
  terrain/jalan, dan pose kamera dari `scripts/melawai-plan.json`.
- Server lokal: SPA fallback, HTML per locale (`/en`, `/fr`, `/jp`, `/id`), 404 localized,
  Range request untuk audio/video.

> Repo publik untuk keperluan studi/edukasi. Engine & sebagian aset (font, audio, gaya
> visual) tetap milik Chartogne-Taillet / Immersive Garden dan dilindungi hak cipta —
> tidak ada lisensi yang diberikan untuk memakai ulang aset tersebut di luar konteks
> pembelajaran.

## Jalankan

```bash
npm start
# atau: npm run dev   /   PORT=8080 npm start

# buka:
#   http://127.0.0.1:4173/en
#   http://127.0.0.1:4173/fr
#   http://127.0.0.1:4173/jp
#   http://127.0.0.1:4173/id

# default bind 0.0.0.0 — server mencetak URL LAN untuk dibuka dari HP di Wi-Fi yang sama.
# mau lokal saja: node server.mjs --host 127.0.0.1
```

Tidak perlu `npm install` — tidak ada dependency.

Halaman Home menampilkan age gate (“.intro”) → klik **Enter** → pengalaman 3D
peta Kelurahan Melawai / Blok M (WebGL), audio ambient, lalu navigasi ke halaman konten.

## Struktur

```
blok-m-3d/
├── server.mjs                # static server zero-dep (SPA fallback, locale HTML, Range, LAN URL)
├── package.json              # scripts: start, dev, verify
├── public/                   # aplikasi 3D (156 file, ~29 MB; termasuk js/a11y.js)
│   ├── index.html            # HTML EN
│   ├── index-fr.html         # HTML FR (<html lang="fr">)
│   ├── index-jp.html         # HTML JP (<html lang="jp">)
│   ├── index-id.html         # HTML ID (<html lang="id">)
│   ├── favicon-melawai.png   # favicon
│   ├── *.glb                 # 7 model 3D (hasil generator Melawai)
│   ├── js/                   # app + vendors + 6 lazy chunks (engine Vue CLI)
│   ├── css/                  # app + chunk css
│   ├── img/                  # 61 tekstur/asset webpack
│   ├── media/                # 7 MP3 (Howler)
│   └── assets/               # fonts, images, videos (og-melawai-blok-m.png, dll)
├── scripts/
│   ├── theme-melawai.mjs     # generator utama: 7 GLB + tekstur + pose kamera (dari melawai-plan.json)
│   ├── theme-blokm.mjs       # varian tema Blok M
│   ├── theme-kebayoran.mjs   # varian tema Kebayoran Baru
│   ├── theme-cyberpunk.mjs   # varian tema cyberpunk
│   ├── melawai-plan.json     # data OSM Kelurahan Melawai (bangunan, jalan, ruang hijau)
│   ├── melawai-field-poses.json
│   ├── glb-originals/        # 7 GLB original sebagai basis generator
│   └── verify.mjs            # smoke test mandiri (coverage + HTTP)
├── ANALYSIS.md               # analisa teknis engine asli Chartogne-Taillet (referensi)
├── DESIGN.md                 # arah desain, dials, palet/typography/motion/a11y + alasan
├── anti-slop/                # audit-001 (temuan) + audit-002 (tindak lanjut)
└── README.md
```

## Perilaku server lokal (`server.mjs`)

| Request | Hasil |
|---|---|
| `/`, `/en`, `/en/...` | `200` `index.html` |
| `/fr`, `/fr/...` | `200` `index-fr.html` |
| `/jp`, `/jp/...` | `200` `index-jp.html` |
| `/id`, `/id/...` | `200` `index-id.html` |
| `/{en,fr,jp,id}/404` (dan sub-path-nya) | `404` + index locale terkait |
| path lain yang bukan file | `200` index.html (SPA fallback) |
| file di `public/` | `200`, `Accept-Ranges: bytes`; `Range` → `206`; `.glb` → `text/plain` |
| method selain GET/HEAD | `405` |

## Scripts

| Perintah | Fungsi |
|---|---|
| `npm start` / `npm run dev` | jalankan server di `0.0.0.0:4173` (`--port`, `--host`, `--verbose` opsional) |
| `npm run verify` | smoke test mandiri: coverage 147 referensi aset, 156 file dilayani 200 + sha256 identik, routing 23 rute locale/404/SPA, Range, HEAD, 405, traversal |
| `node scripts/theme-melawai.mjs` | bangun ulang 7 GLB + tekstur + pose kamera dari `scripts/melawai-plan.json` (jalankan `npm run verify` setelahnya) |

`verify.mjs` tidak memakai manifest eksternal — ekspektasinya diturunkan langsung dari
isi `public/` saat ini, jadi tetap valid setelah regenerasi tema.

## Baca juga

- [`ANALYSIS.md`](ANALYSIS.md) — analisa teknis engine asli Chartogne-Taillet yang
  dipakai project ini: stack & versi library, arsitektur Vue, state machine scene 3D,
  resource WebGL/audio, routing/i18n, perilaku server. (Data 12 parcelle & 7 wine di
  dokumen itu milik situs asli; konten di `public/` sudah diganti materi Blok M.)
- [`DESIGN.md`](DESIGN.md) — arah desain, dials ENERGY/RHYTHM/MOTION, palet, tipografi,
  aturan gerak, aturan aksesibilitas, alasan tiap keputusan, dan override owner.
- [`anti-slop/`](anti-slop/) — audit antislop 20 temuan beserta laporan tindak lanjutnya.
