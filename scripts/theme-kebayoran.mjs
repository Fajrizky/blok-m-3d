// theme-cyberpunk.mjs
// Procedurally regenerates the 3D GLB assets of the mirror with a
// Kebayoran Baru, South Jakarta theme (houses, ruko, landmarks, tropical trees,
// planned street grid). Node names, transforms, mesh sharing, attribute
// layouts and bounding envelopes are preserved so the app's post-processing
// (instancing by mesh, merged particles, exact field mesh names) keeps working.
//
// Usage: node scripts/theme-cyberpunk.mjs
// Originals are read from scripts/glb-originals/ and written to public/.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlibMod from 'node:zlib';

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
const STREET_FILES = [
  '3557fda5b6734274878118f5629fb9f6.glb', // merfy streets
  '7f4d38d1bcad13a769d0af2faa406e1e.glb', // avize streets
];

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
// Kebayoran Baru, South Jakarta. Canonical space: footprint roughly 6x6,
// ground y=0; fitBounds() maps each generated mesh into the original raw
// bounding box.

// Hipped / pyramid tile roof. Ridge runs along `axis` ('x' or 'z').
function hipRoof(g, o) {
  const { x = 0, z = 0, y = 0, w, d, h, axis = 'x' } = o;
  // local frame: ridge along local X, half extents hx (ridge dir), hz (depth)
  const hx = (axis === 'x' ? w : d) / 2, hz = (axis === 'x' ? d : w) / 2;
  const rl = Math.max(0, (hx - hz) * 0.85);
  // transform local (lx, y, lz) into mesh space; axis 'z' is a mirror (swap) so winding must flip
  const flip = axis === 'z';
  const T = (lx, yy, lz) => (flip ? [x + lz, yy, z + lx] : [x + lx, yy, z + lz]);
  const A = T(-hx, y, hz), B = T(hx, y, hz), C = T(hx, y, -hz), D = T(-hx, y, -hz);
  const R1 = T(-rl, y + h, 0), R2 = T(rl, y + h, 0);
  const Q = (a, b, c, d2) => (flip ? quad(g, a, d2, c, b) : quad(g, a, b, c, d2));
  const Tri = (a, b, c) => (flip ? pushTri(g, a, c, b, [0, 0], [0, 1], [1, 0]) : pushTri(g, a, b, c, [0, 0], [1, 0], [0.5, 1]));
  Q(A, B, R2, R1);       // front slope
  Q(C, D, R1, R2);       // back slope
  Tri(D, A, R1);         // left hip
  Tri(B, C, R2);         // right hip
  Q(D, C, B, A);         // underside
}

// Revolved dome (flat-shaded rings). Base circle radius r at y, height h.
function dome(g, o) {
  const { x = 0, y = 0, z = 0, r, h, seg = 10, rings = 4 } = o;
  const pts = [];
  for (let j = 0; j <= rings; j++) {
    const a = (j / rings) * (Math.PI / 2);
    pts.push({ rr: r * Math.cos(a), yy: y + h * Math.sin(a) });
  }
  const P = (rr, yy, i) => {
    const a = (i / seg) * Math.PI * 2;
    return [x + rr * Math.cos(a), yy, z + rr * Math.sin(a)];
  };
  for (let j = 0; j < rings; j++) {
    const lo = pts[j], hi = pts[j + 1];
    for (let i = 0; i < seg; i++) {
      if (hi.rr < 1e-4) pushTri(g, P(lo.rr, lo.yy, i), [x, hi.yy, z], P(lo.rr, lo.yy, i + 1), [0, 0], [0.5, 1], [1, 0]);
      else quad(g, P(lo.rr, lo.yy, i), P(hi.rr, hi.yy, i), P(hi.rr, hi.yy, i + 1), P(lo.rr, lo.yy, i + 1));
    }
  }
}

// --- Kebayoran Baru buildings ---

// Rumah Kebayoran: single-storey house with hipped tile roof, porch, carport.
function archRumahKebayoran(g) {
  box(g, { w: 5.0, d: 4.6, h: 0.35 }); // plinth / terrace floor
  box(g, { x: -0.5, y: 0.35, w: 4.2, d: 3.4, h: 2.4 });
  hipRoof(g, { x: -0.5, y: 2.75, z: 0, w: 5.2, d: 4.4, h: 1.7, axis: 'x' });
  // porch pillars + awning
  box(g, { x: -1.9, y: 0.35, z: 2.15, w: 0.26, d: 0.26, h: 2.1 });
  box(g, { x: 0.9, y: 0.35, z: 2.15, w: 0.26, d: 0.26, h: 2.1 });
  box(g, { x: -0.5, y: 2.4, z: 2.2, w: 3.4, d: 0.9, h: 0.16 });
  // carport on the right
  box(g, { x: 2.6, y: 2.45, z: 0.6, w: 1.9, d: 3.0, h: 0.2 });
  box(g, { x: 3.35, y: 0.35, z: 1.8, w: 0.22, d: 0.22, h: 2.2 });
  box(g, { x: 3.35, y: 0.35, z: -0.6, w: 0.22, d: 0.22, h: 2.2 });
  // compound wall + gate post
  box(g, { x: -0.6, y: 0, z: 2.9, w: 4.6, d: 0.16, h: 0.95 });
  box(g, { x: 2.0, y: 0, z: 2.9, w: 0.48, d: 0.3, h: 1.25 });
  box(g, { x: 3.2, y: 0, z: 2.9, w: 0.48, d: 0.3, h: 1.25 });
  // window awning
  box(g, { x: -0.5, y: 2.1, z: 1.73, w: 2.4, d: 0.3, h: 0.1 });
}

