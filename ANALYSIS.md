# Analisa Teknis — chartogne-taillet.com

Hasil investigasi production build `https://chartogne-taillet.com` (diakses 21 Des 2026).
Situs ini adalah **single-page application Vue 2 dengan pengalaman 3D WebGL**
untuk Champagne Chartogne-Taillet (rumah sampanye di Merfy, Prancis), dibuat oleh
agensi **Immersive Garden** (terlihat di *mentions légales* dan bundle).

> Metode: membaca HTML/JS/CSS bundle yang tersaji publik, directory listing aset,
> crawl headless Chrome untuk semua rute + semua locale, dan pemetaan data di dalam bundle.
> Source code asli tidak tersedia; semua temuan di bawah adalah reverse engineering dari output build.

---

## 1. Ringkasan stack

| Lapisan | Teknologi terdeteksi | Bukti |
|---|---|---|
| Framework UI | **Vue 2.6.11** (runtime-only build) | banner `Vue.js v2.6.11` di `chunk-vendors` |
| Routing | **vue-router 3.3.4**, `mode: "history"` | banner + konfigurasi route di `app.js` |
| i18n | **vue-i18n 8.20.0** (locale `fr`, `en`, `jp`) | banner + blok `JSON.parse(...)` pesan per locale |
| Build tool | **Vue CLI / webpack 4** (`webpackJsonp`, contenthash, prefetch, split vendor) | runtime di `app.js` & nama file `chunk-xxxxxxxx.<hash>.js` |
| 3D | **Three.js** (tree-shaken, era 2020) + `GLTFLoader`, `DRACOLoader`, `KTX2Loader`, `FBXLoader`, `EffectComposer`, `OrbitControls` | simbol loader di `chunk-vendors` |
| Animasi DOM | **GSAP 3.5.1** + **ScrollTrigger** | banner `GSAP 3.5.1` + pemakaian `ScrollTrigger.create` |
| Audio | **howler.js 2.2.0** | banner `howler.js v2.2.0`, 7 file MP3 |
| Utilitas | core-js 3.6.5, **dat.GUI** (debug panel), Stats/memory monitor, custom `Sizes`/`Time`/wheel/event-emitter | string di bundle |
| Backend/host | **PHP 7.3** (SPA fallback + HTML per locale), CDN cache (`x-cdn-cache`, `x-cdn-pop`), Apache/OVH static hosting | response headers; directory listing aktif di `/js/`, `/assets/`, dll. |
| Nama project internal | `chartogne-front` | pesan `<noscript>`: “chartogne-front doesn't work properly without JavaScript” |
| Tanggal deploy build | **18 Jun 2021** (`Last-Modified` aset), copyright 2020 | response header |

Tidak ada framework CSS (Tailwind/Bootstrap), tidak ada state manager (Vuex tidak dipakai),
tidak ada HTTP API — seluruh konten dibundel ke dalam JavaScript.

---

## 2. Arsitektur aplikasi

```
index.html (server: PHP, <div id="app">, meta localized)
├── /css/app.<hash>.css               (36 KB → 5.9 KB compressed-ish, stylesheet global)
├── /js/chunk-vendors.<hash>.js       (1.04 MB — Vue, Router, i18n, GSAP, Three.js, Howler, core-js)
├── /js/app.<hash>.js                 (697 KB — seluruh experience 3D + data konten + komponen inti)
└── lazy chunks (prefetch):
    ├── chunk-465a809c  → History
    ├── chunk-758f07d2  → Contact
    ├── chunk-4c283c3e  → LegalNotice
    ├── chunk-58504092  → TemporaryNav
    ├── chunk-8238b19c  → PageNotFound
    └── chunk-0ca7d334  → Vin (daftar 7 wine)
```

### 2.1 Root & komponen

- `#app` → komponen `App` → memuat `Scene` (canvas WebGL + overlay intro) + layer UI
  (`Menu`, `CookieBanner`, dsb.).
- Halaman konten non-3D (`History`, `Contact`, `Vin`, `LegalNotice`, `404`) adalah
  **komponen lazy-loaded** yang dirender di atas/di samping canvas.
- `ParcelleDetails` dan `VinDetails` memakai **komponen yang sama** (`An`, template detail
  generik dengan prop/route `belongTo`), di-key berdasarkan slug.
- `Scene` membuat instance `Experience` (kelas besar di `app.js`) lalu menempelkannya ke
  `window.experience` (dipakai untuk debugging/otomasi).

### 2.2 Rute (semua ber-prefix locale `fr|en|jp`)

