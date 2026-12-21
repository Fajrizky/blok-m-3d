// theme-cyberpunk.mjs
// Procedurally regenerates the 3D GLB assets of the mirror with a
// sci-fi / cyberpunk theme. Node names, transforms, mesh sharing, attribute
// layouts and bounding envelopes are preserved so the app's post-processing
// (instancing by mesh, merged particles, exact field mesh names) keeps working.
//
// Usage: node scripts/theme-cyberpunk.mjs
// Originals are read from scripts/glb-originals/ and written to public/.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'scripts', 'glb-originals');
const OUT = path.join(ROOT, 'public');

const VILLAGE_FILES = [
  '63f6cc074e19044a2045a6a581834c5a.glb', // merfy
  'f7ef1271c9def1decd9a4600548e3798.glb', // avize
];
const FIELD_FILES = [
  '4305195214eeb2d34abca1aeacc1e494.glb', // merfy fields
  'af5372209a98e211be69fb17028a498c.glb', // avize fields
];
const PLANT_FILE = '7c53543979b823cd6a7ac4af1851d09f.glb';

// ---------------------------------------------------------------- GLB I/O

function readGlb(file) {
  const buf = fs.readFileSync(file);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB: ' + file);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const binStart = 20 + jsonLen + 8;
  const bin = buf.subarray(binStart, binStart + buf.readUInt32LE(20 + jsonLen));
  return { json, bin };
}

function writeGlb(file, json, bin) {
  let payload = bin;
  const bpad = (4 - (payload.length % 4)) % 4;
  if (bpad) payload = Buffer.concat([payload, Buffer.alloc(bpad)]);
  json.buffers = [{ byteLength: payload.length }];
  let jb = Buffer.from(JSON.stringify(json), 'utf8');
  const jpad = (4 - (jb.length % 4)) % 4;
  if (jpad) jb = Buffer.concat([jb, Buffer.alloc(jpad, 0x20)]);
  const total = 12 + 8 + jb.length + 8 + payload.length;
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(total, 8);
  const jh = Buffer.alloc(8);
  jh.writeUInt32LE(jb.length, 0);
  jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(payload.length, 0);
  bh.writeUInt32LE(0x004e4942, 4);
  fs.writeFileSync(file, Buffer.concat([head, jh, jb, bh, payload]));
}

function readAccessor(json, bin, index) {
  const ac = json.accessors[index];
  const bv = json.bufferViews[ac.bufferView];
  const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[ac.type];
  const base = (bv.byteOffset || 0) + (ac.byteOffset || 0);
  const out = new Float32Array(ac.count * comps);
  if (ac.componentType === 5126) {
    const stride = bv.byteStride || comps * 4;
    for (let i = 0; i < ac.count; i++)
      for (let c = 0; c < comps; c++) out[i * comps + c] = bin.readFloatLE(base + i * stride + c * 4);
  } else if (ac.componentType === 5123) {
    for (let i = 0; i < ac.count; i++) out[i] = bin.readUInt16LE(base + i * 2);
  } else if (ac.componentType === 5125) {
    for (let i = 0; i < ac.count; i++) out[i] = bin.readUInt32LE(base + i * 4);
  } else {
    throw new Error('unsupported componentType ' + ac.componentType);
  }
  return { data: out, comps };
}

// ---------------------------------------------------------------- geometry kit

function newGeo() {
  return { pos: [], norm: [], uv: [], idx: [] };
}

function pushTri(g, a, b, c, ua, ub, uc) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1;
  nx /= l; ny /= l; nz /= l;
  const base = g.pos.length / 3;
  const pts = [a, b, c], uvs = [ua, ub, uc];
  for (let i = 0; i < 3; i++) {
    g.pos.push(pts[i][0], pts[i][1], pts[i][2]);
    g.norm.push(nx, ny, nz);
    g.uv.push(uvs[i][0], uvs[i][1]);
  }
  g.idx.push(base, base + 1, base + 2);
}

// a,b,c,d in CCW order seen from the outside
function quad(g, a, b, c, d) {
  pushTri(g, a, b, c, [0, 0], [1, 0], [1, 1]);
  pushTri(g, a, c, d, [0, 0], [1, 1], [0, 1]);
}

function rotY(px, pz, cx, cz, ang) {
  if (!ang) return [px, pz];
  const cs = Math.cos(ang), sn = Math.sin(ang);
  const dx = px - cx, dz = pz - cz;
  return [cx + dx * cs + dz * sn, cz - dx * sn + dz * cs];
}

