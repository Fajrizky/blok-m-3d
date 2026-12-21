#!/usr/bin/env node
// server.mjs — static server zero-dependency untuk blok-m-3d (Kelurahan Melawai / Blok M 3D).
//   - File statis (js/css/img/media/assets/*.glb) disajikan dengan Range support (audio/video scrubbing).
//   - Semua path yang bukan file → SPA fallback ke index.html (HTTP 200).
//   - /fr* → index-fr.html, /jp* → index-jp.html, /id* → index-id.html; locale lain → index.html (EN).
//   - /{en,fr,jp,id}/404 → index lokal dengan HTTP 404.
//
// Pemakaian: node server.mjs [--port 4173] [--host 0.0.0.0] [--verbose]
// Default host 0.0.0.0 = bisa dibuka dari HP di Wi-Fi yang sama (http://<IP-LAN>:4173).

import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import os from 'node:os';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=UTF-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'application/x-font-woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
  '.glb': 'text/plain', // origin (Apache) menyajikan .glb sebagai text/plain; Three.js GLTFLoader tetap bisa memuat
  '.gltf': 'model/gltf+json',
  '.webmanifest': 'application/manifest+json',
};

const LOCALE_INDEX = {
  en: 'index.html',
  fr: 'index-fr.html',
  jp: 'index-jp.html',
  id: 'index-id.html',
};

function safeDecode(rawPathname) {
  try {
    return decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
}

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function pickIndexFile(publicDir, locale) {
  return path.join(publicDir, LOCALE_INDEX[locale] || LOCALE_INDEX.en);
}

function parseRange(rangeHeader, size) {
  if (!rangeHeader) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!m) return 'invalid';
  const [, startStr, endStr] = m;
  if (startStr === '' && endStr === '') return 'invalid';
  let start;
  let end;
  if (startStr === '') {
    // suffix range: last N bytes
    const suffix = Number(endStr);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startStr);
    end = endStr === '' ? size - 1 : Math.min(Number(endStr), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return 'invalid';
  return { start, end };
}

async function sendFile(req, res, filePath, { status = 200, cacheControl } = {}) {
  const info = await stat(filePath);
  if (!info.isFile()) return false;

  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const size = info.size;
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Last-Modified': info.mtime.toUTCString(),
    'Cache-Control': cacheControl || (ext === '.html' ? 'no-cache' : 'public, max-age=3600'),
  };

  const range = parseRange(req.headers.range, size);
  if (range === 'invalid') {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` });
    res.end();
    return true;
  }

  let start = 0;
  let end = size - 1;
  let statusCode = status;
  if (range) {
    start = range.start;
    end = range.end;
    statusCode = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = end - start + 1;

  res.writeHead(statusCode, headers);
  if (req.method === 'HEAD' || size === 0) {
    res.end();
    return true;
  }
  const stream = createReadStream(filePath, { start, end });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
  return true;
}

export function createAppServer({ publicDir = DEFAULT_PUBLIC_DIR, verbose = false } = {}) {
  const root = path.resolve(publicDir);

  return createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      let pathname;
      try {
        pathname = new URL(req.url, 'http://localhost').pathname;
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }
      const decoded = safeDecode(pathname);
      if (decoded === null || decoded.includes('\0')) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      // 1) Coba file statis (hanya untuk path yang tidak berakhir dengan "/")
      if (!decoded.endsWith('/')) {
        const candidate = path.join(root, path.posix.normalize(decoded));
        if (isInside(root, candidate)) {
          try {
            const info = await stat(candidate);
            if (info.isFile()) {
              if (verbose) console.error(`${req.method} ${pathname} -> 200 file`);
              await sendFile(req, res, candidate);
              return;
            }
          } catch {
            // tidak ada file → lanjut ke SPA fallback
          }
        }
      }

      // 2) SPA fallback: pilih index sesuai locale segmen pertama
      const firstSegment = decoded.split('/').filter(Boolean)[0] || '';
      const locale = Object.hasOwn(LOCALE_INDEX, firstSegment) ? firstSegment : 'en';
      const isNotFound = /^\/(fr|en|jp|id)\/404(\/|$)/.test(decoded);
      const indexFile = pickIndexFile(root, locale);

      if (verbose) console.error(`${req.method} ${pathname} -> ${isNotFound ? 404 : 200} ${path.basename(indexFile)}`);
      const ok = await sendFile(req, res, indexFile, { status: isNotFound ? 404 : 200 });
      if (!ok) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('index.html tidak ditemukan di public/.');
      }
    } catch (err) {
      console.error('server error:', err);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    }
  });
}

function parseCliArgs(argv) {
  const get = (flag, fallback) => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  return {
    port: Number(get('--port', process.env.PORT || 4173)),
    host: get('--host', process.env.HOST || '0.0.0.0'),
    verbose: argv.includes('--verbose'),
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const { port, host, verbose } = parseCliArgs(process.argv.slice(2));
  const server = createAppServer({ verbose });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${port} sudah dipakai. Coba: PORT=${port + 1} npm start`);
    } else {
      console.error(err);
    }
    process.exit(1);
  });
  server.listen(port, host, () => {
    const wildcard = host === '0.0.0.0' || host === '::';
    const lanIps = [];
    for (const list of Object.values(os.networkInterfaces())) {
      for (const n of list || []) {
        if (n && n.family === 'IPv4' && !n.internal) lanIps.push(n.address);
      }
    }
    const ips = wildcard ? lanIps : [host];
    console.log('');
    console.log('  Kelurahan Melawai · Blok M 3D');
    if (wildcard) console.log(`  Local  http://127.0.0.1:${port}/`);
    for (const ip of ips.length ? ips : ['127.0.0.1']) {
      console.log(`  ${wildcard && ip !== '127.0.0.1' ? 'HP     ' : '       '}http://${ip}:${port}/   (EN /fr /jp /id otomatis dari bahasa browser)`);
      console.log(`         http://${ip}:${port}/id`);
    }
    if (wildcard && lanIps.length) {
      console.log(`  Buka dari HP di Wi-Fi yang sama: http://${lanIps[0]}:${port}/`);
    } else if (!wildcard) {
      console.log('  (bind lokal saja — pakai --host 0.0.0.0 agar bisa dibuka dari HP)');
    }
    console.log('');
  });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => server.close(() => process.exit(0)));
  }
}