| Path | Name | Komponen | Meta / catatan |
|---|---|---|---|
| `/:locale(fr\|en\|jp)` | `Home` | `Scene` (inline) | `meta.gl` — pengalaman WebGL |
| `/:locale/history` & alias `/:locale(fr)/histoire` | `History` | lazy `chunk-465a809c` | `meta.appear` |
| `/:locale/contact` | `Contact` | lazy `chunk-758f07d2` | `meta.gl`, `fadedScene` |
| `/:locale/legal-notice` | `LegalNotice` | lazy `chunk-4c283c3e` | – |
| `/:locale/parcelles/:slug/details` | `ParcelleDetails` | komponen detail | `keyed`, `appear`, `belongTo: Home` |
| `/:locale/vin/:slug` | `Vin` | lazy `chunk-0ca7d334` | `meta.gl`, `fadedScene` |
| `/:locale/vin/:slug/details` | `VinDetails` | komponen detail | `keyed`, `appear`, `belongTo: Vin` |
| `/:locale/temporary-nav` | – | lazy `chunk-58504092` | halaman menu sementara |
| `/:locale/404` | `PageNotFound` | lazy `chunk-8238b19c` | – |
| `/` | redirect | → `/${locale}` | locale dari `navigator.language`; fallback `fr` |
| `*` | redirect | → `/${locale}/404` | `window.location.href` (hard redirect) |

`beforeEnter` pada `Home` mengalihkan ke `e.path` bila rute sebelumnya `PageNotFound`.
`meta.gl` memicu inisialisasi `Experience` 3D; `meta.fadedScene` memakai mode “faded”
(pencil color `#d1cfca`, paper `#fdfcf5`, tanpa sound) untuk Contact & halaman Vin.

### 2.3 Data & state

- **Konten = JSON di dalam bundle** (di-`JSON.parse` saat runtime):
  - 3 locale × (`wines`, `history/contact/common`, `scroll/map/explore/villages`)
  - 36 objek parcelle (12 lieu-dit × 3 locale): `slug, name, lieudit, ground{specifications, description, details, image, underground[]}, wine{name, specifications, packshot, content[], fichetechnique}`
  - 12 parcelle: `les-barres, les-oriseaux, beaux-sens, le-chemin-de-reims, les-grands-champs, les-fontaines, les-brets, le-mont-age, les-alliees, les-couarres, les-heurtes-bises, cote-des-blancs`
  - 7 wine: `sainte-anne, le-rose, orizeaux, les-barres, chemin-de-reims, les-couarres, heurtebise`
- **Tidak ada request API/XHR** ke backend (terverifikasi di crawl — hanya file statis).
- **State global sederhana** di root Vue: `menuOpened`, `needResume`, `cookieAccepted`.
- **localStorage keys**: `cookieAccepted` (cookie banner), `muted` (sound on/off),
  `qualityLevel` (auto quality WebGL), `touch` (deteksi perangkat sentuh).
- Mapping field 3D → slug (`E`): desa `merfy` punya 14 field (0–13), `avize` 12 field
  yang semuanya memetakan ke `cote-des-blancs`. Tiga field Merfy
  (`les-bermonts`, `les-ricordantes`, `le-closet`) tidak punya data parcelle.
- Catatan bug produksi yang ditemukan saat crawl: `/en/vin/<slug>` hanya valid untuk
  7 slug wine. Membuka slug parcelle (mis. `/en/vin/beaux-sens`) memicu
  `TypeError: Cannot read properties of undefined (reading 'type')` di `chunk-0ca7d334`.

---

## 3. Pengalaman 3D (inti situs)

`app.js` berisi engine 3D custom di atas Three.js. Konsepnya: **peta interaktif
desa Merfy & Avize yang digambar seperti sketsa pensil di atas kertas**, dengan
transisi kamera dan audio.

### 3.1 Mode / state machine

Mode yang terlihat di kode: `intro`, `free`, `focus`, `field`, `content`, `outro`, `animated`
(tombol/menu navigasi juga punya state sendiri).

1. **Intro / age gate** — overlay `.intro`: logo, kalimat syarat umur
   (dipecah per huruf, animasi GSAP dengan delay acak), tombol `.enter-button`,
   switcher bahasa FR/EN/JP. Setelah klik → transisi ~1.5 dtk → masuk `free`.
2. **Free / map mode** — kamera bebas melihat terrain desa dari atas, memilih field
   (parcelle) lewat raycast/pointer, tombol map, tombol pindah desa (`Avize`), scroll.
3. **Focus / field** — kamera mendekat ke satu field; partikel & label field muncul.
   `Enter`/klik → `content`.
4. **Content** — transisi ke halaman `ParcelleDetails` (Vue Router push) sambil
   pengalaman WebGL di-pause/di-fade.
5. **Outro** — transisi keluar saat Experience di-destroy (dipanggil `exit()`).

