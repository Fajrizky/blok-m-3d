#!/usr/bin/env node
// verify.mjs — smoke test mandiri untuk blok-m-3d (zero-dependency, Node 18+).
// Tidak bergantung pada manifest eksternal: semua ekspektasi diturunkan dari isi public/ saat ini.
//
// Yang dicek:
//   1. Coverage  : semua aset yang direferensikan HTML/JS/CSS ada di public/
//   2. HTTP      : server lokal (port ephemeral)
//        - semua file public/ dilayani 200 dengan sha256 identik dengan file di disk
//        - routing locale /, /en, /fr, /jp, /id + halaman SPA → 200 + index locale benar + <html lang>
//        - /{en,fr,jp,id}/404 (dan sub-path) → 404 + index locale
//        - path/aset yang tidak ada → SPA fallback 200 index.html
//        - Range (bytes=0-99, suffix, invalid 416), HEAD, POST 405, path traversal aman
//
// Pemakaian: node scripts/verify.mjs   (exit 0 = semua lulus)

import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
}

async function walk(dir, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full, base)));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

async function extractRefs() {
  const refs = new Map(); // path -> sumber
  const add = (p, src) => {
    if (!p) return;
    p = p.split('#')[0].split('?')[0].replace(/[),.;]+$/, '');
    if (!p.startsWith('/')) return;
    try { p = decodeURIComponent(p); } catch { return; }
    if (!refs.has(p)) refs.set(p, src);
  };

  // HTML (semua index locale)
  for (const name of ['index.html', 'index-fr.html', 'index-jp.html', 'index-id.html']) {
    const html = await readFile(path.join(PUBLIC, name), 'utf8');
    for (const m of html.matchAll(/(?:href|src)=["']?(\/[^"'\s>]+)/g)) add(m[1], name);
  }

  // JS bundles
  for (const name of await readdir(path.join(PUBLIC, 'js'))) {
    if (!name.endsWith('.js')) continue;
    const js = await readFile(path.join(PUBLIC, 'js', name), 'utf8');
    for (const m of js.matchAll(/["'`](\/assets\/[^"'`\\\n]+)["'`]/g)) add(m[1], `js/${name}`);
    // Referensi di dalam string JSON yang di-escape: \"image\":\"/assets/...\"
    for (const m of js.matchAll(/\\"(\/assets\/[^"\\\n]+)\\"/g)) add(m[1], `js/${name}`);
    for (const m of js.matchAll(/["'`]((?:img|media)\/[^"'`\\\n]+)["'`]/g)) add('/' + m[1], `js/${name}`);
    for (const m of js.matchAll(/["']([a-f0-9]{32}\.glb)["']/g)) add('/' + m[1], `js/${name}`);
  }

  // CSS
  for (const name of await readdir(path.join(PUBLIC, 'css'))) {
    if (!name.endsWith('.css')) continue;
    const css = await readFile(path.join(PUBLIC, 'css', name), 'utf8');
    for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) add(m[1], `css/${name}`);
  }
  return refs;
}

async function main() {
  console.log('1) Coverage referensi aset (HTML/JS/CSS → public/)');
  const diskFiles = (await walk(PUBLIC)).sort();
  const diskSet = new Set(diskFiles);
  const refs = await extractRefs();
  const missing = [...refs].filter(([ref]) => !diskSet.has(ref.replace(/^\/+/, ''))).map(([ref, src]) => `${ref} (${src})`);
  check(`semua ${refs.size} referensi aset ada di public/`, missing.length === 0, missing.slice(0, 8).join('; '));
  console.log(`       file di public/: ${diskFiles.length} · referensi: ${refs.size} (assets: ${[...refs.keys()].filter((p) => p.startsWith('/assets/')).length}, img: ${[...refs.keys()].filter((p) => p.startsWith('/img/')).length}, media: ${[...refs.keys()].filter((p) => p.startsWith('/media/')).length}, glb: ${[...refs.keys()].filter((p) => p.endsWith('.glb')).length})`);

  // Hash file di disk (dipakai untuk membandingkan body HTTP)
  const diskHash = new Map();
  for (const rel of diskFiles) {
    const buf = await readFile(path.join(PUBLIC, rel));
    diskHash.set(rel, { bytes: buf.length, sha256: sha256(buf) });
  }

  console.log('\n2) HTTP smoke test (server lokal)');
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const urlForFile = (rel) =>
    rel === 'index.html' ? '/'
      : rel === 'index-fr.html' ? '/fr'
      : rel === 'index-jp.html' ? '/jp'
      : rel === 'index-id.html' ? '/id'
      : '/' + rel.split('/').map(encodeURIComponent).join('/');

  try {
    // 2a. Semua file di public/ dilayani 200 + sha256 identik dengan disk
    let httpBad = 0;
    for (const rel of diskFiles) {
      const res = await fetch(base + urlForFile(rel));
      const buf = Buffer.from(await res.arrayBuffer());
      const want = diskHash.get(rel);
      const ct = res.headers.get('content-type') || '';
      const ok = res.status === 200 && buf.length === want.bytes && sha256(buf) === want.sha256
        && !(rel.endsWith('.glb') && !ct.includes('text/plain'));
      if (!ok) {
        httpBad++;
        if (httpBad <= 5) console.log(`     HTTP mismatch: ${rel} status=${res.status} bytes=${buf.length} ct=${ct}`);
      }
    }
    check(`semua ${diskFiles.length} file di public/ dilayani 200 + sha256 identik`, httpBad === 0, `${httpBad} gagal`);

    // 2b. Routing locale + halaman SPA
    const htmlChecks = [
      ['/', 200, 'index.html', 'en'],
      ['/en', 200, 'index.html', 'en'],
      ['/fr', 200, 'index-fr.html', 'fr'],
      ['/jp', 200, 'index-jp.html', 'jp'],
      ['/id', 200, 'index-id.html', 'id'],
      ['/en/history', 200, 'index.html', 'en'],
      ['/en/contact', 200, 'index.html', 'en'],
      ['/en/legal-notice', 200, 'index.html', 'en'],
      ['/fr/histoire', 200, 'index-fr.html', 'fr'],
      ['/id/history', 200, 'index-id.html', 'id'],
      ['/id/legal-notice', 200, 'index-id.html', 'id'],
      ['/en/vin/sainte-anne', 200, 'index.html', 'en'],
      ['/en/vin/sainte-anne/details', 200, 'index.html', 'en'],
      ['/en/parcelles/les-oriseaux/details', 200, 'index.html', 'en'],
      ['/en/temporary-nav', 200, 'index.html', 'en'],
      ['/en/404', 404, 'index.html', 'en'],
      ['/fr/404', 404, 'index-fr.html', 'fr'],
      ['/jp/404', 404, 'index-jp.html', 'jp'],
      ['/id/404', 404, 'index-id.html', 'id'],
      ['/en/404/anything', 404, 'index.html', 'en'],
      ['/some/unknown/path', 200, 'index.html', 'en'],
      ['/js/does-not-exist.js', 200, 'index.html', 'en'],
      ['/xx', 200, 'index.html', 'en'],
    ];
    let routeBad = 0;
    for (const [p, wantStatus, wantFile, wantLang] of htmlChecks) {
      const res = await fetch(base + p);
      const buf = Buffer.from(await res.arrayBuffer());
      const text = buf.toString('utf8');
      const ok = res.status === wantStatus
        && sha256(buf) === diskHash.get(wantFile).sha256
        && (res.headers.get('content-type') || '').includes('text/html')
        && text.includes(`<html lang="${wantLang}"`);
      if (!ok) {
        routeBad++;
        console.log(`     route mismatch: ${p} status=${res.status} bytes=${buf.length}`);
      }
    }
    check(`routing SPA + locale (${htmlChecks.length} rute) → status, index locale, dan <html lang> benar`, routeBad === 0, `${routeBad} gagal`);

    // 2c. Range / HEAD / method / traversal
    const mp3 = diskFiles.find((f) => f.startsWith('media/') && f.endsWith('.mp3'));
    const mp3Url = base + '/' + mp3.split('/').map(encodeURIComponent).join('/');
    const mp3Buf = await readFile(path.join(PUBLIC, mp3));
    {
      const res = await fetch(mp3Url, { headers: { Range: 'bytes=0-99' } });
      const buf = Buffer.from(await res.arrayBuffer());
      check('Range bytes=0-99 → 206 + 100 byte benar', res.status === 206 && buf.length === 100 && res.headers.get('content-range') === `bytes 0-99/${mp3Buf.length}` && buf.equals(mp3Buf.subarray(0, 100)), `status=${res.status} len=${buf.length}`);
    }
    {
      const res = await fetch(mp3Url, { headers: { Range: 'bytes=-50' } });
      const buf = Buffer.from(await res.arrayBuffer());
      check('Range suffix bytes=-50 → 206 + 50 byte terakhir', res.status === 206 && buf.length === 50 && buf.equals(mp3Buf.subarray(mp3Buf.length - 50)), `status=${res.status} len=${buf.length}`);
    }
    {
      const res = await fetch(mp3Url, { headers: { Range: 'bytes=99999999999-' } });
      check('Range invalid → 416', res.status === 416, `status=${res.status}`);
    }
    {
      const res = await fetch(base + '/id', { method: 'HEAD' });
      const text = await res.text();
      check('HEAD /id → 200 tanpa body', res.status === 200 && text.length === 0);
    }
    {
      const res = await fetch(base + '/en', { method: 'POST', body: 'x' });
      check('POST /en → 405', res.status === 405, `status=${res.status}`);
    }
    {
      const res = await fetch(base + '/..%2fpackage.json');
      const buf = Buffer.from(await res.arrayBuffer());
      check('path traversal tidak bocor → fallback index.html', res.status === 200 && sha256(buf) === diskHash.get('index.html').sha256);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  console.log(`\nRingkasan: ${pass} lulus, ${fail} gagal`);
  if (fail > 0) {
    console.log('Gagal:');
    for (const f of failures) console.log('  - ' + f);
    process.exit(1);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