// Rumah deret: row of three pitched-roof townhouses with shared walls.
function archRumahDeret(g) {
  box(g, { x: -1.7, y: 0, w: 2.0, d: 3.6, h: 2.3 });
  hipRoof(g, { x: -1.7, y: 2.3, z: 0, w: 2.4, d: 4.2, h: 1.3, axis: 'z' });
  box(g, { x: 0.4, y: 0, z: 0.15, w: 2.1, d: 3.4, h: 2.8 });
  hipRoof(g, { x: 0.4, y: 2.8, z: 0.15, w: 2.5, d: 4.0, h: 1.4, axis: 'z' });
  box(g, { x: 2.2, y: 0, z: -0.2, w: 1.4, d: 3.0, h: 2.1 });
  hipRoof(g, { x: 2.2, y: 2.1, z: -0.2, w: 1.8, d: 3.4, h: 1.0, axis: 'z' });
  // awnings
  box(g, { x: -1.7, y: 1.9, z: 2.1, w: 1.8, d: 0.7, h: 0.12 });
  box(g, { x: 0.4, y: 2.25, z: 2.15, w: 1.8, d: 0.8, h: 0.12 });
  // front fence + gate
  box(g, { y: 0, z: 2.45, w: 5.2, d: 0.16, h: 0.85 });
  box(g, { x: 1.6, y: 0, z: 2.45, w: 0.45, d: 0.28, h: 1.2 });
}

// Ruko shophouse: three-storey narrow shop, awning, signboard, rooftop tank.
function archRuko(g) {
  box(g, { y: 0, w: 4.4, d: 3.4, h: 6.0 });
  box(g, { y: 6.0, w: 4.9, d: 3.8, h: 0.35 }); // parapet
  box(g, { x: -1.6, y: 6.35, z: -0.2, w: 1.4, d: 2.4, h: 0.7 }); // rooftop room
  cyl(g, { x: 1.6, y: 6.35, r0: 0.5, r1: 0.5, h: 0.95, seg: 10 }); // water tank
  // shopfront awning + signboard + blade sign
  box(g, { y: 2.5, z: 2.1, w: 4.6, d: 1.3, h: 0.18 });
  box(g, { y: 3.1, z: 1.85, w: 3.8, d: 0.25, h: 0.95 });
  box(g, { x: 2.35, y: 3.4, z: 1.9, w: 0.22, d: 1.0, h: 2.2 });
  // front columns on the awning
  box(g, { x: -2.1, y: 0, z: 2.15, w: 0.28, d: 0.28, h: 2.5 });
  box(g, { x: 2.1, y: 0, z: 2.15, w: 0.28, d: 0.28, h: 2.5 });
  // roller shutter line (thin raised strip)
  box(g, { y: 0, z: 1.72, w: 3.4, d: 0.08, h: 2.3 });
  // side window ledges
  box(g, { y: 4.0, z: 1.73, w: 3.6, d: 0.22, h: 0.14 });
  box(g, { y: 5.1, z: 1.73, w: 3.6, d: 0.22, h: 0.14 });
}

// Warung / PKL stalls: low row with tarp roofs, counters and a street umbrella.
function archWarung(g) {
  box(g, { x: -1.8, y: 0, w: 1.9, d: 2.8, h: 2.0 });
  box(g, { x: 0.25, y: 0, w: 1.8, d: 2.4, h: 1.7 });
  box(g, { x: 2.05, y: 0, z: 0.1, w: 1.0, d: 2.0, h: 1.4 });
  // tarp awnings (sloping tops)
  box(g, { x: -1.8, y: 2.0, z: 0.9, w: 2.2, d: 1.7, h: 0.38 });
  box(g, { x: 0.25, y: 1.7, z: 0.85, w: 2.2, d: 1.5, h: 0.32 });
  // counters
  box(g, { x: -1.8, y: 0.7, z: 1.5, w: 1.6, d: 0.22, h: 0.55 });
  box(g, { x: 0.25, y: 0.6, z: 1.3, w: 1.6, d: 0.22, h: 0.5 });
  // banner sign + poles
  box(g, { x: -1.8, y: 2.45, z: 1.1, w: 1.5, d: 0.1, h: 0.42 });
  // warung umbrella
  cyl(g, { x: 2.05, y: 0, z: 0.9, r0: 0.07, r1: 0.07, h: 1.7, seg: 5 });
  cyl(g, { x: 2.05, y: 1.7, z: 0.9, r0: 1.05, r1: 0.05, h: 0.7, seg: 8 });
  // stools
  cyl(g, { x: 1.5, y: 0, z: 1.6, r0: 0.22, r1: 0.22, h: 0.45, seg: 6 });
  cyl(g, { x: 2.6, y: 0, z: 1.5, r0: 0.22, r1: 0.22, h: 0.45, seg: 6 });
}