// Box with optional tapered top / sheared top / Y rotation, bottom at y.
function box(g, o) {
  const { x = 0, y = 0, z = 0, w, d, h, tw = w, td = d, ox = 0, oz = 0, ry = 0 } = o;
  const hx = w / 2, hz = d / 2, thx = tw / 2, thz = td / 2, y1 = y + h;
  const P = (dx, yy, dz, halfX, halfZ, offX, offZ) => {
    let px = x + dx * halfX + offX, pz = z + dz * halfZ + offZ;
    [px, pz] = rotY(px, pz, x, z, ry);
    return [px, yy, pz];
  };
  const B = (dx, dz) => P(dx, y, dz, hx, hz, 0, 0);
  const T = (dx, dz) => P(dx, y1, dz, thx, thz, ox, oz);
  // front +Z
  quad(g, B(-1, 1), B(1, 1), T(1, 1), T(-1, 1));
  // back -Z
  quad(g, B(1, -1), B(-1, -1), T(-1, -1), T(1, -1));
  // right +X
  quad(g, B(1, 1), B(1, -1), T(1, -1), T(1, 1));
  // left -X
  quad(g, B(-1, -1), B(-1, 1), T(-1, 1), T(-1, -1));
  // top +Y
  if (tw > 1e-5 && td > 1e-5) quad(g, T(-1, 1), T(1, 1), T(1, -1), T(-1, -1));
  // bottom -Y
  quad(g, B(-1, -1), B(1, -1), B(1, 1), B(-1, 1));
}

// Tapered cylinder / cone. r0 bottom radius, r1 top radius; base at y.
function cyl(g, o) {
  const { x = 0, y = 0, z = 0, r0, r1, h, seg = 10, capTop = true, capBottom = false, rot = 0 } = o;
  const y1 = y + h;
  const pt = (r, yy, i) => {
    const a = rot + (i / seg) * Math.PI * 2;
    return [x + r * Math.cos(a), yy, z + r * Math.sin(a)];
  };
  if (r1 <= 1e-6) {
    const apex = [x, y1, z];
    for (let i = 0; i < seg; i++) pushTri(g, pt(r0, y, i), apex, pt(r0, y, i + 1), [0, 0], [0.5, 1], [1, 0]);
  } else {
    for (let i = 0; i < seg; i++) {
      quad(g, pt(r0, y, i), pt(r1, y1, i), pt(r1, y1, i + 1), pt(r0, y, i + 1));
    }
  }
  if (capTop && r1 > 1e-6) {
    const c = [x, y1, z];
    for (let i = 0; i < seg; i++) pushTri(g, c, pt(r1, y1, i + 1), pt(r1, y1, i), [0.5, 0.5], [1, 0.5], [0.5, 0]);
  }
  if (capBottom) {
    const c = [x, y, z];
    for (let i = 0; i < seg; i++) pushTri(g, c, pt(r0, y, i), pt(r0, y, i + 1), [0.5, 0.5], [1, 0.5], [0.5, 0]);
  }
}

// Faceted crystal (two pyramids) centred at (x, cy, z).
function diamond(g, o) {
  const { x = 0, y = 0, z = 0, rx, ry, rz, seg = 4, rot = Math.PI / 4 } = o;
  const top = [x, y + ry, z], bot = [x, y - ry, z];
  const ring = (i) => {
    const a = rot + (i / seg) * Math.PI * 2;
    return [x + rx * Math.cos(a), y, z + rz * Math.sin(a)];
  };
  for (let i = 0; i < seg; i++) {
    pushTri(g, ring(i), top, ring(i + 1), [0, 0], [0.5, 1], [1, 0]);
    pushTri(g, ring(i + 1), bot, ring(i), [0, 0], [0.5, 1], [1, 0]);
  }
}

// Flat filled n-gon plate (for field hover markers). Top at yTop, bottom at yBot.
function plate(g, o) {
  const { x = 0, z = 0, rx, rz, n = 6, yTop = 1, yBot = -1, rot = 0 } = o;
  const ring = (yy, i) => {
    const a = rot + (i / n) * Math.PI * 2;
    return [x + rx * Math.cos(a), yy, z + rz * Math.sin(a)];
  };
  const ct = [x, yTop, z], cb = [x, yBot, z];
  for (let i = 0; i < n; i++) {
    pushTri(g, ct, ring(yTop, i + 1), ring(yTop, i), [0.5, 0.5], [1, 1], [1, 0]);
    pushTri(g, cb, ring(yBot, i), ring(yBot, i + 1), [0.5, 0.5], [1, 0], [1, 1]);
    const a = ring(yBot, i), b = ring(yTop, i), c = ring(yTop, i + 1), d = ring(yBot, i + 1);
    quad(g, a, b, c, d);
  }
}

// Annular n-gon ring band (raised neon frame on top of a field plate).
function ringPlate(g, o) {
  const { x = 0, z = 0, rx, rz, n = 6, yBot, yTop, inner = 0.86, rot = 0 } = o;
  const P = (r, yy, i) => {
    const a = rot + (i / n) * Math.PI * 2;
    return [x + rx * r * Math.cos(a), yy, z + rz * r * Math.sin(a)];
  };
  for (let i = 0; i < n; i++) {
    // top annulus (+Y)
    quad(g, P(1, yTop, i), P(inner, yTop, i), P(inner, yTop, i + 1), P(1, yTop, i + 1));
    // bottom annulus (-Y)
    quad(g, P(1, yBot, i), P(1, yBot, i + 1), P(inner, yBot, i + 1), P(inner, yBot, i));
    // outer wall
    quad(g, P(1, yBot, i), P(1, yTop, i), P(1, yTop, i + 1), P(1, yBot, i + 1));
    // inner wall
    quad(g, P(inner, yBot, i), P(inner, yBot, i + 1), P(inner, yTop, i + 1), P(inner, yTop, i));
  }
}