Keyboard: `Enter` (focus → field → content), `Escape` (kembali). Pointer, wheel, dan
touch dideteksi manual (`touch` → `localStorage.touch`).

### 3.2 Resource 3D & tekstur

Dimuat dalam grup `intro`, `rest`, `sounds`:

- **7 model GLB** (root, hashed): model desa, jalan (`streets`), dan bidang sawah/field
  (`field01..field14`) untuk Merfy & Avize. Contoh node GLB: `field01`–`field14`, `streets`.
- **Heightmap / data texture**: `terrainData1`, `terrainData2`, `terrainData3` (per desa) —
  dipakai untuk deformasi/ketinggian terrain, plus `perlin-512x512` untuk noise.
- **Tekstur cat/art**: `paper-256x256` (kertas), `paintingMask`, `clouds`, `preview`
  desa, `reims` (peta Reims), blazon & label domain/hotel, `compassArrow`, `cursorNorth`.
- **Judul & label field di-bake sebagai PNG** (`title.*`, `label.*`, `subTitle.*`) — 28+
  file `img/title.*` untuk nama lieu-dit dan UI.
- **Shader/efek**: custom GLSL (terlihat di bundle), partikel debu/field, instanced mesh
  untuk bangunan desa, `EffectComposer` untuk post-processing.
- **Audio (Howler, 7 MP3)**: `Intro-Scenario2`, `Loop-FreeMode`, `Loop-Parcelle`,
  `Vers carte`, `Change village`, `FM vers AQUA`, `AQUA vers FM` — loop ambient +
  satu-shots transisi. Mute persist di `localStorage.muted`.
- **Quality otomatis**: kelas `Quality` memantau performa lalu menurunkan/menaikkan
  `qualityLevel` (disimpan di localStorage), plus `performanceMonitor`.

### 3.3 Halaman konten

- **History** — scroll narrative (GSAP ScrollTrigger, fade-in per `.text`/`.highlight`),
  gambar besar (`benedictin.png`, `horse.png`, `barrels.png`, `wine-tasting.png`),
  dan `<video muted loop playsinline>` dari `/assets/videos/video-about1.mp4` (26 MB).
- **Vin** — daftar 7 wine (nama + packshot), link ke `/vin/:slug` dan `/vin/:slug/details`.
- **VinDetails / ParcelleDetails** — konten dari JSON (spesifikasi, blok gambar,
  highlight, PDF *fiche technique*), layout long-scroll dengan animasi reveal.
- **Contact** — alamat, telepon, email, Facebook/Instagram, tabel distributor
  Prancis + ekspor per negara.
- **LegalNotice** — HTML panjang (mentions légales FR/EN).

### 3.4 Aset publik (`/assets`)

- **Font**: 5 keluarga/weight (Sabon LT Std Bold/Roman, Sabon Next LT Black Italic,
  Shipley Italic/Regular) × woff + woff2 → 10 file.
- **Gambar**: bouteilles (7), cuve (14), parcelles (7 diagram tanah), raisins (5),
  packshot wine (7), logo, ikon, ilustrasi.
- **PDF fiche technique**: 37 file per wine/locale (EN 14, FR 14, JP 9) — total **408 MB**
  (banyak yang 10–19 MB karena gambar resolusi tinggi).
- **Video**: `video-about1.mp4` (26 MB).

---

## 4. Perilaku server origin (yang ditiru mirror lokal)

| Request | Response origin |
|---|---|
| `/en`, `/en/*` | `200` `index.html` (HTML EN, `<html lang="en">`, meta description EN) |
| `/fr`, `/fr/*` | `200` `index-fr.html` (HTML FR, `lang="fr"`, meta description FR) |
| `/jp`, `/jp/*` | `200` `index-jp.html` (HTML JP, `lang="jp"`, meta description JP) |
| `/`, unknown paths | `200` HTML EN (SPA fallback; bahkan `/js/nope.js` → HTML) |
| `/en/404`, `/fr/404`, `/jp/404`, `/xx/404/x` | `404` + HTML locale terkait |
| file statis | `200` + `Accept-Ranges: bytes` (`Range` → `206`), `Last-Modified` 18 Jun 2021 |
| `/js/`, `/css/`, `/img/`, `/media/`, `/assets/...` | Apache directory listing aktif (index of) |
| header khas | `x-powered-by: PHP/7.3`, `x-cdn-cache`, `x-cdn-request-id`, `x-cdn-pop` |

`index.html` sengaja hanya `<div id="app"></div>` + 2 `<script>` + CSS — tidak ada SSR.
Perbedaan per locale di HTML server hanyalah `<html lang>` dan meta description/og:description.
Canonical & og:url selalu `https://chartogne-taillet.com`.

---

## 5. Inventaris mirror (195 file, 462 MB)