// Rumah modern 2 lantai: boxy two-storey house with balcony, pergola, tank.
function archRumahModern(g) {
  box(g, { x: -0.5, y: 0, w: 3.9, d: 3.5, h: 3.0 });
  box(g, { x: 0.7, y: 3.0, z: -0.1, w: 3.6, d: 3.1, h: 2.6 });
  box(g, { x: 0.7, y: 5.6, z: -0.1, w: 3.95, d: 3.45, h: 0.25 });
  // terrace slab + pergola
  box(g, { x: -1.9, y: 3.0, z: 0, w: 1.8, d: 2.8, h: 0.2 });
  box(g, { x: -2.65, y: 3.2, z: 1.2, w: 0.16, d: 0.16, h: 1.5 });
  box(g, { x: -2.65, y: 3.2, z: -1.2, w: 0.16, d: 0.16, h: 1.5 });
  box(g, { x: -2.65, y: 4.6, z: 0, w: 0.16, d: 2.8, h: 0.16 });
  // balcony
  box(g, { x: 0.7, y: 3.0, z: 1.75, w: 3.4, d: 0.55, h: 0.16 });
  box(g, { x: 0.7, y: 3.16, z: 1.98, w: 3.4, d: 0.1, h: 0.75 });
  // rooftop tank + AC unit
  cyl(g, { x: 1.9, y: 5.85, z: -1.0, r0: 0.45, r1: 0.45, h: 0.9, seg: 10 });
  box(g, { x: -1.6, y: 1.9, z: 1.65, w: 0.9, d: 0.3, h: 0.6 });
  // carport
  box(g, { x: -1.6, y: 2.55, z: 2.7, w: 2.6, d: 2.0, h: 0.16 });
  box(g, { x: -2.75, y: 0, z: 3.45, w: 0.2, d: 0.2, h: 2.55 });
  box(g, { y: 0, z: 2.95, w: 5.0, d: 0.16, h: 1.0 });
}

// Sekolah / Puskesmas: two-storey public building with corridors and flag pole.
function archSekolah(g) {
  box(g, { y: 0, w: 7.6, d: 3.2, h: 5.0 });
  box(g, { y: 5.0, w: 8.2, d: 3.8, h: 0.3 });
  hipRoof(g, { y: 5.3, w: 8.4, d: 4.0, h: 1.5, axis: 'x' });
  // corridor slabs
  box(g, { y: 2.7, z: 1.7, w: 7.8, d: 0.95, h: 0.18 });
  box(g, { y: 5.0, z: 1.7, w: 7.8, d: 0.95, h: 0.18 });
  // corridor columns
  for (let px = -3.3; px <= 3.31; px += 1.65) box(g, { x: px, y: 0, z: 2.1, w: 0.24, d: 0.24, h: 5.0 });
  // entrance canopy + steps + flag pole
  box(g, { y: 2.75, z: 2.5, w: 2.6, d: 1.2, h: 0.2 });
  box(g, { y: 0, z: 2.4, w: 3.0, d: 1.4, h: 0.18 });
  cyl(g, { x: -3.2, y: 0, z: 3.4, r0: 0.08, r1: 0.05, h: 5.6, seg: 5 });
}

// Pos ronda / musholla: joglo-style two-tier pavilion on a raised plinth.
function archPosRonda(g) {
  box(g, { y: 0, w: 2.8, d: 2.8, h: 0.5 });
  box(g, { y: 0.5, w: 1.9, d: 1.9, h: 1.8 });
  hipRoof(g, { y: 2.3, w: 3.4, d: 3.4, h: 1.1, axis: 'x' });
  hipRoof(g, { y: 2.75, w: 1.7, d: 1.7, h: 0.95, axis: 'x' });
  // ketongan + drum
  box(g, { x: 1.05, y: 0.5, z: 1.05, w: 0.3, d: 0.3, h: 0.95 });
  cyl(g, { x: -1.0, y: 0.5, z: -1.0, r0: 0.3, r1: 0.3, h: 0.5, seg: 8 });
  // bench
  box(g, { x: 0, y: 0.5, z: 1.25, w: 1.6, d: 0.4, h: 0.12 });
}

// Halte / bus shelter: long low roof with ad panel and bench.
function archHalte(g) {
  box(g, { y: 0, w: 2.2, d: 5.6, h: 0.18 });
  for (const zz of [-2.5, 0, 2.5]) box(g, { x: -0.85, y: 0.18, z: zz, w: 0.16, d: 0.16, h: 2.4 });
  box(g, { x: 0.85, y: 0.18, z: -2.5, w: 0.16, d: 0.16, h: 2.4 });
  box(g, { x: 0.85, y: 0.18, z: 2.5, w: 0.16, d: 0.16, h: 2.4 });
  box(g, { y: 2.58, w: 2.6, d: 6.1, h: 0.18 });
  // illuminated ad panel on back
  box(g, { x: -0.95, y: 0.95, z: 0, w: 0.16, d: 3.2, h: 1.3 });
  // bench
  box(g, { x: -0.5, y: 0.62, z: 0, w: 0.5, d: 3.0, h: 0.12 });
  box(g, { x: -0.72, y: 0.18, z: -1.2, w: 0.12, d: 0.12, h: 0.44 });
  box(g, { x: -0.72, y: 0.18, z: 1.2, w: 0.12, d: 0.12, h: 0.44 });
  // route sign
  box(g, { x: 0.6, y: 2.76, z: 2.1, w: 0.14, d: 1.1, h: 0.55 });
}