// ---------------------------------------------------------------- archetypes
// Canonical space: footprint roughly 6x6, ground y=0; fitBounds() maps each
// generated mesh into the original mesh's raw bounding box.

// --- buildings ---
function archMegaTower(g) {
  box(g, { w: 6, d: 6, h: 1.4 });
  box(g, { x: 0.2, y: 1.4, z: -0.1, w: 4.2, d: 4.2, h: 5.2 });
  box(g, { x: 0.2, y: 6.6, z: -0.1, w: 3.2, d: 3.2, h: 1.8 });
  box(g, { x: 0.2, y: 8.4, z: -0.1, w: 1.8, d: 1.8, h: 1.2 });
  cyl(g, { x: 0.2, y: 9.6, z: -0.1, r0: 0.28, r1: 0.04, h: 2.8, seg: 6 });
  box(g, { x: -1.9, y: 1.4, z: 2.05, w: 0.35, d: 0.35, h: 5.6 });
  box(g, { x: 2.3, y: 1.4, z: 2.05, w: 0.35, d: 0.35, h: 5.6 });
  cyl(g, { x: -1.8, y: 1.4, z: -1.6, r0: 0.18, r1: 0.04, h: 4.2, seg: 6 });
  box(g, { y: 0, z: 3.1, w: 3.4, d: 1.0, h: 0.5 });
}

function archTwinTower(g) {
  box(g, { w: 5.6, d: 4.2, h: 0.9 });
  box(g, { x: -1.5, y: 0.9, w: 2.1, d: 2.6, h: 6.2 });
  box(g, { x: 1.5, y: 0.9, w: 2.1, d: 2.6, h: 5.0 });
  box(g, { y: 4.4, w: 3.0, d: 1.0, h: 0.7 });
  box(g, { x: -1.5, y: 7.1, w: 1.2, d: 1.6, h: 0.9 });
  cyl(g, { x: -1.5, y: 8.0, r0: 0.12, r1: 0.02, h: 2.4, seg: 5 });
  cyl(g, { x: 1.5, y: 5.9, r0: 0.22, r1: 0.22, h: 1.1, seg: 8 });
  cyl(g, { x: 1.5, y: 7.0, r0: 0.22, r1: 0.85, h: 0.55, seg: 8, capTop: false });
}

function archArcology(g) {
  cyl(g, { y: 0, r0: 2.9, r1: 2.9, h: 0.7, seg: 12 });
  cyl(g, { y: 0.7, r0: 2.5, r1: 2.3, h: 3.4, seg: 12 });
  cyl(g, { y: 4.1, r0: 2.75, r1: 2.75, h: 0.45, seg: 12 });
  cyl(g, { y: 4.55, r0: 2.0, r1: 1.6, h: 1.6, seg: 12 });
  cyl(g, { y: 6.15, r0: 1.05, r1: 0.9, h: 1.0, seg: 10 });
  cyl(g, { y: 7.15, r0: 0.16, r1: 0.03, h: 2.6, seg: 6 });
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
    box(g, { x: Math.cos(a) * 2.35, z: Math.sin(a) * 2.35, y: 0.7, w: 0.45, d: 1.0, h: 3.6, ry: -a });
  }
}

function archMarketBlock(g) {
  box(g, { w: 5.6, d: 3.6, h: 1.0 });
  box(g, { x: -1.6, y: 1.0, w: 2.2, d: 3.0, h: 1.3 });
  box(g, { x: 0.9, y: 1.0, z: 0.1, w: 2.6, d: 3.2, h: 1.9 });
  box(g, { x: 0.9, y: 2.9, z: 0.1, w: 3.0, d: 3.5, h: 0.22 });
  box(g, { x: -1.6, y: 2.3, w: 2.4, d: 3.2, h: 0.18 });
  box(g, { x: 0.9, y: 3.1, z: 1.5, w: 1.8, d: 0.12, h: 0.7 });
  cyl(g, { x: -2.2, y: 2.48, z: -0.9, r0: 0.28, r1: 0.28, h: 0.5, seg: 8 });
  cyl(g, { x: 2.4, y: 2.48, z: 1.0, r0: 0.28, r1: 0.28, h: 0.5, seg: 8 });
}

function archLeanTower(g) {
  box(g, { w: 5.0, d: 4.6, h: 0.8 });
  box(g, { x: -0.9, y: 0.8, w: 1.2, d: 3.0, h: 6.4 });
  box(g, { x: -0.6, y: 0.8, w: 2.6, d: 2.6, h: 6.4, tw: 2.6, td: 2.6, ox: 1.8 });
  box(g, { x: 1.6, y: 7.2, w: 2.2, d: 2.2, h: 0.5 });
  cyl(g, { x: 1.6, y: 7.7, r0: 0.16, r1: 0.03, h: 2.4, seg: 6 });
  box(g, { x: -0.2, y: 3.2, w: 3.4, d: 3.4, h: 0.25 });
  box(g, { x: 0.3, y: 5.4, w: 3.0, d: 3.0, h: 0.25 });
}