| Kelompok | File | Ukuran |
|---|---:|---:|
| `assets/pdf/{en,fr,jp}` | 37 | 407.85 MB |
| `assets/videos` | 1 | 26.11 MB |
| `assets/images` (termasuk subfolder) | 52 | 15.96 MB |
| `assets/fonts` | 10 | 0.37 MB |
| `assets/chartogne-taillet.png` (og:image) | 1 | 0.16 MB |
| `img/` (webpack emitted) | 61 | 4.22 MB |
| `media/` (MP3) | 7 | 3.13 MB |
| GLB (root) | 7 | 2.46 MB |
| `js/` | 8 | 1.68 MB |
| `css/` | 7 | 0.05 MB |
| HTML (`index*.html`) + favicon | 4 | 0.01 MB |
| **Total** | **195** | **461.99 MB** |

Tanpa PDF, inti situs hanya **±54 MB** (dan yang benar-benar diperlukan agar
halaman utama jalan: ±12 MB JS/CSS/img/glb/audio + 26 MB video untuk History).

Ukuran bundle utama:

| File | Bytes |
|---|---:|
| `js/chunk-vendors.717b7cd1.js` | 1,040,030 |
| `js/app.257ecce9.js` | 697,249 |
| `css/app.9bbe455c.css` | 5,989 |
| lazy chunks | 0.7–6.3 KB each |

---

## 6. Kalau ingin membuat ulang dari nol (blueprint)

1. **Setup**: Vite + Vue 3 (atau Nuxt/Next untuk SEO) + TypeScript; vue-router; vue-i18n
   (3 locale); GSAP + ScrollTrigger; howler; three (GLTFLoader + DRACOLoader/KTX2).
2. **Pipeline aset 3D**: model desa/jalan/field di Blender → export GLB (skala seragam
   ~0.0093 seperti di file asli); buat heightmap `terrainData1..3`; bake judul/label field
   sebagai PNG transparan; siapkan tekstur kertas/perlin/paintingMask.
3. **Engine scene**: kelas `Experience` dengan `Time` (RAF loop), `Sizes` (resize),
   `Camera` (state + tween GSAP), `Renderer` (WebGLRenderer + EffectComposer),
   `Resources` (loader manager, progress → loader screen), `World` → `Villages`
   (`merfy`, `avize`) → `Village` → `Fields` (raycast pick + label + particles).
   State machine mode: `intro → free → focus → field → content → outro`.
4. **Audio**: Howler sprite/loop, crossfade saat pindah mode, ikon mute + localStorage.
5. **UI overlay**: HTML/CSS di atas canvas (bukan di dalam WebGL): menu, tombol map,
   age gate `.intro` dengan animasi huruf, cookie banner, language switcher.
6. **Halaman konten**: route Vue lazy-loaded; detail generik (`ParcelleDetails`/`VinDetails`);
   animasi ScrollTrigger; konten dari JSON statis per locale.
7. **Server/SEO**: SPA fallback ke `index.html`; sajikan HTML dengan `lang` + meta
   description per locale (seperti origin); `404` untuk `/{locale}/404`; header cache
   panjang untuk aset ber-hash; Range support untuk audio/video/PDF.
8. **QA**: crawl semua rute × locale, cek semua aset 200, bandingkan screenshot/DOM.

---

## 7. Temuan menarik / catatan

- Situs tidak memakai SSR — meta description hanya beda per locale di level server;
  konten SPA kosong sebelum JS jalan.
- Semua konten editorial (termasuk 36 objek parcelle dan tabel distributor) ada di dalam
  `app.js` — bundle 697 KB itu sebagian besar data + engine 3D.
- PDF fiche technique sangat berat (sampai 19 MB/file) dan totalnya 408 MB — penyumbang
  88% ukuran situs.
- Directory listing Apache terbuka di origin, sehingga seluruh aset bisa dienumerasi
  persis (dipakai oleh `scripts/mirror.mjs`).
- Beberapa bug produksi ikut ter-mirror apa adanya: rute `/vin/<slug-parcelle>` yang tidak
  valid menghasilkan error runtime, dan 3 field Merfy tidak punya data parcelle.
- `views` dibangun dengan pendekatan “web experience” khas agensi (Immersive Garden):
  WebGL + audio + animasi teks, dengan halaman konten klasik di belakangnya.

---

## 8. Batasan & hak cipta

- Source code asli, file proyek Blender, dan pipeline build internal tidak tersedia;
  analisa di atas berasal dari output build publik.
- Seluruh aset (foto, audio, video, font, model 3D, teks, PDF) adalah milik
  **Chartogne-Taillet / Immersive Garden** dan dilindungi hak cipta. Mirror ini dibuat
  untuk **studi lokal**, bukan untuk dipublikasikan atau didistribusikan ulang.