// Tiang lampu jalan / rambu (tiny street furniture).
function archLampuJalan(g) {
  box(g, { y: 0, w: 0.55, d: 0.55, h: 0.14 });
  cyl(g, { y: 0.14, r0: 0.12, r1: 0.07, h: 2.3, seg: 6 });
  box(g, { y: 2.3, z: 0.42, w: 0.1, d: 0.9, h: 0.08 });
  box(g, { y: 2.18, z: 0.82, w: 0.28, d: 0.5, h: 0.16 });
  // hanging sign plate
  box(g, { x: 0.18, y: 1.6, z: 0.0, w: 0.34, d: 0.05, h: 0.5 });
}

// Papan nama kawasan / gapura (sign gantry).
function archPapanNama(g) {
  box(g, { x: -1.0, y: 0, w: 0.26, d: 0.3, h: 2.7 });
  box(g, { x: 1.0, y: 0, w: 0.26, d: 0.3, h: 2.7 });
  box(g, { y: 2.25, w: 2.5, d: 0.25, h: 0.95 });
  box(g, { y: 0, w: 2.6, d: 1.1, h: 0.25 });
  cyl(g, { y: 3.2, r0: 0.05, r1: 0.02, h: 0.8, seg: 5 });
}

function archTechTotem(g) {
  box(g, { w: 0.7, d: 0.7, h: 0.3 });
  box(g, { y: 0.3, w: 0.36, d: 0.36, h: 1.6 });
  cyl(g, { y: 1.9, r0: 0.08, r1: 0.02, h: 0.9, seg: 5 });
}

// --- Jakarta Selatan landmarks (single-instance mega meshes) ---

// Masjid Agung Al-Azhar: prayer hall, big dome, minaret, arcade, corner domes.
function archMasjidAlAzhar(g) {
  box(g, { y: 0, z: 0, w: 8.0, d: 8.0, h: 3.2 });
  box(g, { y: 3.2, z: 0, w: 9.0, d: 9.0, h: 0.4 });
  dome(g, { y: 3.6, z: 0, r: 3.0, h: 3.3, seg: 12, rings: 5 });
  cyl(g, { y: 6.7, r0: 0.22, r1: 0.02, h: 2.4, seg: 6 });
  // minaret
  box(g, { x: 4.6, y: 0, z: 4.2, w: 1.5, d: 1.5, h: 8.2 });
  box(g, { x: 4.6, y: 8.2, z: 4.2, w: 2.0, d: 2.0, h: 0.3 });
  box(g, { x: 4.6, y: 8.5, z: 4.2, w: 1.2, d: 1.2, h: 2.9 });
  box(g, { x: 4.6, y: 11.4, z: 4.2, w: 1.7, d: 1.7, h: 0.3 });
  dome(g, { x: 4.6, y: 11.7, z: 4.2, r: 0.72, h: 0.95, seg: 8, rings: 3 });
  cyl(g, { x: 4.6, y: 12.6, z: 4.2, r0: 0.1, r1: 0.02, h: 2.2, seg: 5 });
  // serambi / arcade
  box(g, { y: 0, z: 4.9, w: 7.4, d: 2.1, h: 2.7 });
  box(g, { y: 2.7, z: 4.9, w: 7.8, d: 2.4, h: 0.35 });
  // corner turrets
  dome(g, { x: -4.2, y: 2.8, z: -4.0, r: 1.0, h: 1.15, seg: 8, rings: 3 });
  dome(g, { x: 4.2, y: 2.8, z: -4.0, r: 1.0, h: 1.15, seg: 8, rings: 3 });
  box(g, { x: -4.2, y: 0, z: -4.0, w: 1.3, d: 1.3, h: 2.8 });
  box(g, { x: 4.2, y: 0, z: -4.0, w: 1.3, d: 1.3, h: 2.8 });
  // gate + stairs
  box(g, { y: 0, z: 6.4, w: 2.6, d: 1.1, h: 0.35 });
  box(g, { x: -1.3, y: 0, z: 6.4, w: 0.3, d: 0.3, h: 2.0 });
  box(g, { x: 1.3, y: 0, z: 6.4, w: 0.3, d: 0.3, h: 2.0 });
  box(g, { y: 2.0, z: 6.4, w: 3.0, d: 0.5, h: 0.3 });
}