function archFactory(g) {
  box(g, { w: 8.4, d: 5.2, h: 2.8 });
  box(g, { x: -2.4, y: 2.8, w: 3.0, d: 4.2, h: 1.6 });
  cyl(g, { x: -3.2, y: 0, z: -1.8, r0: 0.55, r1: 0.42, h: 7.4, seg: 10 });
  cyl(g, { x: 3.4, y: 0, z: -1.6, r0: 0.45, r1: 0.34, h: 6.2, seg: 10 });
  cyl(g, { x: -3.2, y: 7.4, z: -1.8, r0: 0.42, r1: 0.6, h: 0.35, seg: 10 });
  box(g, { x: 0.2, y: 2.4, z: 2.5, w: 6.4, d: 0.3, h: 0.3 });
  box(g, { x: -1.0, y: 2.4, z: -2.5, w: 5.6, d: 0.3, h: 0.3 });
  box(g, { x: 4.9, y: 0, w: 1.4, d: 3.2, h: 1.8 });
  for (let i = 0; i < 3; i++) cyl(g, { x: 0.2 + i * 1.3, y: 2.8, z: 0.8, r0: 0.36, r1: 0.36, h: 0.7, seg: 8 });
}

function archPodHub(g) {
  box(g, { w: 4.8, d: 4.2, h: 2.0 });
  box(g, { x: 0.6, y: 2.0, w: 2.4, d: 2.4, h: 1.6 });
  cyl(g, { x: -0.4, y: 2.0, z: 0.6, r0: 0.22, r1: 0.12, h: 4.4, seg: 6 });
  cyl(g, { x: -0.4, y: 5.7, z: 0.6, r0: 0.2, r1: 0.5, h: 0.7, seg: 8 });
  cyl(g, { x: -0.4, y: 6.4, z: 0.6, r0: 0.5, r1: 2.0, h: 0.9, seg: 10, capTop: false });
  box(g, { x: 2.1, y: 2.0, z: -0.8, w: 0.8, d: 1.4, h: 1.2 });
  box(g, { x: -1.9, y: 2.0, z: -1.0, w: 0.9, d: 0.9, h: 0.8 });
  cyl(g, { x: 1.4, y: 3.6, z: 0.6, r0: 0.1, r1: 0.02, h: 2.6, seg: 5 });
  box(g, { x: 1.4, y: 5.0, z: 0.6, w: 1.4, d: 0.12, h: 0.12 });
}

function archTechWall(g) {
  box(g, { w: 2.2, d: 2.4, h: 0.8 });
  box(g, { y: 0.8, w: 1.5, d: 4.8, h: 1.4 });
  box(g, { y: 2.2, w: 1.7, d: 5.0, h: 0.18 });
  box(g, { y: 2.38, z: -2.2, w: 0.6, d: 0.5, h: 0.8 });
  box(g, { y: 2.38, z: 2.2, w: 0.6, d: 0.5, h: 0.8 });
  cyl(g, { y: 1.4, z: -2.8, r0: 0.25, r1: 0.25, h: 0.4, seg: 8 });
}

function archKioskSign(g) {
  box(g, { w: 1.0, d: 2.2, h: 0.35 });
  box(g, { y: 0.35, w: 0.5, d: 0.6, h: 1.6 });
  box(g, { x: 0.3, y: 1.1, w: 0.25, d: 1.6, h: 0.8 });
  cyl(g, { x: -0.15, y: 1.95, r0: 0.08, r1: 0.02, h: 0.7, seg: 5 });
}

function archTechTotem(g) {
  box(g, { w: 0.7, d: 0.7, h: 0.3 });
  box(g, { y: 0.3, w: 0.36, d: 0.36, h: 1.6 });
  cyl(g, { y: 1.9, r0: 0.08, r1: 0.02, h: 0.9, seg: 5 });
}

function archMegaSpire(g) {
  box(g, { w: 7, d: 7, h: 1.6 });
  box(g, { y: 1.6, w: 4.6, d: 4.6, h: 7.5 });
  box(g, { y: 9.1, w: 3.4, d: 3.4, h: 3.2 });
  box(g, { y: 12.3, w: 2.2, d: 2.2, h: 1.6 });
  cyl(g, { y: 13.9, r0: 0.5, r1: 0.1, h: 6.0, seg: 8 });
  cyl(g, { y: 6.5, r0: 3.2, r1: 3.2, h: 0.35, seg: 12 });
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    box(g, { x: sx * 2.1, y: 1.6, z: sz * 2.1, w: 0.4, d: 0.4, h: 5.2 });
  }
  for (const [sx, sz] of [[-1, 1], [1, -1]]) {
    cyl(g, { x: sx * 1.8, y: 9.1, z: sz * 1.8, r0: 0.16, r1: 0.03, h: 3.6, seg: 5 });
  }
}