// Terminal Blok M + Blok M Square: mall block, sawtooth bus canopy, buses.
function archTerminalBlokM(g) {
  // Mall block (left)
  box(g, { x: -5, y: 0, w: 9.5, d: 12, h: 2.8 });
  box(g, { x: -5, y: 2.8, w: 10.1, d: 12.6, h: 0.4 });
  box(g, { x: -5.5, y: 3.2, z: -3.5, w: 5.6, d: 5.0, h: 3.6 });
  box(g, { x: -5.5, y: 6.8, z: -3.5, w: 6.2, d: 5.6, h: 0.3 });
  box(g, { x: -5.5, y: 7.1, z: -3.5, w: 2.0, d: 2.0, h: 1.0 });
  // Mall signage blade
  box(g, { x: -0.2, y: 1.2, z: 5.9, w: 0.35, d: 0.5, h: 3.2 });
  // Terminal platform + big canopy on posts
  box(g, { x: 5.5, y: 0, w: 15, d: 14, h: 0.2 });
  for (const px of [0.5, 4.5, 8.5, 12.5]) {
    box(g, { x: px, y: 0.2, z: -6.6, w: 0.4, d: 0.4, h: 2.5 });
    box(g, { x: px, y: 0.2, z: 6.6, w: 0.4, d: 0.4, h: 2.5 });
  }
  box(g, { x: 5.5, y: 2.9, z: 0, w: 15.5, d: 14.2, h: 0.22 });
  // canopy ribs below roof
  for (const zz of [-5, -2.5, 0, 2.5, 5]) box(g, { x: 5.5, y: 2.68, z: zz, w: 15, d: 0.3, h: 0.24 });
  // buses queueing
  box(g, { x: 3, y: 0.2, z: -2.2, w: 4.8, d: 1.8, h: 1.8 });
  box(g, { x: 3, y: 2.0, z: -2.2, w: 4.4, d: 1.5, h: 0.3 });
  box(g, { x: 9, y: 0.2, z: 1.8, w: 4.8, d: 1.8, h: 1.8 });
  box(g, { x: 9, y: 2.0, z: 1.8, w: 4.4, d: 1.5, h: 0.3 });
  box(g, { x: 6, y: 0.2, z: 5.0, w: 4.4, d: 1.6, h: 1.6 });
  // bus bay lane markings (low kerb strips)
  box(g, { x: 6, y: 0.2, z: -0.6, w: 13, d: 0.16, h: 0.12 });
  box(g, { x: 6, y: 0.2, z: 3.6, w: 13, d: 0.16, h: 0.12 });
}

// Gandaria City mall + MRT Blok M entrance pod + hotel tower.
function archGandariaMall(g) {
  // main mall
  box(g, { x: -2, y: 0, w: 14, d: 7.5, h: 3.6 });
  box(g, { x: -2, y: 3.6, w: 15, d: 8.5, h: 0.4 });
  box(g, { x: -3, y: 4.0, w: 7.5, d: 5.5, h: 1.5 });
  box(g, { x: -3, y: 5.5, w: 8.1, d: 6.1, h: 0.28 });
  // curved-ish entrance canopy
  box(g, { x: -2, y: 2.1, z: 4.4, w: 8.5, d: 2.2, h: 0.28 });
  for (const px of [-5.6, -3.2, -0.8, 1.4]) box(g, { x: px, y: 0, z: 5.3, w: 0.35, d: 0.35, h: 2.1 });
  // MRT entrance pod (right front)
  box(g, { x: 4.4, y: 0, z: 5.2, w: 2.8, d: 2.8, h: 0.28 });
  box(g, { x: 3.4, y: 0.28, z: 5.2, w: 0.28, d: 0.28, h: 1.9 });
  box(g, { x: 5.4, y: 0.28, z: 5.2, w: 0.28, d: 0.28, h: 1.9 });
  box(g, { x: 4.4, y: 2.2, z: 5.2, w: 3.0, d: 3.0, h: 0.24 });
  box(g, { x: 4.4, y: 2.44, z: 5.2, w: 1.7, d: 1.7, h: 0.2 });
  cyl(g, { x: 4.4, y: 0.28, z: 5.2, r0: 0.22, r1: 0.22, h: 1.9, seg: 8 }); // glass lift shaft
  // MRT totem sign
  box(g, { x: 6.2, y: 0, z: 4.1, w: 0.4, d: 0.4, h: 2.6 });
  box(g, { x: 6.2, y: 1.9, z: 4.1, w: 0.8, d: 0.14, h: 0.8 });
  // hotel / apartment tower on the left
  cyl(g, { x: 11.5, y: 0, z: -1.5, r0: 1.1, r1: 1.1, h: 5.2, seg: 10 });
  cyl(g, { x: 11.5, y: 5.2, z: -1.5, r0: 1.5, r1: 1.5, h: 0.35, seg: 10 });
  box(g, { x: 11.5, y: 5.55, z: -1.5, w: 1.8, d: 1.8, h: 2.4 });
  // rooftop cooling units
  cyl(g, { x: 0.5, y: 4.0, z: -1.0, r0: 0.6, r1: 0.6, h: 0.8, seg: 8 });
  cyl(g, { x: 2.0, y: 4.0, z: -1.0, r0: 0.6, r1: 0.6, h: 0.8, seg: 8 });
}

// SCBD / Wisma 46 style skyscraper cluster (tall, for tall singleton bounds).
function archWisma46(g) {
  // podium
  box(g, { y: 0, w: 9, d: 8, h: 2.4 });
  // main slab tower with setbacks
  box(g, { y: 2.4, w: 6.4, d: 5.8, h: 11.8 });
  box(g, { y: 14.2, w: 5.2, d: 4.8, h: 2.3 });
  box(g, { y: 16.5, w: 3.4, d: 3.2, h: 1.5 });
  cyl(g, { y: 18.0, r0: 0.5, r1: 0.08, h: 3.4, seg: 8 });
  // corner fins
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    box(g, { x: sx * 2.85, y: 2.4, z: sz * 2.55, w: 0.42, d: 0.42, h: 11.0 });
  }
  // sky lobby ring
  cyl(g, { y: 8.6, r0: 3.9, r1: 3.9, h: 0.32, seg: 12 });
  // sibling tower (Treasury-like) + crown
  box(g, { x: 7.2, y: 0, z: -1.2, w: 3.4, d: 3.6, h: 8.6 });
  box(g, { x: 7.2, y: 8.6, z: -1.2, w: 2.4, d: 2.6, h: 2.0 });
  cyl(g, { x: 7.2, y: 10.6, z: -1.2, r0: 0.26, r1: 0.05, h: 2.8, seg: 6 });
  // entrance canopy
  box(g, { x: 0, y: 2.4, z: 4.4, w: 4.4, d: 1.6, h: 0.24 });
  box(g, { x: -1.6, y: 0, z: 4.8, w: 0.3, d: 0.3, h: 2.4 });
  box(g, { x: 1.6, y: 0, z: 4.8, w: 0.3, d: 0.3, h: 2.4 });
}

// Gelora Bung Karno / Senayan: oval stadium bowl, ring canopy, floodlights.
function archStadionGBK(g) {
  cyl(g, { y: 0, r0: 8.2, r1: 8.9, h: 2.2, seg: 16 });
  cyl(g, { y: 2.2, r0: 9.5, r1: 7.8, h: 0.55, seg: 16 });
  // inner upper tier (ring step)
  cyl(g, { y: 2.75, r0: 6.2, r1: 6.2, h: 0.5, seg: 16 });
  // exterior ribs
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    box(g, { x: Math.cos(a) * 8.75, z: Math.sin(a) * 8.75, y: 0, w: 0.55, d: 0.55, h: 2.4, ry: -a });
  }
  // entrance gates
  for (const [gx, gz] of [[0, 9.2], [0, -9.2], [9.2, 0], [-9.2, 0]]) {
    box(g, { x: gx, y: 0, z: gz, w: 3.0, d: 1.2, h: 1.6, ry: gz !== 0 ? Math.PI / 2 : 0 });
  }
  // floodlight towers at four diagonals
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const fx = sx * 7.2, fz = sz * 7.2;
    cyl(g, { x: fx, y: 0, z: fz, r0: 0.32, r1: 0.2, h: 7.4, seg: 6 });
    box(g, { x: fx, y: 7.4, z: fz, w: 2.0, d: 0.4, h: 1.0, ry: Math.atan2(sx, sz) });
  }
  // podium plinth
  box(g, { y: 0, w: 17, d: 17, h: 0.3 });
}

// --- tropical trees of Kebayoran Baru ---

// Pohon beringin (banyan): massive trunk, buttress roots, wide layered canopy.
function archBeringin(g) {
  cyl(g, { y: 0, r0: 0.8, r1: 0.5, h: 3.4, seg: 8 });
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + 0.3;
    box(g, { x: Math.cos(a) * 0.55, z: Math.sin(a) * 0.55, y: 0, w: 1.3, d: 0.3, h: 0.7, ry: -a });
  }
  diamond(g, { y: 6.3, rx: 3.6, ry: 2.4, rz: 3.6, seg: 7, rot: 0 });
  diamond(g, { x: 2.6, y: 5.5, z: 1.4, rx: 2.2, ry: 1.6, rz: 2.2, seg: 6 });
  diamond(g, { x: -2.4, y: 5.7, z: -1.6, rx: 2.4, ry: 1.7, rz: 2.4, seg: 6 });
  diamond(g, { x: 0.4, y: 5.2, z: -2.8, rx: 2.0, ry: 1.4, rz: 2.0, seg: 6 });
  // hanging aerial roots
  cyl(g, { x: 2.0, y: 2.4, z: 1.2, r0: 0.09, r1: 0.05, h: 2.8, seg: 5 });
  cyl(g, { x: -1.8, y: 2.2, z: -0.8, r0: 0.09, r1: 0.05, h: 3.0, seg: 5 });
  cyl(g, { x: -0.4, y: 2.6, z: 2.0, r0: 0.08, r1: 0.05, h: 2.4, seg: 5 });
}

// Pohon kelapa (coconut palm): leaning segmented trunk + radiating fronds.
function archKelapa(g) {
  for (let i = 0; i < 6; i++) {
    const w = 0.62 - i * 0.045;
    box(g, { x: i * 0.2, y: i * 1.4, w: w, d: w, h: 1.45 });
  }
  const tx = 1.1, ty = 8.4;
  for (let k = 0; k < 7; k++) {
    const a = (k / 7) * Math.PI * 2;
    const r = 1.75;
    box(g, { x: tx + Math.cos(a) * r, y: ty - 0.25 - (k % 2) * 0.3, z: Math.sin(a) * r, w: 3.4, d: 0.55, h: 0.16, ry: -a });
    // drooping tip separated leaflet
    box(g, { x: tx + Math.cos(a) * (r + 1.7), y: ty - 1.0 - (k % 2) * 0.3, z: Math.sin(a) * (r + 1.7), w: 1.6, d: 0.32, h: 0.12, ry: -a });
  }
  diamond(g, { x: tx, y: ty - 0.6, z: 0, rx: 0.55, ry: 0.45, rz: 0.55, seg: 5 });
}