function archMegaComplex(g) {
  box(g, { w: 16, d: 6, h: 2.2 });
  box(g, { x: -5, y: 2.2, w: 5, d: 4.6, h: 3.4 });
  box(g, { x: 1.5, y: 2.2, z: -0.4, w: 6, d: 4.2, h: 2.4 });
  box(g, { x: 6.2, y: 2.2, z: 0.2, w: 3.2, d: 3.8, h: 4.4 });
  cyl(g, { x: -6.4, y: 5.6, r0: 0.9, r1: 0.7, h: 4.4, seg: 8 });
  cyl(g, { x: 6.6, y: 6.6, z: 0.2, r0: 0.7, r1: 0.5, h: 4.0, seg: 8 });
  cyl(g, { x: -1.8, y: 2.2, z: -1.4, r0: 0.8, r1: 0.8, h: 3.2, seg: 10 });
  cyl(g, { x: 0.2, y: 2.2, z: -1.4, r0: 0.8, r1: 0.8, h: 3.2, seg: 10 });
  cyl(g, { x: -0.8, y: 5.4, z: -1.4, r0: 0.2, r1: 0.14, h: 3.0, seg: 6 });
  for (const px of [-4, -1.5, 1, 3.5]) box(g, { x: px, y: 2.2, z: 2.9, w: 0.5, d: 0.6, h: 2.8 });
}

// --- tech flora (replaces trees) ---
function archHoloCrystalTree(g) {
  cyl(g, { y: 0, r0: 0.75, r1: 0.45, h: 2.6, seg: 6 });
  cyl(g, { y: 2.3, r0: 0.95, r1: 0.95, h: 0.4, seg: 8 });
  diamond(g, { y: 4.6, rx: 2.6, ry: 2.8, rz: 2.6, seg: 6, rot: 0 });
  diamond(g, { x: 1.9, y: 3.4, z: -1.2, rx: 1.1, ry: 1.5, rz: 1.1, seg: 5 });
  diamond(g, { x: -1.8, y: 3.0, z: 1.2, rx: 1.0, ry: 1.3, rz: 1.0, seg: 5 });
  box(g, { x: 0, y: 0, z: 0.9, w: 1.8, d: 0.5, h: 0.5, ry: 0.5 });
  box(g, { x: 0, y: 0, z: -0.9, w: 1.8, d: 0.5, h: 0.5, ry: -0.5 });
}

function archAntennaMast(g) {
  box(g, { w: 2.0, d: 2.0, h: 0.8 });
  box(g, { y: 0.8, w: 1.2, d: 1.2, h: 7.0, tw: 0.45, td: 0.45 });
  box(g, { y: 2.6, w: 2.6, d: 0.22, h: 0.22 });
  box(g, { y: 4.4, w: 2.0, d: 0.18, h: 0.18 });
  box(g, { y: 6.0, w: 1.4, d: 0.16, h: 0.16 });
  cyl(g, { y: 5.2, z: 0.75, r0: 0.2, r1: 0.85, h: 0.5, seg: 8, capTop: false });
  cyl(g, { y: 7.8, r0: 0.16, r1: 0.03, h: 2.6, seg: 5 });
  diamond(g, { y: 9.2, rx: 0.35, ry: 0.5, rz: 0.35, seg: 4 });
}

function archDataStack(g) {
  box(g, { w: 2.8, d: 2.8, h: 0.7 });
  box(g, { y: 0.7, w: 2.2, d: 2.2, h: 1.5 });
  box(g, { y: 2.2, w: 2.8, d: 2.8, h: 0.28 });
  box(g, { y: 2.48, w: 1.6, d: 1.6, h: 1.5 });
  box(g, { y: 3.98, w: 2.2, d: 2.2, h: 0.24 });
  box(g, { y: 4.22, w: 1.0, d: 1.0, h: 1.1 });
  cyl(g, { y: 5.32, r0: 0.14, r1: 0.02, h: 2.0, seg: 5 });
  box(g, { x: 1.5, y: 0.7, z: 1.2, w: 0.4, d: 0.4, h: 2.6 });
  box(g, { x: -1.5, y: 0.7, z: -1.2, w: 0.4, d: 0.4, h: 3.2 });
}

function archRelayPylon(g) {
  cyl(g, { y: 0, r0: 2.4, r1: 1.2, h: 1.4, seg: 8 });
  cyl(g, { y: 1.4, r0: 0.9, r1: 0.65, h: 5.4, seg: 8 });
  cyl(g, { y: 3.2, r0: 1.8, r1: 1.8, h: 0.35, seg: 10 });
  cyl(g, { y: 4.0, r0: 1.3, r1: 1.3, h: 0.3, seg: 10 });
  cyl(g, { y: 6.8, r0: 0.65, r1: 0.35, h: 1.8, seg: 8 });
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2;
    box(g, { x: Math.cos(a) * 1.4, z: Math.sin(a) * 1.4, y: 1.4, w: 0.3, d: 0.3, h: 3.6, ry: -a });
  }
  cyl(g, { x: 1.1, y: 5.2, z: 0.4, r0: 0.35, r1: 1.1, h: 0.55, seg: 8, capTop: false });
  cyl(g, { x: -0.8, y: 6.0, z: -0.9, r0: 0.25, r1: 0.7, h: 0.4, seg: 8, capTop: false });
  cyl(g, { y: 8.6, r0: 0.12, r1: 0.03, h: 2.4, seg: 5 });
  diamond(g, { y: 9.5, rx: 0.3, ry: 0.45, rz: 0.3, seg: 4 });
}