// Pohon flamboyan / perdu: small tree with compact canopy.
function archFlamboyan(g) {
  cyl(g, { y: 0, r0: 0.42, r1: 0.26, h: 2.3, seg: 6 });
  box(g, { x: 0.4, y: 2.1, z: 0.1, w: 0.26, d: 0.26, h: 1.3, ry: 0.6 });
  box(g, { x: -0.35, y: 2.1, z: -0.2, w: 0.24, d: 0.24, h: 1.2, ry: -0.5 });
  diamond(g, { y: 4.0, rx: 2.4, ry: 1.9, rz: 2.4, seg: 6 });
  diamond(g, { x: 1.3, y: 3.4, z: 0.6, rx: 1.3, ry: 1.0, rz: 1.3, seg: 5 });
  diamond(g, { x: -1.1, y: 3.6, z: -0.8, rx: 1.2, ry: 0.9, rz: 1.2, seg: 5 });
  diamond(g, { x: 0.5, y: 5.1, z: 0.3, rx: 0.55, ry: 0.4, rz: 0.55, seg: 4 });
}

// Pohon mangga / trembesi: big shade tree for the garden-city boulevards.
function archMangga(g) {
  cyl(g, { y: 0, r0: 0.85, r1: 0.58, h: 3.6, seg: 8 });
  box(g, { x: 1.0, y: 3.6, z: 0.3, w: 0.38, d: 0.38, h: 2.2, ry: 0.6 });
  box(g, { x: -1.0, y: 3.4, z: -0.4, w: 0.38, d: 0.38, h: 2.0, ry: -0.7 });
  diamond(g, { y: 6.5, rx: 3.4, ry: 2.3, rz: 3.4, seg: 7 });
  diamond(g, { x: 2.3, y: 5.6, z: 0.8, rx: 2.0, ry: 1.5, rz: 2.0, seg: 6 });
  diamond(g, { x: -2.0, y: 5.4, z: -1.4, rx: 2.2, ry: 1.6, rz: 2.2, seg: 6 });
  diamond(g, { x: 0.4, y: 5.2, z: 2.2, rx: 1.8, ry: 1.3, rz: 1.8, seg: 6 });
}

const BUILDING_ARCHS = {
  'Cube.005': archRumahKebayoran,
  'Cube.007': archRumahDeret,
  'Cube.002': archRuko,
  'Cube.009': archWarung,
  'Cube.010': archRumahModern,
  'Cube.003': archSekolah,
  'Cube.004': archPosRonda,
  'Cube.001': archHalte,
  'Cube.008': archLampuJalan,
  'Cube': archLampuJalan,
  'Cube.006': archPapanNama,
  'Cylinder.001': archTechTotem,
};
const TREE_ARCHS = {
  'Icosphere.005': archBeringin,
  'Icosphere.001': archKelapa,
  'Icosphere.004': archFlamboyan,
  'Icosphere.003': archMangga,
};
// Landmarks that occupy single-instance mega meshes (n users <= 2).
const MEGA_ARCHS = {
  'Cube.012': archMasjidAlAzhar, // merfy tall singleton -> Masjid Agung Al-Azhar
  'Cube.006': archTerminalBlokM, // merfy flat singleton -> Terminal Blok M
  'Cube.011': archGandariaMall, // avize flat singleton -> Gandaria City + MRT
  'Cube.008': archWisma46, // avize tall singleton -> SCBD / Wisma 46
  'Cube.001': archStadionGBK, // avize flat singleton -> Senayan / GBK
};

function pickArch(name, isTree, bbox, nUsers, fallbackIdx) {
  if (isTree) {
    if (TREE_ARCHS[name]) return TREE_ARCHS[name];
    const keys = Object.keys(TREE_ARCHS);
    return TREE_ARCHS[keys[fallbackIdx % keys.length]];
  }
  if (nUsers <= 2 && MEGA_ARCHS[name]) return MEGA_ARCHS[name];
  if (BUILDING_ARCHS[name]) return BUILDING_ARCHS[name];
  const keys = ['Cube.005', 'Cube.007', 'Cube.002', 'Cube.009', 'Cube.010', 'Cube.003', 'Cube.004'];
  return BUILDING_ARCHS[keys[fallbackIdx % keys.length]];
}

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

// ---------------------------------------------------------------- streets
// Regenerates a planned Kebayoran Baru-style street grid (Jl. Sisingamangaraja
// and Jl. Kebayoran Baru as wider avenues) and a neon road-strip PNG atlas.
const STREET_TEXTURES = ['img/streets.129cbd22.png', 'img/streets.7f922d96.png'];

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

function writePng(file, w, h, rgba) {
  const zlib = zlibMod;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(file, png);
}