const BUILDING_ARCHS = {
  'Cube.005': archMegaTower,
  'Cube.007': archTwinTower,
  'Cube.002': archArcology,
  'Cube.009': archMarketBlock,
  'Cube.010': archLeanTower,
  'Cube.003': archFactory,
  'Cube.004': archPodHub,
  'Cube.001': archTechWall,
  'Cube.008': archKioskSign,
  'Cube': archKioskSign,
  'Cube.006': archKioskSign,
  'Cylinder.001': archTechTotem,
};
const TREE_ARCHS = {
  'Icosphere.005': archHoloCrystalTree,
  'Icosphere.001': archAntennaMast,
  'Icosphere.004': archDataStack,
  'Icosphere.003': archRelayPylon,
};

function pickArch(name, isTree, bbox, nUsers, fallbackIdx) {
  if (isTree) {
    if (TREE_ARCHS[name]) return TREE_ARCHS[name];
    const keys = Object.keys(TREE_ARCHS);
    return TREE_ARCHS[keys[fallbackIdx % keys.length]];
  }
  if (name === 'Cube.001' || name === 'Cube.008' || name === 'Cube.006') {
    if (nUsers <= 2) return pickMega(bbox);
    return BUILDING_ARCHS[name];
  }
  if (name === 'Cube.011' || name === 'Cube.012') return pickMega(bbox);
  if (BUILDING_ARCHS[name]) return BUILDING_ARCHS[name];
  const keys = ['Cube.005', 'Cube.007', 'Cube.002', 'Cube.009', 'Cube.010', 'Cube.003', 'Cube.004'];
  return BUILDING_ARCHS[keys[fallbackIdx % keys.length]];
}

function pickMega(bbox) {
  const w = bbox.max[0] - bbox.min[0], d = bbox.max[2] - bbox.min[2], h = bbox.max[1] - bbox.min[1];
  const flat = h < 0.55 * Math.max(w, d) || Math.max(w, d) > 2.2 * Math.min(w, d);
  return flat ? archMegaComplex : archMegaSpire;
}

// Map generated geometry's bbox onto the original raw bbox (keeps world
// footprints, culling bounds and ground contact identical).
function fitBounds(g, bbox, opts = {}) {
  const n = g.pos.length / 3;
  if (!n) return;
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const v = g.pos[i * 3 + k];
      if (v < mn[k]) mn[k] = v;
      if (v > mx[k]) mx[k] = v;
    }
  }
  const base = opts.base;
  const scale = [0, 0, 0], trans = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    if (base && (k === 0 || k === 2)) {
      // fit X/Z to bbox, but centre at 0 and keep symmetric around bbox centre
      const tc = (bbox.min[k] + bbox.max[k]) / 2;
      const span = bbox.max[k] - bbox.min[k];
      const curSpan = mx[k] - mn[k];
      const curCenter = (mn[k] + mx[k]) / 2;
      scale[k] = curSpan > 1e-9 ? span / curSpan : 1;
      // mapped = (v - curCenter) * scale + tc
      trans[k] = tc - curCenter * scale[k];
    } else {
      const span = bbox.max[k] - bbox.min[k];
      const curSpan = mx[k] - mn[k];
      if (curSpan < 1e-9) { scale[k] = 1; trans[k] = bbox.min[k] - mn[k]; continue; }
      scale[k] = span / curSpan;
      trans[k] = bbox.min[k] - mn[k] * scale[k];
    }
  }
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      g.pos[i * 3 + k] = g.pos[i * 3 + k] * scale[k] + trans[k];
      g.norm[i * 3 + k] = g.norm[i * 3 + k] / (scale[k] || 1);
    }
    const l = Math.hypot(g.norm[i * 3], g.norm[i * 3 + 1], g.norm[i * 3 + 2]) || 1;
    g.norm[i * 3] /= l; g.norm[i * 3 + 1] /= l; g.norm[i * 3 + 2] /= l;
  }
}

// ---------------------------------------------------------------- glTF output

function makeBuilder() {
  const accessors = [], bufferViews = [], chunks = [];
  let offset = 0;
  function pushView(buf, target) {
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; }
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: buf.length, target });
    chunks.push(buf);
    offset += buf.length;
    return bufferViews.length - 1;
  }
  return {
    floats(arr, type, comps, withMinMax = false) {
      const f = new Float32Array(arr);
      const view = pushView(Buffer.from(f.buffer, f.byteOffset, f.byteLength), 34962);
      const acc = { bufferView: view, componentType: 5126, count: f.length / comps, type };
      if (withMinMax) {
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < f.length; i += 3) {
          for (let k = 0; k < 3; k++) {
            if (f[i + k] < min[k]) min[k] = f[i + k];
            if (f[i + k] > max[k]) max[k] = f[i + k];
          }
        }
        acc.min = min; acc.max = max;
      }
      accessors.push(acc);
      return accessors.length - 1;
    },
    indices(arr) {
      const use32 = arr.some((v) => v > 65535);
      const typed = use32 ? new Uint32Array(arr) : new Uint16Array(arr);
      const view = pushView(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength), 34963);
      accessors.push({ bufferView: view, componentType: use32 ? 5125 : 5123, count: typed.length, type: 'SCALAR' });
      return accessors.length - 1;
    },
    finish() {
      return { accessors, bufferViews, bin: Buffer.concat(chunks) };
    },
  };
}

function geoToPrimitive(builder, g, origAttrs, colorAvg) {
  const attrs = {};
  attrs.POSITION = builder.floats(g.pos, 'VEC3', 3, true);
  if ('NORMAL' in origAttrs) attrs.NORMAL = builder.floats(g.norm, 'VEC3', 3);
  if ('TANGENT' in origAttrs) {
    const vc = g.pos.length / 3, t = new Float32Array(vc * 4);
    for (let i = 0; i < vc; i++) { t[i * 4] = 1; t[i * 4 + 3] = 1; }
    attrs.TANGENT = builder.floats(t, 'VEC4', 4);
  }
  if ('TEXCOORD_0' in origAttrs) attrs.TEXCOORD_0 = builder.floats(g.uv, 'VEC2', 2);
  if ('COLOR_0' in origAttrs) {
    const vc = g.pos.length / 3, c = new Float32Array(vc * 4);
    for (let i = 0; i < vc; i++) {
      c[i * 4] = colorAvg[0]; c[i * 4 + 1] = colorAvg[1]; c[i * 4 + 2] = colorAvg[2]; c[i * 4 + 3] = 1;
    }
    attrs.COLOR_0 = builder.floats(c, 'VEC4', 4);
  }
  return { attributes: attrs, indices: builder.indices(g.idx), mode: 4 };
}

// ---------------------------------------------------------------- processors

function processVillage(file) {
  const { json, bin } = readGlb(path.join(SRC, file));
  const nodes = json.nodes;
  const users = new Map();
  nodes.forEach((n) => {
    if (n.mesh == null) return;
    if (!users.has(n.mesh)) users.set(n.mesh, []);
    users.get(n.mesh).push(n);
  });

  const builder = makeBuilder();
  const newMeshes = [];
  let treeIdx = 0, buildingIdx = 0;
  const report = [];

  json.meshes.forEach((mesh, mi) => {
    const prim = mesh.primitives[0];
    const name = mesh.name || '';
    const ns = users.get(mi) || [];
    const posAcc = json.accessors[prim.attributes.POSITION];
    let bbox;
    if (posAcc.min && posAcc.max) bbox = { min: posAcc.min, max: posAcc.max };
    else {
      const p = readAccessor(json, bin, prim.attributes.POSITION).data;
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[i + k]); max[k] = Math.max(max[k], p[i + k]); }
      bbox = { min, max };
    }
    // classify by node names
    let treeCount = 0, bldCount = 0, otherCount = 0;
    for (const n of ns) {
      const nm = n.name || '';
      if (/^tree/i.test(nm)) treeCount++;
      else if (/^house|cube/i.test(nm)) bldCount++;
      else otherCount++;
    }
    const isTree = treeCount > bldCount;
    // original average vertex colour (controls pencil stroke darkness)
    let colorAvg = [0.75, 0.75, 0.75];
    if ('COLOR_0' in prim.attributes) {
      const c = readAccessor(json, bin, prim.attributes.COLOR_0).data;
      const n = c.length / 4;
      let r = 0, gg = 0, b = 0;
      for (let i = 0; i < n; i++) { r += c[i * 4]; gg += c[i * 4 + 1]; b += c[i * 4 + 2]; }
      colorAvg = [r / n, gg / n, b / n];
    }
    const g = newGeo();
    const arch = pickArch(name, isTree, bbox, ns.length, isTree ? treeIdx++ : buildingIdx++);
    arch(g);
    fitBounds(g, bbox);
    const prim2 = geoToPrimitive(builder, g, prim.attributes, colorAvg);
    newMeshes.push({ name, primitives: [prim2] });
    report.push(`${String(mi).padStart(2)} ${name.padEnd(14)} ${isTree ? 'TREE' : bldCount ? 'BLDG' : 'misc'} n=${String(ns.length).padStart(4)} arch=${arch.name.padEnd(19)} verts=${g.pos.length / 3}`);
  });

  const built = builder.finish();
  const outJson = {
    asset: json.asset || { version: '2.0' },
    scene: json.scene ?? 0,
    scenes: json.scenes,
    nodes,
    meshes: newMeshes,
    accessors: built.accessors,
    bufferViews: built.bufferViews,
    buffers: [],
  };
  writeGlb(path.join(OUT, file), outJson, built.bin);
  return report;
}