// Road cross-section: u across (0..1), v along. R = mix factor toward paper
// (high = asphalt/dark, low = neon pencil colour); A = opacity mask.
function makeStreetTexture() {
  const w = 64, h = 32;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const v = (y + 0.5) / h;
      let R = 0.82 + 0.08 * (((x * 37 + y * 101 + ((x * y) % 13) * 7) % 17) / 16);
      let A = 1;
      const edge = Math.min(u, 1 - u);
      if (edge < 0.035) { R = 0; A = 0; } // outside road
      else if (edge < 0.075) { R = 0.05; A = 0.5; } // neon kerb glow
      else if (edge < 0.115) { R = 0.04; A = 1; } // edge line
      else if (u > 0.465 && u < 0.535) { R = 0.03; A = 1; } // centre line
      else if (((u > 0.27 && u < 0.30) || (u > 0.70 && u < 0.73)) && (v < 0.28 || (v > 0.5 && v < 0.78))) {
        R = 0.32; A = 0.9; // dashed lane lines
      }
      const i = (y * w + x) * 4;
      rgba[i] = Math.round(Math.max(0, Math.min(1, R)) * 255);
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
      rgba[i + 3] = Math.round(A * 255);
    }
  }
  return { w, h, rgba };
}

function processStreets(file) {
  const orig = readGlb(path.join(SRC, file));
  const L = 4.85, STEP = 0.3, Y = 0.014;
  const zLines = [
    { p: -3.75, hw: 0.055 }, { p: -2.5, hw: 0.055 }, { p: -1.25, hw: 0.055 },
    { p: 0, hw: 0.155 }, // Jl. Sisingamangaraja
    { p: 1.25, hw: 0.055 }, { p: 2.5, hw: 0.055 }, { p: 3.75, hw: 0.055 },
  ];
  const xLines = [
    { p: -3.75, hw: 0.055 }, { p: -2.5, hw: 0.055 }, { p: -1.25, hw: 0.055 },
    { p: 0, hw: 0.135 }, // Jl. Kebayoran Baru
    { p: 1.25, hw: 0.055 }, { p: 2.5, hw: 0.055 }, { p: 3.75, hw: 0.055 },
  ];
  const pos = [], uv = [], idx = [];
  // dir: 'z' = runs along z at x=fixed; 'x' = runs along x at z=fixed
  function strip(dir, fixed, hw, a0, a1) {
    const len = a1 - a0;
    if (len < 0.08) return;
    const n = Math.max(1, Math.ceil(len / STEP));
    const base = pos.length / 3;
    for (let i = 0; i <= n; i++) {
      const t = a0 + (len * i) / n;
      if (dir === 'z') pos.push(fixed - hw, Y, t, fixed + hw, Y, t);
      else pos.push(t, Y, fixed - hw, t, Y, fixed + hw);
      const v = Math.max(0, Math.min(1, (t + L) / (2 * L)));
      uv.push(0, 1 - v, 1, 1 - v);
    }
    for (let i = 0; i < n; i++) {
      const r = base + i * 2;
      if (dir === 'z') idx.push(r, r + 2, r + 1, r + 1, r + 2, r + 3);
      else idx.push(r, r + 1, r + 2, r + 1, r + 3, r + 2);
    }
  }
  // horizontal roads (continuous along x, overlapping vertical roads is
  // avoided by splitting the vertical ones between them)
  for (const zl of zLines) strip('x', zl.p, zl.hw, -L, L);
  for (const xl of xLines) {
    const zs = zLines.slice().sort((a, b) => a.p - b.p);
    let cur = -L;
    for (const zl of zs) {
      const a = zl.p - zl.hw, b = zl.p + zl.hw;
      if (a - cur > 0.08) strip('z', xl.p, xl.hw, cur, a);
      cur = Math.max(cur, b);
    }
    if (L - cur > 0.08) strip('z', xl.p, xl.hw, cur, L);
  }

  const builder = makeBuilder();
  const attrs = {};
  attrs.POSITION = builder.floats(pos, 'VEC3', 3, true);
  attrs.TEXCOORD_0 = builder.floats(uv, 'VEC2', 2);
  const built = builder.finish();
  const node = { name: (orig.json.nodes[0] && orig.json.nodes[0].name) || 'streets', mesh: 0 };
  writeGlb(path.join(OUT, file), {
    asset: orig.json.asset || { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [node],
    meshes: [{ name: (orig.json.meshes[0] && orig.json.meshes[0].name) || 'streets', primitives: [{ attributes: attrs, indices: builder.indices(idx), mode: 4 }] }],
    accessors: built.accessors,
    bufferViews: built.bufferViews,
    buffers: [],
  }, built.bin);

  const tex = makeStreetTexture();
  for (const rel of STREET_TEXTURES) writePng(path.join(OUT, rel), tex.w, tex.h, tex.rgba);
  return `streets grid: ${pos.length / 3} verts, ${idx.length / 3} tris; texture ${tex.w}x${tex.h} written to ${STREET_TEXTURES.join(', ')}`;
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
for (const f of STREET_FILES) {
  const rep = processStreets(f);
  console.log('\n=== streets ' + f + '\n' + rep);
}
console.log('\nDone. Kebayoran Baru theme generated.');