function processFields(file) {
  const { json, bin } = readGlb(path.join(SRC, file));
  const builder = makeBuilder();
  const newMeshes = [];
  const report = [];
  json.meshes.forEach((mesh, mi) => {
    const prim = mesh.primitives[0];
    const posAcc = json.accessors[prim.attributes.POSITION];
    const min = posAcc.min || [0, 0, 0], max = posAcc.max || [0, 0, 0];
    const bbox = { min, max };
    const g = newGeo();
    // flat filled hexagon plate (keeps raycast area) + raised border ring
    plate(g, { rx: 1, rz: 1, n: 6, yTop: 0.6, yBot: -0.6, rot: 0 });
    ringPlate(g, { rx: 1, rz: 1, n: 6, yBot: 0.6, yTop: 2.4, inner: 0.84, rot: 0 });
    fitBounds(g, bbox, { base: true });
    // flatten in Y around 0 (marker sits at node origin on the terrain)
    for (let i = 0; i < g.pos.length; i += 3) g.pos[i + 1] = g.pos[i + 1] * 0.0001;
    const attrs = {};
    attrs.POSITION = builder.floats(g.pos, 'VEC3', 3, true);
    newMeshes.push({ name: mesh.name, primitives: [{ attributes: attrs, indices: builder.indices(g.idx), mode: 4 }] });
    // find node name for report
    const nodeName = (json.nodes.find((n) => n.mesh === mi) || {}).name;
    const rx = ((max[0] - min[0]) / 2).toFixed(1), rz = ((max[2] - min[2]) / 2).toFixed(1);
    report.push(`${String(mi).padStart(2)} ${mesh.name.padEnd(10)} ${String(nodeName).padEnd(8)} rx=${rx} rz=${rz} verts=${g.pos.length / 3}`);
  });
  const built = builder.finish();
  writeGlb(path.join(OUT, file), {
    asset: json.asset || { version: '2.0' },
    scene: json.scene ?? 0,
    scenes: json.scenes,
    nodes: json.nodes,
    meshes: newMeshes,
    accessors: built.accessors,
    bufferViews: built.bufferViews,
    buffers: [],
  }, built.bin);
  return report;
}

// Plants/particles: keep POSITION + indices untouched (and node transforms),
// recolour COLOR_0 with a neon cyberpunk palette.
const NEON = [
  [0.05, 0.95, 1.0],   // cyan
  [1.0, 0.12, 0.85],   // magenta
  [0.6, 0.28, 1.0],    // violet
  [0.15, 0.55, 1.0],   // electric blue
  [0.05, 0.95, 1.0],
  [1.0, 0.12, 0.85],
  [0.55, 1.0, 0.25],   // lime accent
  [1.0, 0.62, 0.08],   // amber accent
];

function processPlants(file) {
  const { json, bin } = readGlb(path.join(SRC, file));
  const builder = makeBuilder();
  const newMeshes = [];
  const report = [];
  json.meshes.forEach((mesh, mi) => {
    const prim = mesh.primitives[0];
    const pos = readAccessor(json, bin, prim.attributes.POSITION).data;
    const posAcc = json.accessors[prim.attributes.POSITION];
    const idx = readAccessor(json, bin, prim.indices).data;
    const vc = pos.length / 3;
    const col = new Float32Array(vc * 4);
    for (let i = 0; i < vc; i++) {
      const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2];
      // deterministic hash per vertex
      const h = Math.sin(px * 12.9898 + py * 78.233 + pz * 37.719 + i * 0.731) * 43758.5453;
      const f = h - Math.floor(h);
      const c = NEON[Math.floor(f * NEON.length) % NEON.length];
      const boost = 0.85 + 0.35 * ((f * 7.13) % 1);
      col[i * 4] = Math.min(1, c[0] * boost);
      col[i * 4 + 1] = Math.min(1, c[1] * boost);
      col[i * 4 + 2] = Math.min(1, c[2] * boost);
      col[i * 4 + 3] = 1;
    }
    const attrs = {};
    attrs.POSITION = builder.floats(Array.from(pos), 'VEC3', 3, true);
    attrs.COLOR_0 = builder.floats(col, 'VEC4', 4);
    newMeshes.push({ name: mesh.name, primitives: [{ attributes: attrs, indices: builder.indices(Array.from(idx)), mode: 4 }] });
    report.push(`${mi} ${mesh.name.padEnd(16)} verts=${vc} tris=${idx.length / 3} rawY[${posAcc.min ? posAcc.min[1].toFixed(2) : '?'},${posAcc.max ? posAcc.max[1].toFixed(2) : '?'}]`);
  });
  const built = builder.finish();
  writeGlb(path.join(OUT, file), {
    asset: json.asset || { version: '2.0' },
    scene: json.scene ?? 0,
    scenes: json.scenes,
    nodes: json.nodes,
    meshes: newMeshes,
    accessors: built.accessors,
    bufferViews: built.bufferViews,
    buffers: [],
  }, built.bin);
  return report;
}

// ---------------------------------------------------------------- main

for (const f of VILLAGE_FILES) {
  const rep = processVillage(f);
  console.log(`\n=== village ${f}\n` + rep.join('\n'));
}
for (const f of FIELD_FILES) {
  const rep = processFields(f);
  console.log(`\n=== fields ${f}\n` + rep.join('\n'));
}
console.log(`\n=== plants ${PLANT_FILE}\n` + processPlants(PLANT_FILE).join('\n'));
console.log('\nDone. Streets GLBs are left untouched.');
