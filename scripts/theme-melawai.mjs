// theme-melawai.mjs
// 1:1 procedural rebuild of Kelurahan Melawai (Blok M, Kebayoran Baru, South Jakarta)
// from real OpenStreetMap footprints (scripts/melawai-plan.json).
// World mapping: X = east metres / 160, Z = -north metres / 160 (10 world = 1600 m).
// Originals are read from scripts/glb-originals/ and written to public/.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlibMod from "node:zlib";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'scripts', 'glb-originals');
const OUT = path.join(ROOT, 'public');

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

// --- 3D block lettering (neon signage) ---
// Stroke skeletons on a 6-unit-high grid, [x0,y0,x1,y1], y from bottom(0) to top(6).
const GLYPHS = {
  B: { w: 4.0, s: [[0, 0, 0, 6], [0, 6, 2.8, 6], [2.8, 6, 3.9, 5.0], [3.9, 5.0, 3.9, 3.9], [3.9, 3.9, 2.8, 3.1], [2.8, 3.1, 0, 3.1], [2.8, 3.1, 4.0, 2.2], [4.0, 2.2, 4.0, 0.9], [4.0, 0.9, 2.8, 0], [2.8, 0, 0, 0]] },
  L: { w: 3.8, s: [[0, 0, 0, 6], [0, 0, 3.6, 0]] },
  O: { w: 4.4, s: [[1.0, 6, 3.4, 6], [3.4, 6, 4.4, 5.0], [4.4, 5.0, 4.4, 1.0], [4.4, 1.0, 3.4, 0], [3.4, 0, 1.0, 0], [1.0, 0, 0, 1.0], [0, 1.0, 0, 5.0], [0, 5.0, 1.0, 6]] },
  K: { w: 4.4, s: [[0, 0, 0, 6], [0, 2.9, 4.0, 6], [1.6, 3.7, 4.2, 0]] },
  M: { w: 5.6, s: [[0, 0, 0, 6], [0, 6, 2.8, 2.2], [2.8, 2.2, 5.6, 6], [5.6, 6, 5.6, 0]] },
  R: { w: 4.2, s: [[0, 0, 0, 6], [0, 6, 2.8, 6], [2.8, 6, 4.0, 5.0], [4.0, 5.0, 4.0, 3.8], [4.0, 3.8, 2.8, 2.8], [2.8, 2.8, 0, 2.8], [1.8, 2.8, 4.2, 0]] },
  T: { w: 5.0, s: [[0, 6, 5.0, 6], [2.5, 6, 2.5, 0]] },
  E: { w: 4.0, s: [[0, 0, 0, 6], [0, 6, 3.9, 6], [0, 3.1, 3.3, 3.1], [0, 0, 3.9, 0]] },
  I: { w: 1.0, s: [[0.5, 0, 0.5, 6]] },
  N: { w: 4.4, s: [[0, 0, 0, 6], [0, 6, 4.4, 0], [4.4, 0, 4.4, 6]] },
  A: { w: 4.6, s: [[0, 0, 2.3, 6], [2.3, 6, 4.6, 0], [0.9, 2.2, 3.7, 2.2]] },
  P: { w: 4.2, s: [[0, 0, 0, 6], [0, 6, 2.9, 6], [2.9, 6, 4.1, 5.0], [4.1, 5.0, 4.1, 3.6], [4.1, 3.6, 2.9, 2.6], [2.9, 2.6, 0, 2.6]] },
  S: { w: 4.0, s: [[3.8, 5.3, 3.0, 6], [3.0, 6, 0.8, 6], [0.8, 6, 0, 5.2], [0, 5.2, 0, 3.9], [0, 3.9, 0.9, 3.1], [0.9, 3.1, 3.1, 2.9], [3.1, 2.9, 4.0, 2.1], [4.0, 2.1, 4.0, 0.8], [4.0, 0.8, 3.2, 0], [3.2, 0, 1.0, 0], [1.0, 0, 0, 0.7]] },
  W: { w: 6.0, s: [[0, 6, 1.4, 0], [1.4, 0, 3.0, 4.2], [3.0, 4.2, 4.6, 0], [4.6, 0, 6.0, 6]] },
  U: { w: 4.2, s: [[0, 6, 0, 1.0], [0, 1.0, 1.0, 0], [1.0, 0, 3.2, 0], [3.2, 0, 4.2, 1.0], [4.2, 1.0, 4.2, 6]] },
  Q: { w: 4.4, s: [[1.0, 6, 3.4, 6], [3.4, 6, 4.4, 5.0], [4.4, 5.0, 4.4, 1.0], [4.4, 1.0, 3.4, 0], [3.4, 0, 1.0, 0], [1.0, 0, 0, 1.0], [0, 1.0, 0, 5.0], [0, 5.0, 1.0, 6], [2.6, 1.9, 4.6, -0.4]] },
  H: { w: 4.2, s: [[0, 0, 0, 6], [4.2, 0, 4.2, 6], [0, 3.1, 4.2, 3.1]] },
  G: { w: 4.4, s: [[0, 1.0, 0, 5.0], [0, 5.0, 1.0, 6], [1.0, 6, 3.6, 6], [3.6, 6, 4.4, 5.1], [4.4, 5.1, 4.4, 3.9], [4.4, 3.9, 2.4, 3.9], [4.4, 3.9, 4.4, 0.9], [4.4, 0.9, 3.5, 0], [3.5, 0, 1.0, 0], [1.0, 0, 0, 1.0]] },
  D: { w: 4.2, s: [[0, 0, 0, 6], [0, 6, 2.6, 6], [2.6, 6, 4.2, 4.6], [4.2, 4.6, 4.2, 1.4], [4.2, 1.4, 2.6, 0], [2.6, 0, 0, 0]] },
  '.': { w: 0.8, s: [[0.4, 0, 0.4, 0.5]] },
  '-': { w: 3.0, s: [[0, 3.0, 3.0, 3.0]] },
  ' ': { w: 2.2, s: [] },
};

// Extruded bar-sign helper shared by text3D.
function textBar(g, P, ax, ay, bx, by, th, dp, single = false) {
  const dx = bx - ax, dy = by - ay;
  const len = Math.hypot(dx, dy) || 1e-6;
  const ux = dx / len, uy = dy / len;
  const ex0 = ax - ux * th * 0.5, ey0 = ay - uy * th * 0.5;
  const ex1 = bx + ux * th * 0.5, ey1 = by + uy * th * 0.5;
  const nx = -uy * th * 0.5, ny = ux * th * 0.5;
  const l = [
    [ex0 + nx, ey0 + ny], [ex0 - nx, ey0 - ny],
    [ex1 - nx, ey1 - ny], [ex1 + nx, ey1 + ny],
  ];
  const zf = dp / 2, zb = -dp / 2;
  const F = (p) => P(p[0], p[1], zf);
  const B = (p) => P(p[0], p[1], zb);
  // front (+z local)
  quad(g, F(l[1]), F(l[2]), F(l[3]), F(l[0]));
  // back (-z local) — skipped for single-sided sign lettering
  if (!single) quad(g, B(l[0]), B(l[3]), B(l[2]), B(l[1]));
  // sides
  quad(g, F(l[1]), B(l[1]), B(l[2]), F(l[2])); // bottom
  quad(g, F(l[3]), B(l[3]), B(l[0]), F(l[0])); // top
  quad(g, F(l[0]), B(l[0]), B(l[1]), F(l[1])); // left
  quad(g, F(l[2]), B(l[2]), B(l[3]), F(l[3])); // right
}

// 3D extruded block text. (x,y,z) = anchor (baseline centre for horizontal,
// bottom centre for vertical); `height` = cap height. rot=0 faces +Z,
// rot=PI/2 faces +X.
function text3D(g, str, opts = {}) {
  const { x = 0, y = 0, z = 0, height = 1.2, thick, depth, rot = 0, vertical = false, gap = 2.0, vgap = 2.2, align = 'center', single = false } = opts;
  const s = height / 6;
  const th = thick ?? Math.max(0.05, height * 0.13);
  const dp = depth ?? Math.max(th * 1.1, 0.06);
  const chars = [...str.toUpperCase()];
  const c = Math.cos(rot), sn = Math.sin(rot);
  const P = (lx, ly, lz) => [x + lx * c + lz * sn, y + ly, z - lx * sn + lz * c];
  if (!vertical) {
    const items = chars.map((ch, i) => {
      const gl = GLYPHS[ch] || GLYPHS[' '];
      return { ch, gl, w: gl.w + (i < chars.length - 1 ? gap : 0) };
    });
    const total = items.reduce((a, it) => a + it.w, 0);
    let cur = (align === 'left' ? 0 : -total / 2) * s;
    for (const it of items) {
      if (it.ch !== ' ') {
        for (const st of it.gl.s) {
          textBar(g, P, cur + st[0] * s, st[1] * s, cur + st[2] * s, st[3] * s, th, dp, single);
        }
      }
      cur += it.w * s;
    }
  } else {
    const spacings = chars.map((ch, i) => (ch === ' ' ? 2.5 : 6) + (i < chars.length - 1 ? vgap : 0));
    const total = spacings.reduce((a, b) => a + b, 0) * s;
    let curY = total;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (ch !== ' ') {
        const gl = GLYPHS[ch] || GLYPHS[' '];
        const base = curY - 6 * s;
        const xoff = -(gl.w * s) / 2;
        for (const st of gl.s) {
          textBar(g, P, xoff + st[0] * s, base + st[1] * s, xoff + st[2] * s, base + st[3] * s, th, dp, single);
        }
      }
      curY -= spacings[i] * s;
    }
  }
}

// --- Blok M (Melawai / Kebayoran Baru, South Jakarta) buildings ---

// Ruko Blok M: 2-storey shophouse with awning, fascia sign, blade sign,
// rooftop billboard, water tank and AC units.
function archRukoBlokM(g) {
  box(g, { y: 0, w: 5.0, d: 4.2, h: 2.0 });
  box(g, { y: 2.0, w: 5.4, d: 4.6, h: 0.18 });
  box(g, { y: 2.18, w: 5.0, d: 4.2, h: 1.5 });
  box(g, { y: 3.68, w: 5.3, d: 4.5, h: 0.22 });
  // shopfront awning + posts
  box(g, { y: 2.05, z: 2.75, w: 4.8, d: 1.2, h: 0.14 });
  box(g, { x: -2.35, y: 0, z: 2.6, w: 0.16, d: 0.16, h: 2.05 });
  box(g, { x: 2.35, y: 0, z: 2.6, w: 0.16, d: 0.16, h: 2.05 });
  // roller shutter + glass
  box(g, { x: -1.2, y: 0.1, z: 2.12, w: 1.9, d: 0.1, h: 1.7 });
  box(g, { x: 1.25, y: 0.1, z: 2.12, w: 1.5, d: 0.1, h: 1.7 });
  // fascia signboard + blade sign
  box(g, { x: 0, y: 2.5, z: 2.14, w: 4.4, d: 0.14, h: 0.85 });
  box(g, { x: 2.62, y: 2.42, z: 2.2, w: 0.75, d: 0.14, h: 1.5 });
  box(g, { x: 2.42, y: 3.0, z: 2.2, w: 0.34, d: 0.2, h: 0.12 });
  // rooftop billboard
  box(g, { x: -0.6, y: 4.06, z: -0.6, w: 3.0, d: 0.18, h: 0.95 });
  box(g, { x: -1.9, y: 3.9, z: -0.55, w: 0.14, d: 0.14, h: 0.75 });
  box(g, { x: 0.7, y: 3.9, z: -0.55, w: 0.14, d: 0.14, h: 0.75 });
  // water tank + AC
  cyl(g, { x: 1.7, y: 3.9, z: -1.1, r0: 0.42, r1: 0.42, h: 0.65, seg: 8 });
  box(g, { x: -1.9, y: 3.9, z: 1.1, w: 0.7, d: 0.7, h: 0.45 });
}

// Melawai shophouse / cafe row: three narrow units of varying heights with
// awnings, blade signs, cafe tables and a rooftop billboard.
function archRukoMelawaiRow(g) {
  const units = [
    { x: -2.95, w: 2.6, h1: 2.0, h2: 1.05, awn: 0.85 },
    { x: 0.0, w: 2.7, h1: 2.25, h2: 1.35, awn: 1.0 },
    { x: 2.95, w: 2.6, h1: 2.05, h2: 0.95, awn: 0.7 },
  ];
  for (const u of units) {
    box(g, { x: u.x, y: 0, w: u.w, d: 2.6, h: u.h1 });
    box(g, { x: u.x, y: u.h1, w: u.w + 0.4, d: 3.0, h: 0.16 });
    box(g, { x: u.x, y: u.h1 + 0.16, w: u.w, d: 2.6, h: u.h2 });
    box(g, { x: u.x, y: u.h1 + 0.16 + u.h2, w: u.w + 0.24, d: 2.84, h: 0.18 });
    // awning slab
    box(g, { x: u.x, y: u.h1 + 0.02, z: 1.55 + u.awn / 2, w: u.w - 0.2, d: u.awn, h: 0.12 });
    // fascia signboard
    box(g, { x: u.x, y: u.h1 + 0.3, z: 1.34, w: u.w - 0.5, d: 0.12, h: 0.6 });
    // projecting blade sign
    box(g, { x: u.x + u.w / 2 - 0.2, y: u.h1 + 0.3, z: 1.56, w: 0.12, d: 0.62, h: 0.8 });
    // shutter
    box(g, { x: u.x - 0.25, y: 0.08, z: 1.31, w: u.w * 0.55, d: 0.08, h: u.h1 - 0.35 });
    // cafe table + stools out front
    cyl(g, { x: u.x + 0.55, y: 0.0, z: 2.25, r0: 0.06, r1: 0.06, h: 0.55, seg: 5 });
    box(g, { x: u.x + 0.55, y: 0.55, z: 2.25, w: 0.55, d: 0.55, h: 0.08 });
    box(g, { x: u.x + 0.05, y: 0, z: 2.2, w: 0.28, d: 0.28, h: 0.3 });
    box(g, { x: u.x + 1.05, y: 0, z: 2.2, w: 0.28, d: 0.28, h: 0.3 });
  }
  // rooftop billboard over the centre unit
  box(g, { x: 0, y: 4.25, z: -0.3, w: 2.3, d: 0.16, h: 0.95 });
  box(g, { x: -0.9, y: 3.94, z: -0.25, w: 0.14, d: 0.14, h: 0.6 });
  box(g, { x: 0.9, y: 3.94, z: -0.25, w: 0.14, d: 0.14, h: 0.6 });
  // water tank at the back
  cyl(g, { x: 2.8, y: 3.34, z: -0.9, r0: 0.4, r1: 0.4, h: 0.6, seg: 8 });
}

// Plaza / commercial block: podium, setback upper floors, glass canopy
// entrance, vertical sign fin and rooftop billboard.
function archPlazaBlokM(g) {
  box(g, { y: 0, w: 5.6, d: 4.0, h: 2.3 });
  box(g, { y: 2.3, w: 5.9, d: 4.3, h: 0.2 });
  box(g, { x: -0.3, y: 2.5, w: 4.4, d: 3.2, h: 1.5 });
  box(g, { x: -0.3, y: 4.0, w: 4.7, d: 3.5, h: 0.2 });
  // vertical sign fin
  box(g, { x: 2.35, y: 1.9, z: 1.9, w: 1.0, d: 0.28, h: 2.7 });
  box(g, { x: 2.35, y: 4.6, z: 1.9, w: 1.2, d: 0.34, h: 0.12 });
  // entrance canopy + posts
  box(g, { x: -0.6, y: 2.0, z: 2.55, w: 3.4, d: 1.5, h: 0.16 });
  box(g, { x: -2.1, y: 0, z: 3.1, w: 0.16, d: 0.16, h: 2.0 });
  box(g, { x: 0.9, y: 0, z: 3.1, w: 0.16, d: 0.16, h: 2.0 });
  // glass entrance
  box(g, { x: -0.6, y: 0.1, z: 2.03, w: 2.4, d: 0.1, h: 1.8 });
  // roof equipment
  box(g, { x: -1.8, y: 2.5, z: -1.2, w: 0.8, d: 0.8, h: 0.5 });
  cyl(g, { x: 1.4, y: 2.5, z: -0.5, r0: 0.45, r1: 0.45, h: 0.7, seg: 8 });
  // rooftop billboard
  box(g, { x: -0.3, y: 4.35, z: -1.2, w: 3.4, d: 0.16, h: 0.9 });
  box(g, { x: -1.7, y: 4.2, z: -1.1, w: 0.14, d: 0.14, h: 0.6 });
  box(g, { x: 1.1, y: 4.2, z: -1.1, w: 0.14, d: 0.14, h: 0.6 });
}

// PKL kaki lima food stalls: two tarp tents, a gerobak cart, tables, crates
// and banner strips.
function archPklBlokM(g) {
  for (const [tx, tw, th] of [[-1.65, 2.2, 1.9], [1.65, 2.2, 1.85]]) {
    box(g, { x: tx - tw / 2 + 0.1, y: 0, z: -1.2, w: 0.1, d: 0.1, h: th });
    box(g, { x: tx + tw / 2 - 0.1, y: 0, z: -1.2, w: 0.1, d: 0.1, h: th });
    box(g, { x: tx - tw / 2 + 0.1, y: 0, z: 1.0, w: 0.1, d: 0.1, h: th });
    box(g, { x: tx + tw / 2 - 0.1, y: 0, z: 1.0, w: 0.1, d: 0.1, h: th });
    hipRoof(g, { x: tx, y: th, z: -0.1, w: tw + 0.5, d: 2.9, h: 0.65, axis: 'x' });
    // counter table
    box(g, { x: tx, y: 0, z: 0.15, w: tw - 0.6, d: 0.85, h: 0.78 });
    // banner strip
    box(g, { x: tx, y: th - 0.5, z: 1.3, w: tw - 0.3, d: 0.06, h: 0.42 });
    // crates / jerrycans
    box(g, { x: tx - 0.7, y: 0, z: 1.3, w: 0.42, d: 0.42, h: 0.35 });
    box(g, { x: tx + 0.65, y: 0, z: 1.25, w: 0.5, d: 0.4, h: 0.3 });
    // stool
    box(g, { x: tx + 0.1, y: 0, z: 1.25, w: 0.3, d: 0.3, h: 0.32 });
  }
  // gerobak cart in the centre
  box(g, { x: 0, y: 0.42, z: 0.45, w: 1.25, d: 0.75, h: 0.42 });
  box(g, { x: 0, y: 0.0, z: 0.45, w: 0.95, d: 0.68, h: 0.42 });
  box(g, { x: 0, y: 0.84, z: 0.45, w: 1.35, d: 0.82, h: 0.08 });
  box(g, { x: 0, y: 0.92, z: 0.45, w: 0.4, d: 0.4, h: 0.22 });
  // street umbrella
  cyl(g, { x: 1.0, y: 0.0, z: -0.2, r0: 0.05, r1: 0.05, h: 1.7, seg: 5 });
  cyl(g, { x: 1.0, y: 1.7, z: -0.2, r0: 0.85, r1: 0.1, h: 0.4, seg: 8 });
}

// Hotel Melawai: six-storey hotel tower with balcony bands, entrance
// canopy, vertical HOTEL blade sign and rooftop lettering.
function archHotelMelawai(g) {
  box(g, { y: 0, w: 5.4, d: 4.0, h: 1.4 });
  box(g, { y: 1.4, w: 5.7, d: 4.3, h: 0.16 });
  // entrance canopy + posts + glass doors
  box(g, { x: -0.5, y: 1.85, z: 2.5, w: 3.6, d: 1.5, h: 0.15 });
  box(g, { x: -2.1, y: 0, z: 3.05, w: 0.18, d: 0.18, h: 1.85 });
  box(g, { x: 1.1, y: 0, z: 3.05, w: 0.18, d: 0.18, h: 1.85 });
  box(g, { x: -0.5, y: 0.1, z: 2.03, w: 2.4, d: 0.1, h: 1.65 });
  // tower shaft + balcony bands
  box(g, { x: -0.3, y: 1.56, z: -0.3, w: 4.2, d: 3.2, h: 4.7 });
  for (let k = 0; k < 5; k++) box(g, { x: -0.3, y: 2.0 + k * 0.92, z: -0.3, w: 4.48, d: 3.48, h: 0.12 });
  // roof parapet + tank + AC
  box(g, { x: -0.3, y: 6.26, z: -0.3, w: 4.4, d: 3.4, h: 0.2 });
  cyl(g, { x: 1.0, y: 6.46, z: -1.1, r0: 0.42, r1: 0.42, h: 0.62, seg: 8 });
  box(g, { x: -1.5, y: 6.46, z: -0.9, w: 0.7, d: 0.7, h: 0.42 });
  // rooftop lettering on frame
  box(g, { x: -0.3, y: 6.46, z: 1.36, w: 5.1, d: 0.14, h: 0.5 });
  box(g, { x: -2.6, y: 6.46, z: 1.3, w: 0.12, d: 0.12, h: 0.5 });
  box(g, { x: -0.3, y: 6.46, z: 1.3, w: 0.12, d: 0.12, h: 0.5 });
  box(g, { x: 2.0, y: 6.46, z: 1.3, w: 0.12, d: 0.12, h: 0.5 });
  text3D(g, 'HOTEL MELAWAI', { x: -0.3, y: 6.52, z: 1.45, height: 0.4, thick: 0.07, depth: 0.05 });
  // vertical blade sign 'HOTEL' on tower front
  box(g, { x: 2.16, y: 1.9, z: 1.48, w: 0.56, d: 0.24, h: 3.0 });
  text3D(g, 'HOTEL', { x: 2.16, y: 2.08, z: 1.59, height: 0.4, vertical: true, thick: 0.105, depth: 0.06 });
}

// Pasar Melawai: market hall with three gabled roofs, tarp awning, signboard
// lettering 'PASAR MELAWAI', stalls, produce crates and benches.
function archPasarMelawai(g) {
  box(g, { y: 0, w: 8.6, d: 4.2, h: 2.6 });
  hipRoof(g, { x: -2.9, y: 2.6, z: 0, w: 2.85, d: 4.8, h: 1.3, axis: 'z' });
  hipRoof(g, { x: 0, y: 2.6, z: 0, w: 2.85, d: 4.8, h: 1.3, axis: 'z' });
  hipRoof(g, { x: 2.9, y: 2.6, z: 0, w: 2.85, d: 4.8, h: 1.3, axis: 'z' });
  // front awning + posts
  box(g, { y: 2.0, z: 2.55, w: 8.4, d: 1.3, h: 0.14 });
  for (const px of [-4.0, 0, 4.0]) box(g, { x: px, y: 0, z: 3.15, w: 0.18, d: 0.18, h: 2.0 });
  // signboard + lettering
  box(g, { x: 0, y: 2.14, z: 3.05, w: 7.4, d: 0.14, h: 1.05 });
  text3D(g, 'PASAR MELAWAI', { x: 0, y: 2.39, z: 3.16, height: 0.56, thick: 0.085, depth: 0.05 });
  // entrance shutter
  box(g, { x: 0, y: 0.1, z: 2.13, w: 3.2, d: 0.1, h: 1.75 });
  // produce stalls in front
  for (const [sx, sw] of [[-3.2, 1.4], [-1.5, 1.1], [1.6, 1.2], [3.3, 1.3]]) {
    box(g, { x: sx, y: 0, z: 2.75, w: sw, d: 0.6, h: 0.55 });
    box(g, { x: sx, y: 0.55, z: 2.75, w: sw - 0.2, d: 0.45, h: 0.16 });
  }
  // crates and benches
  box(g, { x: -3.9, y: 0, z: 3.3, w: 0.5, d: 0.45, h: 0.4 });
  box(g, { x: 3.95, y: 0, z: 3.25, w: 0.5, d: 0.45, h: 0.45 });
  box(g, { x: 0.3, y: 0, z: 3.35, w: 1.2, d: 0.32, h: 0.32 });
  // roof vents
  for (const vx of [-3.6, 3.6]) box(g, { x: vx, y: 2.6, z: -1.6, w: 0.6, d: 0.6, h: 0.5 });
}

// MRT entrance pod: plinth, four posts, canopy with skylight, glass lift
// shaft, stairs and a vertical MRT totem fin.
function archMrtPod(g) {
  box(g, { y: 0, w: 3.4, d: 3.6, h: 0.22 });
  for (const [px, pz] of [[-1.35, -1.35], [1.35, -1.35], [-1.35, 1.35], [1.35, 1.35]]) {
    box(g, { x: px, y: 0.22, z: pz, w: 0.22, d: 0.22, h: 2.2 });
  }
  // canopy + raised skylight
  box(g, { y: 2.42, w: 3.9, d: 4.0, h: 0.22 });
  box(g, { y: 2.64, w: 3.5, d: 3.6, h: 0.12 });
  // glass lift shaft
  cyl(g, { x: 0.95, y: 0.22, z: -0.9, r0: 0.62, r1: 0.62, h: 2.2, seg: 8 });
  // stairs at front
  box(g, { x: -0.4, y: 0.0, z: 1.95, w: 1.5, d: 0.5, h: 0.22 });
  box(g, { x: -0.4, y: 0.0, z: 1.6, w: 1.5, d: 0.34, h: 0.34 });
  box(g, { x: -0.4, y: 0.0, z: 1.3, w: 1.5, d: 0.34, h: 0.46 });
  // side glass panels
  box(g, { x: -1.35, y: 0.22, z: 0, w: 0.12, d: 2.5, h: 2.0 });
  box(g, { x: 1.35, y: 0.22, z: 0.4, w: 0.12, d: 1.2, h: 2.0 });
  // vertical MRT totem fin front-left
  box(g, { x: -1.76, y: 0.0, z: 1.7, w: 0.62, d: 0.24, h: 2.75 });
  text3D(g, 'MRT', { x: -1.76, y: 0.45, z: 1.83, height: 0.58, vertical: true, thick: 0.11, depth: 0.05 });
  // small 'MRT' fascia on canopy front
  text3D(g, 'MRT', { x: -0.1, y: 2.46, z: 2.03, height: 0.36, thick: 0.07, depth: 0.04 });
}

// TransJakarta-style halte: long platform, posts, roof, back panel with ad
// box, bench, route sign with 'BLOK M' lettering and stop pole.
function archHalteTransJakarta(g) {
  box(g, { y: 0, w: 2.2, d: 6.6, h: 0.16 });
  for (const pz of [-3.0, -1.0, 1.0, 3.0]) {
    box(g, { x: -0.95, y: 0.16, z: pz, w: 0.14, d: 0.14, h: 1.9 });
    box(g, { x: 0.95, y: 0.16, z: pz, w: 0.14, d: 0.14, h: 1.9 });
  }
  box(g, { y: 2.06, w: 2.7, d: 6.9, h: 0.16 });
  box(g, { y: 2.22, w: 1.0, d: 6.6, h: 0.08 });
  // back wall + ad panel
  box(g, { x: 0.95, y: 0.35, z: 0, w: 0.1, d: 5.4, h: 1.3 });
  box(g, { x: 1.0, y: 0.7, z: 1.4, w: 0.12, d: 1.3, h: 0.95 });
  // bench
  box(g, { x: 0.3, y: 0.55, z: -0.6, w: 0.55, d: 2.6, h: 0.1 });
  box(g, { x: 0.3, y: 0.16, z: -1.6, w: 0.45, d: 0.14, h: 0.4 });
  box(g, { x: 0.3, y: 0.16, z: 0.4, w: 0.45, d: 0.14, h: 0.4 });
  // route signboard on roof edge
  box(g, { y: 2.24, z: 3.32, w: 2.3, d: 0.14, h: 0.62 });
  text3D(g, 'BLOK M', { x: 0, y: 2.36, z: 3.41, height: 0.38, thick: 0.055, depth: 0.04 });
  // stop pole with rounded sign plate
  cyl(g, { x: -1.15, y: 0, z: 3.5, r0: 0.06, r1: 0.06, h: 2.7, seg: 6 });
  box(g, { x: -1.15, y: 2.3, z: 3.5, w: 0.52, d: 0.1, h: 0.62 });
}

// Street lamp with twin arms, hanging neon banners: 'lampu jalan Blok M'.
function archLampuBanner(g) {
  box(g, { x: 0, y: 0, z: 0, w: 1.1, d: 1.1, h: 0.3 });
  box(g, { x: 0, y: 0.3, z: 0, w: 0.62, d: 0.62, h: 0.55 });
  cyl(g, { x: 0, y: 0.85, z: 0, r0: 0.17, r1: 0.1, h: 4.4, seg: 6 });
  // top lamp arm along +Z
  box(g, { x: 0, y: 5.05, z: 0.75, w: 0.14, d: 1.9, h: 0.12 });
  box(g, { x: 0, y: 4.86, z: 1.62, w: 0.34, d: 0.62, h: 0.18 });
  // lower arm opposite
  box(g, { x: 0, y: 3.95, z: -0.65, w: 0.12, d: 1.6, h: 0.12 });
  box(g, { x: 0, y: 3.77, z: -1.42, w: 0.32, d: 0.56, h: 0.16 });
  // hanging banner plates
  box(g, { x: 0.42, y: 3.55, z: 0.7, w: 0.72, d: 0.1, h: 1.05 });
  box(g, { x: -0.42, y: 3.45, z: 0.7, w: 0.72, d: 0.1, h: 0.95 });
  box(g, { x: 0, y: 3.3, z: 0, w: 0.12, d: 1.7, h: 0.1 });
}

// MRT totem bollard: base block, pole and sign box with vertical MRT bars.
function archMrtTotem(g) {
  box(g, { y: 0, w: 2.0, d: 2.0, h: 0.5 });
  cyl(g, { y: 0.5, r0: 0.35, r1: 0.3, h: 3.0, seg: 8 });
  box(g, { y: 3.5, w: 1.8, d: 0.55, h: 2.4 });
  box(g, { y: 5.9, w: 1.65, d: 0.5, h: 0.12 });
  text3D(g, 'MRT', { x: 0, y: 3.68, z: 0.0, height: 0.56, vertical: true, thick: 0.16, depth: 0.62 });
}

// MRT vertical totem sign (avize 26 signs): glowing board with 'MRT'
// stacked vertically; built in the mesh's own (thin x, tall y, wide z) raw
// proportions so fitBounds keeps the layout.
function archTotemBlokM(g, bbox) {
  const cx = (bbox.min[0] + bbox.max[0]) / 2;
  const cz = (bbox.min[2] + bbox.max[2]) / 2;
  const sx = bbox.max[0] - bbox.min[0];
  const sy = bbox.max[1] - bbox.min[1];
  const sz = bbox.max[2] - bbox.min[2];
  // plinth, board, cap
  box(g, { x: cx, y: 0, z: cz, w: sx, d: sz, h: sy * 0.08 });
  box(g, { x: cx, y: sy * 0.08, z: cz, w: sx * 0.82, d: sz * 0.94, h: sy * 0.84 });
  box(g, { x: cx, y: sy * 0.92, z: cz, w: sx, d: sz, h: sy * 0.08 });
  // vertical 'MRT' on both broad faces (+X / -X): rot PI/2 maps glyph width
  // to Z and extrusion depth to X, so the bars pierce the board.
  text3D(g, 'MRT', {
    x: cx, y: sy * 0.13, z: cz,
    height: (sy * 0.76) / 3.733,
    vertical: true,
    thick: sz * 0.075,
    depth: sx * 0.92,
    rot: Math.PI / 2,
  });
}

// --- Blok M mega landmarks (single-instance meshes grown to world scale) ---

// Menara Blok M / Hotel Melawai tower: podium, entrance canopy, 12-storey
// shaft with floor bands, setbacks, spire, huge vertical BLOK M neon blade
// sign and HOTEL MELAWAI podium lettering.
function archMenaraBlokM(g) {
  // podium + trim
  box(g, { y: 0, w: 8, d: 8, h: 2.2 });
  box(g, { y: 2.2, w: 8.4, d: 8.4, h: 0.25 });
  // entrance canopy + posts + glass doors
  box(g, { x: 0, y: 1.9, z: 4.7, w: 5.2, d: 1.8, h: 0.22 });
  box(g, { x: -2.3, y: 0, z: 5.45, w: 0.22, d: 0.22, h: 1.9 });
  box(g, { x: 2.3, y: 0, z: 5.45, w: 0.22, d: 0.22, h: 1.9 });
  box(g, { x: 0, y: 0.1, z: 4.03, w: 3.2, d: 0.1, h: 1.8 });
  // tower shaft + floor bands
  box(g, { x: 0, y: 2.45, z: 0, w: 4.6, d: 4.4, h: 6.0 });
  for (let k = 0; k < 5; k++) box(g, { x: 0, y: 2.9 + k * 1.15, z: 0, w: 4.75, d: 4.55, h: 0.1 });
  // setbacks + crown
  box(g, { x: 0, y: 8.45, z: 0, w: 5.0, d: 4.8, h: 0.25 });
  box(g, { x: 0, y: 8.7, z: 0, w: 3.4, d: 3.2, h: 1.2 });
  box(g, { x: 0, y: 9.9, z: 0, w: 6.6, d: 3.8, h: 0.18 });
  // spire
  cyl(g, { x: 0, y: 10.08, z: 0, r0: 0.55, r1: 0.36, h: 0.5, seg: 8 });
  cyl(g, { x: 0, y: 10.58, z: 0, r0: 0.16, r1: 0.05, h: 1.46, seg: 6 });
  // giant free-standing rooftop lettering 'BLOK M' (against the sky)
  box(g, { x: 0, y: 10.08, z: 0.06, w: 6.4, d: 0.1, h: 0.1 });
  for (const px of [-3.0, 3.0]) box(g, { x: px, y: 10.08, z: 0.05, w: 0.14, d: 0.14, h: 0.4 });
  text3D(g, 'BLOK M', { x: 0, y: 10.2, z: 0.42, height: 1.1, thick: 0.19, depth: 0.07 });
  // vertical neon blade sign 'BLOK M' on tower front (+Z), open frame
  for (const sx of [-0.64, 0.64]) box(g, { x: sx, y: 2.75, z: 2.31, w: 0.12, d: 0.16, h: 5.5 });
  box(g, { x: 0, y: 8.25, z: 2.31, w: 1.4, d: 0.18, h: 0.12 });
  box(g, { x: 0, y: 2.75, z: 2.31, w: 1.4, d: 0.18, h: 0.12 });
  box(g, { x: 0, y: 5.5, z: 2.22, w: 0.3, d: 0.22, h: 0.2 });
  text3D(g, 'BLOK M', { x: 0, y: 2.95, z: 2.5, height: 0.7, vertical: true, thick: 0.27, depth: 0.07 });
  // podium lettering 'HOTEL MELAWAI'
  box(g, { x: 0, y: 2.45, z: 4.15, w: 7.0, d: 0.2, h: 0.78 });
  text3D(g, 'HOTEL MELAWAI', { x: 0, y: 2.57, z: 4.27, height: 0.53, thick: 0.105, depth: 0.06 });
}

// Terminal Blok M: bus terminal with hall on the left, columned canopy over
// the bus bays, two buses, curbs, support columns and giant front fascia
// lettering 'TERMINAL BLOK M'.
function archTerminalBlokM(g) {
  // platform slab
  box(g, { y: 0, w: 14, d: 9.6, h: 0.18 });
  // terminal hall (left / back)
  box(g, { x: -4.2, y: 0.18, z: -0.6, w: 4.6, d: 8.0, h: 1.9 });
  box(g, { x: -4.2, y: 2.08, z: -0.6, w: 5.0, d: 8.4, h: 0.16 });
  for (let k = 0; k < 3; k++) box(g, { x: -4.2, y: 2.24, z: -3.2 + k * 2.4, w: 4.8, d: 0.5, h: 0.12 });
  // hall windows/doors front
  box(g, { x: -4.2, y: 0.35, z: 3.45, w: 3.4, d: 0.1, h: 1.5 });
  // canopy columns
  for (const [px, pz] of [[-1.0, -3.9], [-1.0, -0.6], [-1.0, 2.7], [6.2, -3.9], [6.2, -0.6], [6.2, 2.7]]) {
    box(g, { x: px, y: 0.18, z: pz, w: 0.22, d: 0.22, h: 2.2 });
  }
  // canopy slab + raised vent
  box(g, { x: 2.6, y: 2.38, z: -0.6, w: 7.8, d: 7.9, h: 0.2 });
  box(g, { x: 2.6, y: 2.58, z: -0.6, w: 5.4, d: 6.6, h: 0.12 });
  // bus bay curbs
  box(g, { x: 2.6, y: 0.18, z: 0.9, w: 7.4, d: 0.3, h: 0.09 });
  box(g, { x: 2.6, y: 0.18, z: -2.3, w: 7.4, d: 0.3, h: 0.09 });
  // buses
  for (const [bx, bz] of [[2.5, -1.5], [2.7, 0.25]]) {
    box(g, { x: bx, y: 0.3, z: bz, w: 4.6, d: 1.15, h: 1.25 });
    box(g, { x: bx, y: 1.55, z: bz, w: 4.3, d: 1.05, h: 0.12 });
    box(g, { x: bx + 0.6, y: 1.16, z: bz, w: 2.9, d: 1.19, h: 0.5 });
    box(g, { x: bx + 2.32, y: 0.85, z: bz, w: 0.06, d: 0.95, h: 0.55 });
    box(g, { x: bx + 2.36, y: 1.62, z: bz, w: 0.1, d: 0.95, h: 0.18 });
  }
  // slim sign frame set BEHIND the giant free-standing letters so the whole
  // 'TERMINAL BLOK M' reads cleanly against the background
  for (const px of [-6.9, 6.9]) box(g, { x: px, y: 0.18, z: 4.42, w: 0.16, d: 0.16, h: 2.3 });
  box(g, { x: 0, y: 2.42, z: 4.5, w: 13.9, d: 0.14, h: 0.12 });
  box(g, { x: 0, y: 3.72, z: 4.5, w: 13.9, d: 0.14, h: 0.08 });
  text3D(g, 'TERMINAL BLOK M', { x: 0, y: 2.64, z: 4.88, height: 0.94, thick: 0.16, depth: 0.06, single: true });
  // twin lettering north of the frame (faces north, reads cleanly from both sides)
  text3D(g, 'TERMINAL BLOK M', { x: 0, y: 2.64, z: 4.22, height: 0.94, thick: 0.16, depth: 0.06, rot: Math.PI, single: true });
}

// Blok M Square: mall podium, upper cinema block, atrium drum + dome,
// entrance canopy, roof equipment and giant rooftop 'BLOK M SQUARE' letters.
function archBlokMSquare(g) {
  // podium + trim
  box(g, { y: 0, w: 14, d: 9.5, h: 2.5 });
  box(g, { y: 2.5, w: 14.6, d: 10.1, h: 0.28 });
  // upper block
  box(g, { x: -2.2, y: 2.78, z: -0.6, w: 8.4, d: 6.2, h: 1.8 });
  box(g, { x: -2.2, y: 4.58, z: -0.6, w: 8.9, d: 6.7, h: 0.26 });
  // atrium drum + dome (right)
  cyl(g, { x: 4.4, y: 2.78, z: -0.6, r0: 2.4, r1: 2.1, h: 1.5, seg: 12 });
  dome(g, { x: 4.4, y: 4.28, z: -0.6, r: 2.1, h: 0.85, seg: 12, rings: 4 });
  // entrance canopy + posts
  box(g, { x: -1.4, y: 2.0, z: 5.5, w: 8.6, d: 2.2, h: 0.22 });
  for (const px of [-5.2, -1.4, 2.4]) box(g, { x: px, y: 0, z: 6.3, w: 0.24, d: 0.24, h: 2.0 });
  // glass entrance band
  box(g, { x: -2.2, y: 0.15, z: 4.78, w: 8.4, d: 0.1, h: 2.2 });
  // roof equipment
  box(g, { x: 4.6, y: 2.78, z: 2.6, w: 1.1, d: 0.9, h: 0.55 });
  cyl(g, { x: 3.2, y: 2.78, z: 3.3, r0: 0.45, r1: 0.45, h: 0.7, seg: 8 });
  // rooftop sign frame behind the giant free-standing 'BLOK M SQUARE' (raised on
  // tall posts so the full lettering clears the roofline from every side)
  box(g, { x: 0, y: 6.64, z: 2.6, w: 14.1, d: 0.12, h: 0.1 });
  for (const px of [-6.9, 6.9]) {
    box(g, { x: px, y: 4.84, z: 2.58, w: 0.16, d: 0.16, h: 1.8 });
    box(g, { x: px, y: 6.64, z: 2.58, w: 0.16, d: 0.16, h: 1.36 });
  }
  text3D(g, 'BLOK M SQUARE', { x: 0, y: 6.78, z: 2.93, height: 1.15, thick: 0.19, depth: 0.06, single: true });
  // twin lettering north of the frame (faces north, reads cleanly from both sides)
  text3D(g, 'BLOK M SQUARE', { x: 0, y: 6.78, z: 2.38, height: 1.15, thick: 0.19, depth: 0.06, rot: Math.PI, single: true });
}

// Stasiun MRT Blok M: concourse slab, long columned canopy with skylight,
// three entrance pods, lift shaft, vertical MRT pylon and giant fascia
// lettering 'MRT BLOK M'.
function archMrtStationBlokM(g) {
  // concourse slab
  box(g, { y: 0, w: 13.4, d: 8.0, h: 0.35 });
  // canopy columns
  for (const px of [-6.2, -3.1, 0, 3.1, 6.2]) {
    for (const pz of [-3.3, 3.3]) box(g, { x: px, y: 0.35, z: pz, w: 0.24, d: 0.24, h: 2.55 });
  }
  // canopy roof + ribs + skylight
  box(g, { y: 2.9, w: 14.0, d: 8.8, h: 0.22 });
  for (const pz of [-3.6, -1.8, 0, 1.8, 3.6]) box(g, { y: 3.12, z: pz, w: 14.0, d: 0.14, h: 0.14 });
  box(g, { x: 0, y: 3.12, z: 0, w: 8.0, d: 3.2, h: 0.18 });
  // three entrance pods at front
  for (const px of [-4.4, 0, 4.4]) {
    box(g, { x: px - 1.05, y: 0.35, z: 4.15, w: 0.18, d: 1.7, h: 1.9 });
    box(g, { x: px + 1.05, y: 0.35, z: 4.15, w: 0.18, d: 1.7, h: 1.9 });
    box(g, { x: px, y: 2.3, z: 4.2, w: 2.5, d: 2.1, h: 0.16 });
    box(g, { x: px, y: 0.35, z: 4.55, w: 1.8, d: 0.9, h: 0.35 });
    box(g, { x: px, y: 0.0, z: 5.15, w: 1.8, d: 0.5, h: 0.2 });
  }
  // lift shaft
  cyl(g, { x: 2.35, y: 0.35, z: 3.4, r0: 0.72, r1: 0.72, h: 2.6, seg: 10 });
  // vertical MRT pylon (left front)
  box(g, { x: -6.6, y: 0.0, z: 4.3, w: 0.85, d: 0.4, h: 3.3 });
  box(g, { x: -6.6, y: 3.3, z: 4.3, w: 1.0, d: 0.5, h: 0.12 });
  text3D(g, 'MRT', { x: -6.6, y: 0.6, z: 4.53, height: 0.62, vertical: true, thick: 0.1, depth: 0.05 });
  // slim sign frame behind the giant free-standing 'MRT BLOK M' letters
  for (const px of [-6.85, 6.85]) box(g, { x: px, y: 3.12, z: 4.12, w: 0.18, d: 0.18, h: 1.55 });
  box(g, { x: 0, y: 3.12, z: 4.18, w: 13.9, d: 0.12, h: 0.1 });
  box(g, { x: 0, y: 4.72, z: 4.18, w: 13.9, d: 0.12, h: 0.08 });
  text3D(g, 'MRT BLOK M', { x: 0, y: 3.3, z: 4.54, height: 1.28, thick: 0.19, depth: 0.06, single: true });
  // twin lettering north of the frame (faces north, reads cleanly from both sides)
  text3D(g, 'MRT BLOK M', { x: 0, y: 3.3, z: 3.90, height: 1.28, thick: 0.19, depth: 0.06, rot: Math.PI, single: true });
  // station info totems at front corners
  box(g, { x: 5.9, y: 0.35, z: 4.5, w: 0.6, d: 0.3, h: 1.9 });
  box(g, { x: 5.9, y: 0.35, z: 4.5, w: 0.8, d: 0.3, h: 0.14 });
}

// --- tropical trees of Blok M ---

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

// ================================================================
// PART 2 — Melawai 1:1 world assembly
// ================================================================

// Exact asset filenames consumed by the app (kept from the original mirror).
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
const STREET_TEXTURES = ['img/streets.129cbd22.png', 'img/streets.7f922d96.png'];
const FIELD_SCALE = 0.0092948079;
const UNIT_BBOX = { min: [-5, 0, -5], max: [5, 10, 5] };

// ---------------------------------------------------------------- extra glyphs
Object.assign(GLYPHS, {
  C: { w: 4.2, s: [[1, 6, 3.2, 6], [3.2, 6, 4.2, 5], [4.2, 5, 4.2, 4.3], [0, 1, 0, 5], [0, 5, 1, 6], [0, 1, 1, 0], [1, 0, 3.2, 0], [3.2, 0, 4.2, 1], [4.2, 1, 4.2, 1.7]] },
  F: { w: 3.8, s: [[0, 0, 0, 6], [0, 6, 3.7, 6], [0, 3.1, 3.0, 3.1]] },
  J: { w: 3.6, s: [[3.4, 6, 3.4, 1.1], [3.4, 1.1, 2.6, 0], [2.6, 0, 0.9, 0], [0.9, 0, 0, 1], [0, 1, 0, 1.9]] },
  V: { w: 4.8, s: [[0, 6, 2.4, 0], [2.4, 0, 4.8, 6]] },
  X: { w: 4.4, s: [[0, 0, 4.4, 6], [0, 6, 4.4, 0]] },
  Y: { w: 4.6, s: [[0, 6, 2.3, 2.9], [4.6, 6, 2.3, 2.9], [2.3, 2.9, 2.3, 0]] },
  Z: { w: 4.2, s: [[0, 6, 4.2, 6], [4.2, 6, 0, 0], [0, 0, 4.2, 0]] },
  '0': { w: 4.0, s: [[1, 6, 3, 6], [3, 6, 4, 5], [4, 5, 4, 1], [4, 1, 3, 0], [3, 0, 1, 0], [1, 0, 0, 1], [0, 1, 0, 5], [0, 5, 1, 6]] },
  '1': { w: 2.2, s: [[0.4, 0, 2.0, 0], [1.3, 0, 1.3, 6], [1.3, 6, 0.5, 4.9]] },
  '2': { w: 4.0, s: [[0, 5.1, 0.9, 6], [0.9, 6, 3.1, 6], [3.1, 6, 4.0, 5.1], [4.0, 5.1, 4.0, 4.1], [4.0, 4.1, 0, 0], [0, 0, 4.0, 0]] },
  '3': { w: 4.0, s: [[0.2, 6, 3.1, 6], [3.1, 6, 4.0, 5.2], [4.0, 5.2, 4.0, 4.2], [4.0, 4.2, 3.2, 3.3], [3.2, 3.3, 1.6, 3.3], [3.2, 3.3, 4.0, 2.4], [4.0, 2.4, 4.0, 0.8], [4.0, 0.8, 3.2, 0], [3.2, 0, 0.8, 0], [0.8, 0, 0, 0.8]] },
  '4': { w: 4.2, s: [[3.0, 0, 3.0, 6], [3.0, 6, 0, 2.0], [0, 2.0, 4.2, 2.0]] },
  '5': { w: 4.0, s: [[0, 6, 3.9, 6], [0, 6, 0, 3.5], [0, 3.5, 2.8, 3.5], [2.8, 3.5, 4.0, 2.5], [4.0, 2.5, 4.0, 1.0], [4.0, 1.0, 3.0, 0], [3.0, 0, 0.9, 0], [0.9, 0, 0, 0.9]] },
  '6': { w: 4.0, s: [[3.8, 5.2, 3.0, 6], [3.0, 6, 1.0, 6], [1.0, 6, 0, 5.0], [0, 5.0, 0, 1.0], [0, 1.0, 1.0, 0], [1.0, 0, 3.0, 0], [3.0, 0, 4.0, 1.0], [4.0, 1.0, 4.0, 2.4], [4.0, 2.4, 3.0, 3.4], [3.0, 3.4, 1.0, 3.4], [1.0, 3.4, 0, 2.6]] },
  '7': { w: 4.0, s: [[0, 6, 4.0, 6], [4.0, 6, 1.4, 0]] },
  '8': { w: 4.0, s: [[1, 6, 3, 6], [3, 6, 4, 5.1], [4, 5.1, 4, 4.0], [4, 4.0, 3, 3.1], [3, 3.1, 1, 3.1], [1, 3.1, 0, 4.0], [0, 4.0, 0, 5.1], [0, 5.1, 1, 6], [1, 3.1, 3, 3.1], [3, 3.1, 4, 2.1], [4, 2.1, 4, 1.0], [4, 1.0, 3, 0], [3, 0, 1, 0], [1, 0, 0, 1.0], [0, 1.0, 0, 2.1], [0, 2.1, 1, 3.1]] },
  '9': { w: 4.0, s: [[0.2, 0.8, 1.0, 0], [1.0, 0, 3.0, 0], [3.0, 0, 4.0, 1.0], [4.0, 1.0, 4.0, 5.0], [4.0, 5.0, 3.0, 6], [3.0, 6, 1.0, 6], [1.0, 6, 0, 5.0], [0, 5.0, 0, 3.6], [0, 3.6, 1.0, 2.6], [1.0, 2.6, 3.0, 2.6], [3.0, 2.6, 4.0, 3.4]] },
  '/': { w: 3.4, s: [[0, 0, 3.4, 6]] },
  "'": { w: 1.0, s: [[0.5, 6, 0.5, 4.6]] },
});

function textUnitsH(str, gap = 2.0) {
  const chars = [...String(str).toUpperCase()];
  let t = 0;
  chars.forEach((ch, i) => { const gl = GLYPHS[ch] || GLYPHS[' ']; t += gl.w + (i < chars.length - 1 ? gap : 0); });
  return t;
}
function textUnitsV(str, vgap = 2.2) {
  const chars = [...String(str).toUpperCase()];
  let t = 0;
  chars.forEach((ch, i) => { t += (ch === ' ' ? 2.5 : 6) + (i < chars.length - 1 ? vgap : 0); });
  return t;
}
// Auto-shrinks text height so it fits maxW / maxH.
function textFit(g, str, o = {}) {
  const { maxW, maxH, height, ...rest } = o;
  const vertical = !!o.vertical;
  let h = height ?? 1;
  if (!vertical) {
    const units = textUnitsH(str, o.gap ?? 2.0);
    if (maxW) h = Math.min(h, (maxW * 6) / units);
    if (maxH) h = Math.min(h, maxH);
  } else {
    const units = textUnitsV(str, o.vgap ?? 2.2);
    if (maxH) h = Math.min(h, (maxH * 6) / units);
    if (maxW) {
      let wmax = 1;
      for (const ch of String(str).toUpperCase()) { const gl = GLYPHS[ch] || GLYPHS[' ']; if (gl.w > wmax) wmax = gl.w; }
      h = Math.min(h, (maxW * 6) / wmax);
    }
  }
  text3D(g, str, { ...rest, height: h });
  return h;
}

// ---------------------------------------------------------------- bounding fit + glTF output

function fitBounds(g, bbox) {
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
  const scale = [0, 0, 0], trans = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const span = bbox.max[k] - bbox.min[k];
    const curSpan = mx[k] - mn[k];
    if (curSpan < 1e-9) { scale[k] = 1; trans[k] = bbox.min[k] - mn[k]; continue; }
    scale[k] = span / curSpan;
    trans[k] = bbox.min[k] - mn[k] * scale[k];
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
    const ca = colorAvg || [0.72, 0.72, 0.72, 1];
    for (let i = 0; i < vc; i++) {
      c[i * 4] = ca[0]; c[i * 4 + 1] = ca[1]; c[i * 4 + 2] = ca[2]; c[i * 4 + 3] = ca[3] ?? 1;
    }
    attrs.COLOR_0 = builder.floats(c, 'VEC4', 4);
  }
  return { attributes: attrs, indices: builder.indices(g.idx), mode: 4 };
}

function quatY(angle) {
  return [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)];
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- Melawai archetypes

// Mid-rise office / government slab.
function archKantor(g) {
  box(g, { w: 6.0, d: 4.4, h: 0.3 });
  box(g, { y: 0.3, w: 5.4, d: 3.8, h: 3.6 });
  for (let i = 0; i < 4; i++) box(g, { y: 0.85 + i * 0.85, w: 5.5, d: 3.9, h: 0.24 });
  box(g, { y: 3.9, w: 5.7, d: 4.1, h: 0.2 });
  box(g, { x: -0.8, y: 4.1, z: -0.4, w: 2.4, d: 2.0, h: 1.0 });
  cyl(g, { x: 1.6, y: 4.1, z: -0.6, r0: 0.5, r1: 0.5, h: 0.7, seg: 8 });
  box(g, { x: 1.8, y: 5.1, z: -0.6, w: 0.16, d: 0.16, h: 1.3 });
  box(g, { x: 0, y: 0.02, z: 2.3, w: 3.0, d: 1.4, h: 0.14 });
  box(g, { x: -1.4, y: 0, z: 2.9, w: 0.16, d: 0.16, h: 2.6 });
  box(g, { x: 1.4, y: 0, z: 2.9, w: 0.16, d: 0.16, h: 2.6 });
  box(g, { x: 0, y: 0.28, z: 1.93, w: 2.2, d: 0.12, h: 2.1 });
}

// Plain high-rise (no signage) for anonymous towers.
function archMenara(g) {
  box(g, { w: 6.4, d: 5.4, h: 2.0 });
  box(g, { y: 2.0, w: 6.8, d: 5.8, h: 0.25 });
  box(g, { x: -1.6, y: 1.4, z: 3.1, w: 3.4, d: 1.4, h: 0.18 });
  box(g, { x: -2.9, y: 0, z: 3.5, w: 0.16, d: 0.16, h: 1.4 });
  box(g, { x: -0.3, y: 0, z: 3.5, w: 0.16, d: 0.16, h: 1.4 });
  box(g, { y: 2.25, w: 4.0, d: 3.6, h: 5.2 });
  for (let i = 0; i < 5; i++) box(g, { y: 3.2 + i * 0.9, w: 4.1, d: 3.7, h: 0.16 });
  box(g, { y: 7.45, w: 4.4, d: 4.0, h: 0.25 });
  box(g, { y: 7.7, w: 2.9, d: 2.7, h: 1.1 });
  box(g, { y: 8.8, w: 3.1, d: 2.9, h: 0.2 });
  cyl(g, { y: 9.0, r0: 0.55, r1: 0.1, h: 1.8, seg: 6 });
}

// Long apartment slab with balcony bands.
function archApartemen(g) {
  box(g, { y: 0, w: 8.2, d: 3.6, h: 0.3 });
  box(g, { y: 0.3, w: 7.8, d: 3.2, h: 3.8 });
  for (let i = 0; i < 4; i++) box(g, { y: 0.95 + i * 0.85, w: 8.0, d: 3.5, h: 0.16 });
  box(g, { y: 4.1, w: 8.0, d: 3.4, h: 0.22 });
  box(g, { x: -2.6, y: 4.32, z: -0.5, w: 1.2, d: 1.2, h: 0.55 });
  box(g, { x: 2.4, y: 4.32, z: -0.4, w: 1.4, d: 1.0, h: 0.5 });
  box(g, { x: 0, y: 0.02, z: 1.9, w: 3.0, d: 1.2, h: 0.14 });
  box(g, { x: -1.4, y: 0, z: 2.4, w: 0.14, d: 0.14, h: 2.3 });
  box(g, { x: 1.4, y: 0, z: 2.4, w: 0.14, d: 0.14, h: 2.3 });
}

// Neighborhood mosque: prayer hall, dome, twin minarets.
function archMasjid(g) {
  box(g, { y: 0, w: 6.4, d: 6.2, h: 0.35 });
  box(g, { y: 0.35, w: 5.2, d: 5.0, h: 2.5 });
  box(g, { y: 2.85, w: 5.6, d: 5.4, h: 0.2 });
  dome(g, { x: 0, y: 2.9, z: 0, r: 2.1, h: 2.3, seg: 12, rings: 4 });
  box(g, { x: 0, y: 5.2, z: 0, w: 0.34, d: 0.34, h: 0.9 });
  diamond(g, { x: 0, y: 6.3, z: 0, rx: 0.28, ry: 0.4, rz: 0.28, seg: 6 });
  cyl(g, { x: 2.6, y: 0, z: 2.3, r0: 0.42, r1: 0.32, h: 6.2, seg: 8 });
  box(g, { x: 2.6, y: 4.4, z: 2.3, w: 1.0, d: 1.0, h: 0.16 });
  cyl(g, { x: 2.6, y: 6.2, z: 2.3, r0: 0.42, r1: 0.22, h: 0.7, seg: 8 });
  dome(g, { x: 2.6, y: 6.9, z: 2.3, r: 0.3, h: 0.7, seg: 8, rings: 3 });
  cyl(g, { x: -2.6, y: 0, z: -2.3, r0: 0.34, r1: 0.26, h: 4.8, seg: 8 });
  dome(g, { x: -2.6, y: 4.8, z: -2.3, r: 0.25, h: 0.55, seg: 8, rings: 3 });
  box(g, { x: 0, y: 0.35, z: 3.05, w: 2.6, d: 1.0, h: 2.2 });
  box(g, { x: 0, y: 2.55, z: 3.1, w: 3.0, d: 1.1, h: 0.18 });
  box(g, { x: -1.3, y: 0.35, z: 3.3, w: 0.24, d: 0.3, h: 2.3 });
  box(g, { x: 1.3, y: 0.35, z: 3.3, w: 0.24, d: 0.3, h: 2.3 });
}

// Church with gable roof and bell tower.
function archGereja(g) {
  box(g, { y: 0, w: 5.6, d: 6.0, h: 0.3 });
  box(g, { y: 0.3, w: 4.8, d: 5.2, h: 2.8 });
  hipRoof(g, { y: 3.1, w: 5.2, d: 5.6, h: 1.5, axis: 'z' });
  box(g, { x: 0, y: 0.3, z: 2.6, w: 2.4, d: 1.2, h: 2.2 });
  box(g, { x: -0.9, y: 0.3, z: 3.1, w: 0.2, d: 0.2, h: 2.2 });
  box(g, { x: 0.9, y: 0.3, z: 3.1, w: 0.2, d: 0.2, h: 2.2 });
  box(g, { x: 0, y: 2.5, z: 3.2, w: 2.4, d: 0.3, h: 0.2 });
  box(g, { x: 1.9, y: 0, z: 2.4, w: 1.4, d: 1.4, h: 5.2 });
  box(g, { x: 1.9, y: 5.2, z: 2.4, w: 1.7, d: 1.7, h: 0.2 });
  hipRoof(g, { x: 1.9, z: 2.4, y: 5.4, w: 1.7, d: 1.7, h: 1.1, axis: 'x' });
  box(g, { x: 1.9, y: 6.5, z: 2.4, w: 0.14, d: 0.14, h: 0.9 });
  box(g, { x: 1.9, y: 6.95, z: 2.4, w: 0.5, d: 0.14, h: 0.14 });
}

// Warehouse / utility building.
function archIndustri(g) {
  box(g, { y: 0, w: 8.2, d: 5.4, h: 0.25 });
  box(g, { y: 0.25, w: 7.6, d: 4.6, h: 2.3 });
  hipRoof(g, { y: 2.55, w: 8.0, d: 5.0, h: 1.1, axis: 'x' });
  for (const dx of [-2.6, -0.9, 0.8, 2.5]) box(g, { x: dx, y: 0.25, z: 2.36, w: 1.1, d: 0.14, h: 1.4 });
  cyl(g, { x: 3.2, y: 0, z: -2.9, r0: 0.7, r1: 0.7, h: 1.8, seg: 10 });
  cyl(g, { x: 1.5, y: 0, z: -2.9, r0: 0.55, r1: 0.55, h: 1.4, seg: 10 });
  cyl(g, { x: -3.0, y: 0, z: -2.4, r0: 0.3, r1: 0.24, h: 4.0, seg: 8 });
}

// Pasaraya Grande Blok M (154 x 141 m real footprint) — neon rooftop signage.
function archPasarayaGrande(g) {
  box(g, { y: 0, w: 16, d: 9.4, h: 2.5 });
  box(g, { y: 2.5, w: 16.6, d: 10, h: 0.28 });
  box(g, { x: -2.0, y: 2.78, z: -0.8, w: 9.6, d: 6.2, h: 1.7 });
  box(g, { x: -2.0, y: 4.48, z: -0.8, w: 10.2, d: 6.8, h: 0.26 });
  cyl(g, { x: 4.8, y: 2.78, r0: 2.7, r1: 2.3, h: 1.3, seg: 12 });
  dome(g, { x: 4.8, y: 4.08, r: 2.3, h: 0.95, seg: 12, rings: 3 });
  box(g, { x: -2, y: 2.0, z: 4.8, w: 9.0, d: 2.6, h: 0.2 });
  box(g, { x: -5.8, y: 0, z: 5.7, w: 0.2, d: 0.2, h: 1.95 });
  box(g, { x: -2, y: 0, z: 5.7, w: 0.2, d: 0.2, h: 1.95 });
  box(g, { x: 1.8, y: 0, z: 5.7, w: 0.2, d: 0.2, h: 1.95 });
  box(g, { x: 0, y: 4.75, z: 2.30, w: 15.4, d: 0.16, h: 0.16 });
  for (const px of [-7.2, 0, 7.2]) {
    box(g, { x: px, y: 2.72, z: 2.30, w: 0.18, d: 0.18, h: 2.15 });
  }
  textFit(g, 'PASARAYA GRANDE', { x: 0, y: 4.86, z: 2.72, height: 1.15, maxW: 15.2, thick: 0.15, depth: 0.2, single: true });
  // twin lettering north of the frame (faces north, reads cleanly from both sides)
  textFit(g, 'PASARAYA GRANDE', { x: 0, y: 4.86, z: 2.05, height: 1.15, maxW: 15.2, thick: 0.15, depth: 0.2, rot: Math.PI, single: true });
  box(g, { x: -0.6, y: 2.78, z: -3.4, w: 3.0, d: 2.2, h: 0.8 });
  cyl(g, { x: 3.4, y: 2.78, z: -3.4, r0: 0.8, r1: 0.8, h: 1.0, seg: 8 });
}

// Melawai Plaza (61 x 50 m) — mid-size mall with rooftop letters.
function archMelawaiPlaza(g) {
  box(g, { y: 0, w: 10, d: 8, h: 2.6 });
  box(g, { y: 2.6, w: 10.4, d: 8.4, h: 0.24 });
  box(g, { x: -1, y: 2.84, w: 6.4, d: 5.0, h: 1.3 });
  box(g, { x: -1, y: 4.14, w: 6.8, d: 5.4, h: 0.22 });
  box(g, { x: 2.8, y: 2.84, z: 1.6, w: 2.2, d: 2.2, h: 0.9 });
  box(g, { x: -1.5, y: 2.1, z: 4.3, w: 5.0, d: 1.8, h: 0.18 });
  box(g, { x: -3.7, y: 0, z: 5.0, w: 0.16, d: 0.16, h: 2.05 });
  box(g, { x: 0.7, y: 0, z: 5.0, w: 0.16, d: 0.16, h: 2.05 });
  box(g, { x: 1.9, y: 3.3, z: 4.03, w: 4.6, d: 0.2, h: 1.1 });
  box(g, { x: -0.4, y: 4.36, z: 1.96, w: 9.2, d: 0.14, h: 0.12 });
  for (const px of [-4.9, 4.1]) box(g, { x: px, y: 2.84, z: 1.96, w: 0.16, d: 0.16, h: 1.9 });
  textFit(g, 'MELAWAI PLAZA', { x: -0.4, y: 4.45, z: 2.35, height: 0.9, maxW: 8.6, thick: 0.13, depth: 0.18, single: true });
  // twin lettering north of the frame (faces north, reads cleanly from both sides)
  textFit(g, 'MELAWAI PLAZA', { x: -0.4, y: 4.45, z: 1.72, height: 0.9, maxW: 8.6, thick: 0.13, depth: 0.18, rot: Math.PI, single: true });
  cyl(g, { x: -3.4, y: 4.36, z: -1.6, r0: 0.6, r1: 0.6, h: 0.8, seg: 8 });
}

// Menara Sentraya — tower with rooftop 'SENTRAYA' crown sign.
function archMenaraSentraya(g) {
  box(g, { y: 0, w: 14, d: 9.4, h: 2.2 });
  box(g, { y: 2.2, w: 14.4, d: 9.8, h: 0.25 });
  box(g, { x: -0.3, y: 1.8, z: 5.1, w: 4.4, d: 1.8, h: 0.2 });
  box(g, { x: -2.1, y: 0, z: 5.8, w: 0.2, d: 0.2, h: 1.75 });
  box(g, { x: 1.5, y: 0, z: 5.8, w: 0.2, d: 0.2, h: 1.75 });
  box(g, { x: -0.3, y: 2.45, w: 4.8, d: 4.4, h: 6.2 });
  for (let i = 0; i < 6; i++) box(g, { x: -0.3, y: 3.4 + i * 0.95, w: 4.9, d: 4.5, h: 0.16 });
  box(g, { x: -0.3, y: 8.65, w: 5.2, d: 4.8, h: 0.3 });
  box(g, { x: -0.3, y: 8.95, w: 3.4, d: 3.2, h: 1.1 });
  box(g, { x: -0.3, y: 10.05, w: 3.6, d: 3.4, h: 0.22 });
  cyl(g, { x: -0.3, y: 10.27, r0: 0.6, r1: 0.1, h: 2.2, seg: 6 });
  // crown sign on podium roof (facing +Z)
  box(g, { x: 0, y: 3.05, z: 2.44, w: 13.6, d: 0.16, h: 0.16 });
  for (const px of [-6.4, 0, 6.4]) box(g, { x: px, y: 2.45, z: 2.44, w: 0.18, d: 0.18, h: 2.5 });
  textFit(g, 'SENTRAYA', { x: 0, y: 3.2, z: 2.86, height: 1.6, maxW: 13.2, thick: 0.18, depth: 0.2, single: true });
  // twin lettering between the tower base and the front letters (faces north)
  textFit(g, 'SENTRAYA', { x: 0, y: 3.2, z: 2.62, height: 1.6, maxW: 13.2, thick: 0.18, depth: 0.1, rot: Math.PI, single: true });
  // podium entrance lettering 'MENARA'
  box(g, { x: -1.6, y: 1.3, z: 4.74, w: 4.8, d: 0.16, h: 0.7 });
  textFit(g, 'MENARA', { x: -1.6, y: 1.37, z: 4.85, height: 0.56, maxW: 4.4, thick: 0.09, depth: 0.14 });
}
// ---------------------------------------------------------------- real Melawai plan data
const MELAWAI = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'melawai-plan.json'), 'utf8'));
const MS = 1 / 160; // world units per metre (10 world units = 1600 m)
const wx = (xm) => xm * MS;
const wz = (ym) => -ym * MS;

function pointInPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

function distPointSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-9) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function pointInBuildingRect(xm, ym, pad, b) {
  const dx = xm - b.cx, dy = ym - b.cy;
  const c = Math.cos(b.rot), s = Math.sin(b.rot);
  const u = dx * c + dy * s, v = -dx * s + dy * c;
  return Math.abs(u) < b.w / 2 + pad && Math.abs(v) < b.d / 2 + pad;
}

// Buildings that swallow a landmark in the raw OSM data (a mosque or school
// inside a larger hall) are lowered to a courtyard deck so the landmark stands
// free and readable from its field viewpoint. Kept at module scope so the pose
// solver can let the camera float above these low decks.
const LOW_DECK = { '659855781': 0.016, '516575500': 0.016, '516579321': 0.018 };
function classifyBuilding(b) {
  const id = b.id, bt = b.building;
  if (LOW_DECK[id]) return { meshKey: 'plaza', fn: archPlazaBlokM, h: LOW_DECK[id], name: 'house_courtyard' };
  const mega = {
    '516775426': { meshKey: 'blokm_square', fn: archBlokMSquare, aspect: true, name: 'house_blokm_square' },
    '516775418': { meshKey: 'pasaraya_grande', fn: archPasarayaGrande, aspect: true, name: 'house_pasaraya_grande' },
    '539176312': { meshKey: 'terminal_blok_m', fn: archTerminalBlokM, aspect: false, h: 0.16, name: 'house_terminal_blok_m' },
    '516775412': { meshKey: 'melawai_plaza', fn: archMelawaiPlaza, aspect: true, name: 'house_melawai_plaza' },
    '659806413': { meshKey: 'menara_sentraya', fn: archMenaraSentraya, aspect: true, name: 'house_menara_sentraya' },
    '157354393': { meshKey: 'hotel_melawai', fn: archHotelMelawai, aspect: true, name: 'house_hotel_melawai' },
    '157354382': { meshKey: 'apartemen', fn: archApartemen, h: 0.13, name: 'house_aditya_mansion' },
    mrt_blok_m_station: { meshKey: 'mrt_station', fn: archMrtStationBlokM, aspect: true, name: 'house_mrt_blok_m' },
  };
  if (mega[id]) return mega[id];
  if (bt === 'mosque') return { meshKey: 'masjid', fn: archMasjid, h: 0.072, name: 'house_masjid' };
  if (bt === 'church') return { meshKey: 'gereja', fn: archGereja, h: 0.064, name: 'house_gereja' };
  if (bt === 'school' || bt === 'college' || bt === 'kindergarten') return { meshKey: 'sekolah', fn: archSekolah, h: 0.072, name: 'house_sekolah' };
  if (bt === 'industrial' || bt === 'power_substation') return { meshKey: 'industri', fn: archIndustri, h: 0.055, name: 'house_industri' };
  if (bt === 'retail' || bt === 'mall') return { meshKey: 'melawai_plaza', fn: archMelawaiPlaza, h: 0.12, name: 'house_mall' };
  if (bt === 'hospital' || bt === 'clinic') return { meshKey: 'kantor', fn: archKantor, h: 0.1, name: 'house_klinik' };
  const lv = b.levels || 0;
  if (lv >= 6 || b.area > 2600) {
    const h = Math.max(0.16, Math.min(0.6, (lv || 8) * 3.3 * MS));
    return { meshKey: 'menara', fn: archMenara, h, name: 'house_menara' };
  }
  if (['commercial', 'office', 'bank', 'government_office', 'village_office', 'community_group_office', 'community_centre', 'police', 'public', 'transportation', 'apartments'].includes(bt) || lv >= 3) {
    const h = Math.max(0.09, Math.min(0.22, (lv || 5) * 3.3 * MS));
    return { meshKey: 'kantor', fn: archKantor, h, name: 'house_kantor' };
  }
  const hsh = hashStr(id);
  const core = b.cx > -640 && b.cx < -30 && b.cy > -150 && b.cy < 430;
  if ((core || b._corridor) && b.area < 1100) {
    if (hsh % 3 === 0) return { meshKey: 'ruko_blokm', fn: archRukoBlokM, h: 0.058 + (hsh % 5) * 0.004, name: 'house_ruko' };
    return { meshKey: 'ruko_melawai', fn: archRukoMelawaiRow, h: 0.06 + (hsh % 4) * 0.004, name: 'house_ruko_row' };
  }
  if (b.area <= 900) {
    if (hsh % 2 === 0) return { meshKey: 'rumah_kebayoran', fn: archRumahKebayoran, h: 0.042 + (hsh % 4) * 0.003, name: 'house_rumah' };
    return { meshKey: 'rumah_modern', fn: archRumahModern, h: 0.036 + (hsh % 4) * 0.003, name: 'house_rumah_modern' };
  }
  return { meshKey: 'plaza', fn: archPlazaBlokM, h: 0.075, name: 'house_plaza' };
}

function drawPlanRect(b, out) {
  // helper: local rect corners of building b in plan metres
  const c = Math.cos(b.rot || 0), s = Math.sin(b.rot || 0);
  const hw = b.w / 2, hd = b.d / 2;
  const L = (u, v) => [b.cx + u * c - v * s, b.cy + u * s + v * c];
  out.push([L(-hw, -hd), L(hw, -hd), L(hw, hd), L(-hw, hd)]);
}

function buildTrees(buildings) {
  const rng = mulberry32(0xC0FFEE);
  const trees = [];
  const used = new Set();
  function tryAdd(xm, ym, bias) {
    if (!pointInPoly(xm, ym, MELAWAI.ring)) return;
    for (const b of buildings) {
      if (pointInBuildingRect(xm, ym, 2, b)) return;
    }
    const key = Math.round(xm / 4) + '_' + Math.round(ym / 4);
    if (used.has(key)) return;
    used.add(key);
    const r = rng();
    let arch;
    if (bias === 'park') arch = r < 0.35 ? 'beringin' : r < 0.6 ? 'kelapa' : r < 0.8 ? 'flamboyan' : 'mangga';
    else arch = r < 0.12 ? 'beringin' : r < 0.34 ? 'kelapa' : r < 0.68 ? 'flamboyan' : 'mangga';
    const canopy = 0.028 + rng() * 0.022 + (arch === 'beringin' ? 0.014 : 0);
    const height = 0.045 + rng() * 0.03 + (arch === 'kelapa' ? 0.022 : arch === 'beringin' ? 0.012 : 0);
    trees.push({
      x: wx(xm), z: wz(ym), rot: rng() * Math.PI * 2,
      sx: canopy / 10, sy: height / 10, sz: canopy / 10, arch,
    });
  }
  // parks and green spaces
  for (const gp of MELAWAI.green) {
    if (gp.area < 280) continue;
    const step = gp.area > 3000 ? 15 : 18;
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    for (const p of gp.pts) { minx = Math.min(minx, p[0]); maxx = Math.max(maxx, p[0]); miny = Math.min(miny, p[1]); maxy = Math.max(maxy, p[1]); }
    for (let xm = Math.floor(minx / step) * step; xm <= maxx; xm += step) {
      for (let ym = Math.floor(miny / step) * step; ym <= maxy; ym += step) {
        const jx = xm + (rng() - 0.5) * step * 0.7, jy = ym + (rng() - 0.5) * step * 0.7;
        if (gp.pts.length >= 3 && pointInPoly(jx, jy, gp.pts)) tryAdd(jx, jy, 'park');
      }
    }
  }
  // street trees
  const widths = { primary: 0.125, primary_link: 0.075, secondary: 0.1, secondary_link: 0.068, tertiary: 0.082, residential: 0.048 };
  for (const r of MELAWAI.roads) {
    const ww = widths[r.class];
    if (!ww) continue;
    if (/gang/i.test(r.name || '')) continue;
    const off = ww / 2 / MS + 9;
    const stepM = r.class === 'residential' ? 22 : 18;
    const pts = r.pts;
    let acc = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i][0], ay = pts[i][1], bx = pts[i + 1][0], by = pts[i + 1][1];
      const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
      if (len < 1) continue;
      const nx = -dy / len, ny = dx / len;
      const start = (stepM - (acc % stepM)) % stepM;
      for (let t = start; t < len; t += stepM) {
        const px = ax + (dx / len) * t, py = ay + (dy / len) * t;
        for (const side of [-1, 1]) {
          if (rng() < 0.18) continue;
          tryAdd(px + nx * off * side, py + ny * off * side, 'street');
        }
      }
      acc += len;
    }
  }
  // scattered greenery inside residential blocks
  for (let i = 0; i < 4500; i++) {
    const xm = -640 + rng() * 1280, ym = -800 + rng() * 1600;
    if (rng() < 0.35) continue;
    tryAdd(xm, ym, 'scatter');
  }
  return trees;
}

function sampleRoad(r, stepM, fn) {
  const pts = r.pts;
  let total = 0, next = stepM * 0.55;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][0], ay = pts[i][1], bx = pts[i + 1][0], by = pts[i + 1][1];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    if (len < 0.5) continue;
    const ux = dx / len, uy = dy / len;
    while (next <= total + len) {
      const t = next - total;
      fn(ax + ux * t, ay + uy * t, ux, uy, total + t);
      next += stepM;
    }
    total += len;
  }
}

function buildFurniture() {
  const out = [];
  let idx = 0;
  const lampDef = { meshKey: 'lampu', fn: archLampuBanner };
  const halteDef = { meshKey: 'halte', fn: archHalteTransJakarta };
  const totemDef = { meshKey: 'mrt_totem', fn: archMrtTotem };
  const podDef = { meshKey: 'mrt_pod', fn: archMrtPod };
  const lampRoad = /Sisingamangaraja|Melawai Raya|Panglima Polim|Kyai Maja|Wolter Monginsidi|Aditiawarman|Trunojoyo|Iskandarsyah|Sultan Hasanudin/i;
  const widthOf = (cls) => ({ primary: 0.125, primary_link: 0.075, secondary: 0.1, secondary_link: 0.068, tertiary: 0.082 }[cls] || 0.07);
  let lampCount = 0, halteCount = 0, totemCount = 0;
  for (const r of MELAWAI.roads) {
    if (!r.name) continue;
    if (['primary', 'secondary', 'tertiary'].includes(r.class) && lampRoad.test(r.name)) {
      const off = widthOf(r.class) / 2 / MS + 10;
      sampleRoad(r, 78, (xm, ym, ux, uy, s) => {
        const nx = -uy, ny = ux;
        const side = (Math.floor(s / 78) % 2 === 0) ? 1 : -1;
        out.push({ meshKey: 'lampu', def: lampDef, xm: xm + nx * off * side, ym: ym + ny * off * side, rot: Math.atan2(uy, ux), w: 0.05, h: 0.155, d: 0.05 });
        lampCount++;
      });
    }
    if (/Terminal Blok M|Transjakarta|Sisingamangaraja/i.test(r.name) && ['busway', 'primary', 'secondary'].includes(r.class)) {
      const off = 0.125 / 2 / MS + 12;
      sampleRoad(r, 190, (xm, ym, ux, uy, s) => {
        const nx = -uy, ny = ux;
        const side = (Math.floor(s / 190) % 2 === 0) ? -1 : 1;
        out.push({ meshKey: 'halte', def: halteDef, xm: xm + nx * off * side, ym: ym + ny * off * side, rot: Math.atan2(uy, ux), w: 0.15, h: 0.09, d: 0.055 });
        halteCount++;
      });
    }
    if (/Melawai Raya/i.test(r.name)) {
      const off = 0.1 / 2 / MS + 9;
      sampleRoad(r, 175, (xm, ym, ux, uy, s) => {
        const nx = -uy, ny = ux;
        const side = (Math.floor(s / 175) % 2 === 0) ? 1 : -1;
        out.push({ meshKey: 'mrt_totem', def: totemDef, xm: xm + nx * off * side, ym: ym + ny * off * side, rot: Math.atan2(uy, ux), w: 0.04, h: 0.13, d: 0.04 });
        totemCount++;
      });
    }
  }
  // MRT station entrances + totems around Stasiun MRT Blok M
  for (const [px, py] of [[-514, 62], [-442, 118], [-588, 118]]) {
    out.push({ meshKey: 'mrt_pod', def: podDef, xm: px, ym: py, rot: 0.15, w: 0.075, h: 0.07, d: 0.065 });
  }
  for (const [px, py] of [[-500, 92], [-530, 138], [-514, 266]]) {
    out.push({ meshKey: 'mrt_totem', def: totemDef, xm: px, ym: py, rot: 0.15, w: 0.045, h: 0.14, d: 0.045 });
    totemCount++;
  }
  console.log(`furniture: ${lampCount} lamps, ${halteCount} halte, ${totemCount} MRT totems, 3 MRT pods`);
  return out;
}

function getWorld() {
  if (globalThis.__melawaiWorld) return globalThis.__melawaiWorld;
  const raw = MELAWAI.buildings;
  const buildings = raw.map((b) => {
    let w = b.w, d = b.d;
    // face Pasaraya Grande's long entrance facade toward its field viewpoint (north)
    const rot = (b.rot || 0) + (b.id === '516775418' ? Math.PI / 2 : 0);
    if (b.id !== '539176312' && w * d > b.area * 1.7) {
      const f = Math.sqrt((b.area * 1.7) / (w * d));
      w *= f; d *= f;
    }
    w = Math.max(w, 4); d = Math.max(d, 4);
    return { id: b.id, cx: b.cx, cy: b.cy, area: b.area, w, d, rot, building: b.building, levels: b.levels || 0 };
  });
  // synthetic Stasiun MRT Blok M concourse
  buildings.push({ id: 'mrt_blok_m_station', cx: -514, cy: 110, area: 7000, w: 140, d: 50, rot: 0.15, building: 'transportation', levels: 0, _corridor: false });
  // mark buildings within 42 m of primary/secondary roads (commercial corridors -> ruko)
  const segs = [];
  for (const r of MELAWAI.roads) {
    if (!['primary', 'secondary', 'tertiary', 'primary_link', 'secondary_link'].includes(r.class)) continue;
    for (let i = 0; i < r.pts.length - 1; i++) {
      segs.push([r.pts[i][0], r.pts[i][1], r.pts[i + 1][0], r.pts[i + 1][1]]);
    }
  }
  for (const b of buildings) {
    let near = false;
    for (const s of segs) {
      if (Math.min(Math.abs(b.cx - s[0]), Math.abs(b.cx - s[2])) > 50 && Math.abs(b.cx - s[0]) > 80) continue;
      if (distPointSeg(b.cx, b.cy, s[0], s[1], s[2], s[3]) < 42) { near = true; break; }
    }
    b._corridor = near;
  }
  for (const b of buildings) b.arch = classifyBuilding(b);
  const trees = buildTrees(buildings);
  const furniture = buildFurniture();
  const counts = {};
  for (const b of buildings) counts[b.arch.meshKey] = (counts[b.arch.meshKey] || 0) + 1;
  const world = { buildings, trees, furniture };
  clearFieldViewTrees(world);
  console.log(`world: ${buildings.length} buildings, ${world.trees.length} tree candidates, ${furniture.length} furniture nodes`);
  console.log('building archetypes: ' + JSON.stringify(counts));
  globalThis.__melawaiWorld = world;
  return world;
}
// ---------------------------------------------------------------- village builder

const BLD_ATTRS = { POSITION: 1, NORMAL: 1, TEXCOORD_0: 1, COLOR_0: 1 };
const TREE_ATTRS = { POSITION: 1, NORMAL: 1, TEXCOORD_0: 1 };
const BLD_COLOR = [0.72, 0.72, 0.72, 1];
const TREE_DEFS = {
  beringin: { fn: archBeringin, meshName: 'tree_beringin' },
  kelapa: { fn: archKelapa, meshName: 'tree_kelapa' },
  flamboyan: { fn: archFlamboyan, meshName: 'tree_flamboyan' },
  mangga: { fn: archMangga, meshName: 'tree_mangga' },
};

function processVillage(file, variant) {
  const world = getWorld();
  const builder = makeBuilder();
  const meshes = [];
  const nodes = [];
  const cache = new Map();

  function getMesh(key, fn, attrs, colorAvg) {
    if (cache.has(key)) return cache.get(key);
    const g = newGeo();
    fn(g);
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < g.pos.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = g.pos[i + k];
        if (v < mn[k]) mn[k] = v;
        if (v > mx[k]) mx[k] = v;
      }
    }
    const span = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
    fitBounds(g, UNIT_BBOX);
    const prim = geoToPrimitive(builder, g, attrs, colorAvg);
    meshes.push({ name: key, primitives: [prim] });
    const rec = { idx: meshes.length - 1, span };
    cache.set(key, rec);
    return rec;
  }

  // real OSM buildings + synthetic MRT station
  for (const b of world.buildings) {
    const a = b.arch;
    const m = getMesh(a.meshKey, a.fn, BLD_ATTRS, BLD_COLOR);
    const wWorld = b.w * MS, dWorld = b.d * MS;
    const hWorld = a.aspect ? wWorld * (m.span[1] / m.span[0]) : a.h;
    nodes.push({
      name: a.name || ('house_' + b.id),
      mesh: m.idx,
      translation: [wx(b.cx), 0, wz(b.cy)],
      rotation: quatY(b.rot),
      scale: [wWorld / 10, hWorld / 10, dWorld / 10],
    });
  }
  // tropical trees
  let treeNodes = 0;
  world.trees.forEach((t, i) => {
    if (variant === 'avize' && i % 3 === 2) return;
    const def = TREE_DEFS[t.arch];
    const m = getMesh(def.meshName, def.fn, TREE_ATTRS, null);
    nodes.push({
      name: 'tree_' + i,
      mesh: m.idx,
      translation: [t.x, 0, t.z],
      rotation: quatY(t.rot),
      scale: [t.sx, t.sy, t.sz],
    });
    treeNodes++;
  });
  // street furniture (named house_* so the app's building instancer keeps them)
  world.furniture.forEach((f, i) => {
    const m = getMesh(f.meshKey, f.def.fn, BLD_ATTRS, BLD_COLOR);
    nodes.push({
      name: 'house_' + f.meshKey + '_' + i,
      mesh: m.idx,
      translation: [wx(f.xm), 0, wz(f.ym)],
      rotation: quatY(f.rot),
      scale: [f.w / 10, f.h / 10, f.d / 10],
    });
  });

  const built = builder.finish();
  writeGlb(path.join(OUT, file), {
    asset: { version: '2.0', generator: 'theme-melawai' },
    scene: 0,
    scenes: [{ name: 'Scene', nodes: nodes.map((_, i) => i) }],
    nodes, meshes,
    accessors: built.accessors,
    bufferViews: built.bufferViews,
    buffers: [],
  }, built.bin);
  return `village ${variant} (${file}): ${nodes.length} nodes (${world.buildings.length} buildings, ${treeNodes} trees, ${world.furniture.length} furniture), ${meshes.length} meshes`;
}

// ---------------------------------------------------------------- fields (hotspots)

const FIELD_ROT = {
  avize: [0.2, 0.2, 0.4, 0.4, 0.4, 1, 1, 1, 1.2, 1.2, 1.4, 1.4, 1.8].map((v) => v * Math.PI),
  merfy: [-0.2, -0.2, 0.4, 0.4, 0.4, 0.5, 1, -0.5, -0.5, -0.6, -0.5, -0.4, -0.5, -0.4].map((v) => v * Math.PI),
};
const FIELD_TARGETS = {
  avize: [
    { id: '516775426' }, // Blok M Square
    { id: '516775418' }, // Pasaraya Grande
    { id: '539176312' }, // Terminal Blok M / Blok M Hub
    { id: 'mrt_blok_m_station' }, // Stasiun MRT Blok M
    { park: [-469, 303], radius: 0.15 }, // Taman Martha Tiahahu
    { park: [-375, 618], radius: 0.18 }, // Taman Kota Peruri
    { id: '498430691' }, // Masjid Falatehan
    { id: '516775412' }, // Melawai Plaza
    { id: '157354393' }, // Hotel Melawai
    { id: '659806413' }, // Menara Sentraya
    { id: '157354423' }, // SMP Negeri 13
    { id: '157354396' }, // Kantor Lurah Melawai
    { park: [-480, -674], radius: 0.15 }, // Taman Panglima Polim 13
  ],
  merfy: [
    { id: '516775426' }, // Blok M Square
    { id: '516775418' }, // Pasaraya Grande
    { id: '539176312' }, // Terminal Blok M
    { id: 'mrt_blok_m_station' }, // Stasiun MRT Blok M
    { park: [-469, 303], radius: 0.15 }, // Taman Martha Tiahahu
    { park: [-375, 618], radius: 0.18 }, // Taman Kota Peruri
    { id: '516775412' }, // Melawai Plaza
    { id: '659806413' }, // Menara Sentraya
    { id: '157354393' }, // Hotel Melawai
    { id: '498430691' }, // Masjid Falatehan
    { id: '157354405' }, // Masjid Syarif Hidayatullah
    { park: [-240, -1], radius: 0.15 }, // Taman Sepeda
    { park: [-480, -674], radius: 0.15 }, // Taman Panglima Polim 13
    { id: '157354396' }, // Kantor Lurah Melawai
  ],
};
const FIELD_STANDOFF = {
  '516775426': 0.42, '516775418': 0.38, '539176312': 0.42, mrt_blok_m_station: 0.3,
  '516775412': 0.24, '659806413': 0.34, '157354393': 0.14,
};
// Camera elevation / pitch per field (must mirror the app field config).
const FIELD_ELEV = {
  avize: [0.08, 0.08, 0.05, 0.08, 0.08, 0.08, 0.08, 0.08, 0.08, 0.08, 0.12, 0.12, 0.14],
  merfy: [0.06, 0.05, 0.04, 0.04, 0.04, 0.05, 0.07, 0.07, 0.08, 0.08, 0.08, 0.08, 0.06, 0.06],
};
const FIELD_ROTX = {
  avize: [-0.18, -0.18, -0.08, -0.18, -0.18, -0.18, -0.18, -0.18, -0.18, -0.18, -0.35, -0.35, -0.4],
  merfy: [-0.08, -0.08, -0.08, -0.06, -0.08, -0.1, -0.16, -0.16, -0.18, -0.18, -0.18, -0.18, -0.14, -0.14],
};
// canonical height / width ratio of the aspect-preserved mega archetypes
const FIELD_ASPECT = {
  blokm_square: 0.546, pasaraya_grande: 0.355, terminal_blok_m: 0.0702,
  melawai_plaza: 0.515, menara_sentraya: 0.89, hotel_melawai: 0.85, mrt_station: 0.34,
};
const FIELD_POSES = { avize: [], merfy: [] };
const round5 = (v) => Math.round(v * 1e5) / 1e5;
const round4 = (v) => Math.round(v * 1e4) / 1e4;

function buildingHeightWorld(b) {
  const wW = b.w * MS;
  const k = b.arch && FIELD_ASPECT[b.arch.meshKey];
  if (k != null) return wW * k;
  return (b.arch && b.arch.h) || 0.08;
}
function pointInBldWorld(x, z, b, pad = 0) {
  const dx = x - b.cx * MS, dz = z + b.cy * MS;
  const c = Math.cos(b.rot || 0), sn = Math.sin(b.rot || 0);
  const u = dx * c - dz * sn;
  const v = dx * sn + dz * c;
  return Math.abs(u) < (b.w * MS) / 2 + pad && Math.abs(v) < (b.d * MS) / 2 + pad;
}

// Pick a field viewpoint (yaw + distance) that keeps the camera out of other
// buildings and gives a clear line of sight to the landmark / park.
function chooseFieldPose(variant, i, t, world, rects) {
  const rot0 = FIELD_ROT[variant][i];
  const rotX = FIELD_ROTX[variant][i];
  const elev = FIELD_ELEV[variant][i];
  let Cx, Cz, bld = null;
  if (t.id) {
    bld = world.buildings.find((bb) => bb.id === t.id);
    Cx = bld.cx * MS;
    Cz = -bld.cy * MS;
  } else {
    const p = t.park || t.point;
    Cx = wx(p[0]);
    Cz = wz(p[1]);
  }
  const selfId = t.id || null;
  const hTop = bld ? buildingHeightWorld(bld) : 0;
  const tanV = Math.tan((65 * Math.PI) / 360);
  const tanH = tanV * 1.2;
  const pitchDown = Math.max(0, -rotX);
  const avail = Math.max(0.08, 0.567 * 0.88 - pitchDown);

  function halfFor(rotY) {
    if (!bld) return { along: 0, across: 0 };
    const dx = Math.sin(rotY), dz = Math.cos(rotY);
    const wW = bld.w * MS, dW = bld.d * MS;
    const c = Math.cos(bld.rot || 0), sn = Math.sin(bld.rot || 0);
    const lxX = c, lxZ = -sn, lzX = sn, lzZ = c;
    const px = -dz, pz = dx;
    const along = Math.abs((wW / 2) * (lxX * dx + lxZ * dz)) + Math.abs((dW / 2) * (lzX * dx + lzZ * dz));
    const across = Math.abs((wW / 2) * (lxX * px + lxZ * pz)) + Math.abs((dW / 2) * (lzX * px + lzZ * pz));
    return { along, across };
  }

  const others = rects.filter((r) => r.id !== selfId);
  function blocked(x, z, pad) {
    for (const r of others) {
      if (pointInBldWorld(x, z, r, pad)) return true;
    }
    return false;
  }

  const cands = [{ rotY: rot0 }];
  for (let k = 1; k <= 12; k++) {
    cands.push({ rotY: rot0 + k * 0.26 });
    cands.push({ rotY: rot0 - k * 0.26 });
  }
  // Landmarks with a front-facing sign only accept viewpoints on their front
  // hemisphere (camera direction within ~70 deg of the sign normal).
  const frontAng = bld && FIELD_STANDOFF[t.id] != null ? (bld.rot || 0) : null;
  const solvePose = (useFront) => {
    let best = null;
    let bestClear = null;
    for (const cand of cands) {
      const rotY = cand.rotY;
      if (useFront && frontAng != null && Math.cos(rotY - frontAng) < 0.72) continue;
    const dx = Math.sin(rotY), dz = Math.cos(rotY);
    const hf = halfFor(rotY);
    const fitV = hTop > elev ? ((hTop - elev) * 1.08) / Math.tan(avail) : 0.2;
    const fitH = (Math.max(hf.across, 0.06) * 1.2) / tanH;
    // Keep the lens at least ~0.48 world units (≈77 m) from the landmark: the
    // floating blazon shield stays small in the frame and the whole facade fits.
    const minDist = hf.along + Math.max(0.14, fitV, fitH, 0.48);
    let sol = null;
    for (let s = 0; s < 60; s++) {
      const dist = minDist + s * 0.05;
      if (dist > 4.6) break;
      const camX = Cx + dx * dist, camZ = Cz + dz * dist;
      const camY = elev + 0.012;
      if (blocked(camX, camZ, 0.045)) continue;
      // keep a little free space right in front of the lens as well: a wall
      // 6-12 m from the camera would otherwise fill the whole frame
      if (blocked(camX - dx * 0.07, camZ - dz * 0.07, 0.015)) continue;
      const stop = Math.max(0.05, hf.along + 0.03);
      // Height-aware sightline: one ray from the camera towards the upper part
      // of the landmark (level ray for parks) must clear every other roof.
      const ty = bld ? Math.max(camY + 0.035, hTop * 0.62) : camY;
      let losOk = true;
      for (let q = 1; q <= 24; q++) {
        const frac = q / 24;
        const dd = dist - (dist - stop) * frac;
        if (frac > 0.02 && dd <= stop * 0.8) break;
        const sx = Cx + dx * dd, sz = Cz + dz * dd;
        const sy = camY + (ty - camY) * frac;
        if (others.some((r) => (r.h ?? 0.2) > sy + 0.002 && pointInBldWorld(sx, sz, r, 0))) { losOk = false; break; }
      }
      const candBest = { rotY, dist, markerOff: bld ? hf.along + 0.03 : 0 };
      if (!losOk) { if (!bestClear || candBest.dist < bestClear.dist) bestClear = candBest; continue; }
      sol = candBest;
      break;
    }
    if (sol && (!best || sol.dist < best.dist)) best = sol;
    }
    return { best, bestClear };
  };
  let res = solvePose(frontAng != null);
  if (!res.best && frontAng != null) res = solvePose(false);
  let best = res.best;
  const bestClear = res.bestClear;
  if (!best) best = bestClear;
  if (!best) {
    const hf = halfFor(rot0);
    const fitV0 = hTop > elev ? ((hTop - elev) * 1.08) / Math.tan(avail) : 0.2;
    const fitH0 = (Math.max(hf.across, 0.06) * 1.2) / tanH;
    best = { rotY: rot0, dist: hf.along + Math.max(1.0, fitV0, fitH0), markerOff: bld ? hf.along + 0.03 : 0 };
  }
  const dx = Math.sin(best.rotY), dz = Math.cos(best.rotY);
  const px = Cx + dx * best.markerOff;
  const pz = Cz + dz * best.markerOff;
  const camDist = Math.max(0.18, best.dist - best.markerOff);
  return { px, pz, rotY: best.rotY, camDist, rotX, elev, dist: best.dist, markerOff: best.markerOff };
}

// Drop trees that stand between a field hotspot's camera and its landmark so the
// focus views stay readable (corridor widens near the camera).
function clearFieldViewTrees(world) {
  const rects = world.buildings.map((b) => ({ id: b.id, cx: b.cx, cy: b.cy, w: b.w, d: b.d, rot: b.rot || 0, h: buildingHeightWorld(b), deck: LOW_DECK[String(b.id)] != null }));
  const corridors = [];
  for (const variant of ['avize', 'merfy']) {
    FIELD_TARGETS[variant].forEach((t, i) => {
      const pose = chooseFieldPose(variant, i, t, world, rects);
      const camX = pose.px + Math.sin(pose.rotY) * pose.camDist;
      const camZ = pose.pz + Math.cos(pose.rotY) * pose.camDist;
      corridors.push({ ax: camX, az: camZ, bx: pose.px, bz: pose.pz });
    });
  }
  const before = world.trees.length;
  world.trees = world.trees.filter((t) => {
    const rad = t.sx * 5; // world canopy radius
    for (const c of corridors) {
      const vx = c.bx - c.ax, vz = c.bz - c.az;
      const L2 = vx * vx + vz * vz;
      if (L2 < 1e-6) continue;
      let u = ((t.x - c.ax) * vx + (t.z - c.az) * vz) / L2;
      if (u < -0.02 || u > 0.9) continue;
      const uc = Math.max(0, Math.min(0.9, u));
      const qx = c.ax + vx * uc, qz = c.az + vz * uc;
      const d = Math.hypot(t.x - qx, t.z - qz);
      if (d < 0.024 + rad + (1 - uc) * 0.03) return false;
    }
    return true;
  });
  console.log(`field views: cleared ${before - world.trees.length} trees from ${corridors.length} camera corridors`);
}

function processFields(variant) {
  const file = variant === 'merfy' ? FIELD_FILES[0] : FIELD_FILES[1];
  const world = getWorld();
  const targets = FIELD_TARGETS[variant];
  const rects = world.buildings.map((b) => ({ id: b.id, cx: b.cx, cy: b.cy, w: b.w, d: b.d, rot: b.rot || 0, h: buildingHeightWorld(b), deck: LOW_DECK[String(b.id)] != null }));
  const builder = makeBuilder();
  const nodes = [], meshes = [];
  const rawH = 0.016 / FIELD_SCALE;
  FIELD_POSES[variant] = [];
  targets.forEach((t, i) => {
    const name = 'field' + String(i + 1).padStart(2, '0');
    const pose = chooseFieldPose(variant, i, t, world, rects);
    const isBld = !!t.id;
    const radius = isBld ? (FIELD_STANDOFF[t.id] ? 0.145 : 0.115) : (t.radius ?? 0.07);
    const g = newGeo();
    const rawR = radius / FIELD_SCALE;
    plate(g, { rx: rawR, rz: rawR * 0.86, n: 6, yTop: rawH / 2, yBot: -rawH / 2, rot: 0 });
    const prim = { attributes: { POSITION: builder.floats(g.pos, 'VEC3', 3, true) }, indices: builder.indices(g.idx), mode: 4 };
    meshes.push({ name, primitives: [prim] });
    nodes.push({ name, mesh: i, translation: [round5(pose.px), 0.012, round5(pose.pz)], scale: [FIELD_SCALE, FIELD_SCALE, FIELD_SCALE] });
    FIELD_POSES[variant].push({
      name, modelName: name, rotY: round5(pose.rotY), camDist: round4(pose.camDist),
      rotX: pose.rotX, elev: pose.elev, dist: round4(pose.dist), markerOff: round4(pose.markerOff),
      px: round5(pose.px), pz: round5(pose.pz),
    });
  });
  const built = builder.finish();
  writeGlb(path.join(OUT, file), {
    asset: { version: '2.0', generator: 'theme-melawai' },
    scene: 0,
    scenes: [{ name: 'Scene', nodes: nodes.map((_, i) => i) }],
    nodes, meshes,
    accessors: built.accessors,
    bufferViews: built.bufferViews,
    buffers: [],
  }, built.bin);
  return `fields ${variant} (${file}): ${nodes.length} hotspot markers`;
}

// ---------------------------------------------------------------- plants (party particles)

// Original Chartogne-Taillet flora palette: olive greens, warm browns, cream, dusty rose.
const PLANT_PALETTE = [
  [0.96, 0.87, 0.74], [0.66, 0.64, 0.26], [0.57, 0.56, 0.07], [0.67, 0.45, 0.25],
  [0.75, 0.41, 0.42], [0.42, 0.36, 0.10], [0.81, 0.78, 0.46],
];

function bboxOf(pts) {
  let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
  for (const p of pts) { minx = Math.min(minx, p[0]); maxx = Math.max(maxx, p[0]); miny = Math.min(miny, p[1]); maxy = Math.max(maxy, p[1]); }
  return { minx, maxx, miny, maxy };
}

function processPlants(file) {
  const rng = mulberry32(0x51A7E5);
  const builder = makeBuilder();
  const meshes = [], nodes = [];
  const ringBox = bboxOf(MELAWAI.ring);

  function parkSampler(parks, yMax, yPow) {
    const infos = parks.map((gp) => ({ gp, box: bboxOf(gp.pts) }));
    return () => {
      const info = infos[Math.floor(rng() * infos.length)];
      if (!info) return null;
      const { gp, box } = info;
      const xm = box.minx + rng() * (box.maxx - box.minx);
      const ym = box.miny + rng() * (box.maxy - box.miny);
      if (gp.pts.length < 3 || !pointInPoly(xm, ym, gp.pts)) return null;
      const y = 0.008 + Math.pow(rng(), yPow) * yMax;
      return [wx(xm), y, wz(ym)];
    };
  }

  function corridorSampler(nameRe, spreadM, yMax) {
    const roads = MELAWAI.roads.filter((r) => r.name && nameRe.test(r.name) && r.pts.length >= 2);
    const pre = roads.map((r) => {
      const cum = [0];
      for (let i = 1; i < r.pts.length; i++) cum.push(cum[i - 1] + Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]));
      return { r, cum, total: cum[cum.length - 1] };
    }).filter((o) => o.total > 1);
    return () => {
      const o = pre[Math.floor(rng() * pre.length)];
      if (!o) return null;
      const target = rng() * o.total;
      let seg = 0;
      while (seg < o.cum.length - 2 && o.cum[seg + 1] < target) seg++;
      const a = o.r.pts[seg], b = o.r.pts[seg + 1];
      const t = (target - o.cum[seg]) / Math.max(1e-6, o.cum[seg + 1] - o.cum[seg]);
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      const nx = -dy / l, ny = dx / l;
      const off = (rng() - 0.5) * 2 * spreadM;
      const xm = a[0] + dx * t + nx * off, ym = a[1] + dy * t + ny * off;
      const y = 0.008 + Math.pow(rng(), 1.6) * yMax;
      return [wx(xm), y, wz(ym)];
    };
  }

  const namedPark = (re) => MELAWAI.green.filter((g) => re.test(g.name || ''));
  const peruri = namedPark(/Peruri/i);
  const martha = namedPark(/Martha|Literasi|Sedayu/i);
  const others = MELAWAI.green.filter((g) => g.area >= 250 && !/Peruri/i.test(g.name || '') && !/Martha|Literasi|Sedayu/i.test(g.name || ''));

  const blokmSampler = () => {
    const ang = rng() * Math.PI * 2, rad = Math.sqrt(rng()) * 200;
    const xm = -250 + Math.cos(ang) * rad * 1.1, ym = 235 + Math.sin(ang) * rad * 0.75;
    if (!pointInPoly(xm, ym, MELAWAI.ring)) return null;
    const y = 0.008 + Math.pow(rng(), 2.0) * 0.27;
    return [wx(xm), y, wz(ym)];
  };
  const scatterSampler = () => {
    const xm = ringBox.minx + rng() * (ringBox.maxx - ringBox.minx);
    const ym = ringBox.miny + rng() * (ringBox.maxy - ringBox.miny);
    if (!pointInPoly(xm, ym, MELAWAI.ring)) return null;
    const y = 0.008 + Math.pow(rng(), 2.2) * 0.09;
    return [wx(xm), y, wz(ym)];
  };

  let idx = 0;
  function makeCluster(name, count, sampleFn) {
    while (idx < PLANT_PALETTE.length && false) idx++;
    const pos = new Float32Array(count * 3), col = new Float32Array(count * 4);
    let n = 0;
    for (let tries = 0; tries < count * 16 && n < count; tries++) {
      const s = sampleFn();
      if (!s) continue;
      pos[n * 3] = s[0]; pos[n * 3 + 1] = s[1]; pos[n * 3 + 2] = s[2];
      const p = PLANT_PALETTE[(n + idx * 3) % PLANT_PALETTE.length];
      const j = 0.82 + rng() * 0.36;
      col[n * 4] = Math.min(1, p[0] * j);
      col[n * 4 + 1] = Math.min(1, p[1] * j);
      col[n * 4 + 2] = Math.min(1, p[2] * j);
      col[n * 4 + 3] = 1;
      n++;
    }
    const p2 = pos.subarray(0, n * 3), c2 = col.subarray(0, n * 4);
    const idxArr = new Uint32Array(n);
    for (let i = 0; i < n; i++) idxArr[i] = i;
    const attrs = {
      POSITION: builder.floats(p2, 'VEC3', 3, true),
      COLOR_0: builder.floats(c2, 'VEC4', 4),
    };
    const mi = meshes.length;
    meshes.push({ name, primitives: [{ attributes: attrs, indices: builder.indices(idxArr), mode: 4 }] });
    nodes.push({ name, mesh: mi });
    idx++;
    return n;
  }

  const counts = [];
  counts.push(makeCluster('plant_peruri', 30000, parkSampler(peruri.length ? peruri : others, 0.15, 1.7)));
  counts.push(makeCluster('plant_martha', 28000, parkSampler(martha.length ? martha : others, 0.13, 1.7)));
  counts.push(makeCluster('plant_blokm', 36000, blokmSampler));
  counts.push(makeCluster('plant_melawai_raya', 28000, corridorSampler(/Melawai Raya/i, 26, 0.11)));
  counts.push(makeCluster('plant_parks', 24000, parkSampler(others, 0.12, 1.8)));
  counts.push(makeCluster('plant_scatter', 28000, scatterSampler));

  const built = builder.finish();
  writeGlb(path.join(OUT, file), {
    asset: { version: '2.0', generator: 'theme-melawai' },
    scene: 0,
    scenes: [{ name: 'Scene', nodes: nodes.map((_, i) => i) }],
    nodes, meshes,
    accessors: built.accessors,
    bufferViews: built.bufferViews,
    buffers: [],
  }, built.bin);
  return `plants (${file}): ${nodes.length} meshes, ${counts.reduce((a, b) => a + b, 0)} particles (${counts.join(', ')})`;
}

// ---------------------------------------------------------------- streets (real OSM road ribbons)

function roadHalfWidthWorld(cls) {
  return { primary: 0.125, primary_link: 0.075, secondary: 0.1, secondary_link: 0.068, tertiary: 0.082, busway: 0.062, residential: 0.048, service: 0.034 }[cls] || 0.04;
}
const STREET_Y = { service: 0.0025, residential: 0.0035, busway: 0.0045, primary_link: 0.006, secondary_link: 0.006, tertiary: 0.0075, secondary: 0.009, primary: 0.0105 };

function makeStreetTextureMelawai() {
  const W = 64, H = 32, rgba = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W;
      const vS = 1 - (y + 0.5) / H; // sampled v after default flipY
      const wide = vS >= 0.5;
      let R = 0.62 + 0.1 * (((x * 37 + y * 101 + ((x * y) % 13) * 7) % 17) / 16);
      let A = 1;
      const edge = Math.min(u, 1 - u);
      if (edge < 0.035) { R = 0; A = 0; }
      else if (edge < 0.085) { R = 0.05; A = 0.62; }
      else if (edge < 0.14) { R = 0.04; A = 1; }
      else if (wide) {
        if (u > 0.478 && u < 0.522) { R = 0.03; A = 1; }
        else if ((u > 0.27 && u < 0.305) || (u > 0.695 && u < 0.73)) { R = 0.24; A = 0.65; }
      } else {
        if ((u > 0.2 && u < 0.24) || (u > 0.76 && u < 0.8)) { R = 0.5; A = 0.8; }
      }
      const i = (y * W + x) * 4;
      rgba[i] = Math.round(Math.max(0, Math.min(1, R)) * 255);
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
      rgba[i + 3] = Math.round(A * 255);
    }
  }
  return { w: W, h: H, rgba };
}

function processStreets(file) {
  const pos = [], uv = [], idx = [];
  let roadCount = 0;
  for (const r of MELAWAI.roads) {
    const hw = roadHalfWidthWorld(r.class);
    const y = STREET_Y[r.class] ?? 0.004;
    const wide = ['primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'busway'].includes(r.class);
    const vv = wide ? 0.25 : 0.75;
    const P = [];
    for (const [xm, ym] of r.pts) {
      const p = [wx(xm), wz(ym)];
      if (!P.length || Math.hypot(p[0] - P[P.length - 1][0], p[1] - P[P.length - 1][1]) > 1e-5) P.push(p);
    }
    if (P.length < 2) continue;
    roadCount++;
    const segN = [];
    for (let i = 0; i < P.length - 1; i++) {
      const dx = P[i + 1][0] - P[i][0], dz = P[i + 1][1] - P[i][1];
      const l = Math.hypot(dx, dz) || 1;
      segN.push([-dz / l, dx / l]);
    }
    const base = pos.length / 3;
    for (let i = 0; i < P.length; i++) {
      let nx, nz, miter = 1;
      if (i === 0) [nx, nz] = segN[0];
      else if (i === P.length - 1) [nx, nz] = segN[segN.length - 1];
      else {
        const [ax, az] = segN[i - 1], [bx, bz] = segN[i];
        const mx = ax + bx, mz = az + bz;
        const ml = Math.hypot(mx, mz);
        if (ml < 1e-5) { nx = bx; nz = bz; }
        else {
          nx = mx / ml; nz = mz / ml;
          const dot = nx * ax + nz * az;
          miter = Math.min(2, 1 / Math.max(0.35, dot));
        }
      }
      const ox = nx * hw * miter, oz = nz * hw * miter;
      pos.push(P[i][0] - ox, y, P[i][1] - oz, P[i][0] + ox, y, P[i][1] + oz);
      uv.push(0, vv, 1, vv);
    }
    for (let i = 0; i < P.length - 1; i++) {
      const r0 = base + i * 2, l0 = r0 + 1, r1 = r0 + 2, l1 = r0 + 3;
      idx.push(r0, l0, l1, r0, l1, r1);
    }
  }
  const builder = makeBuilder();
  const attrs = {};
  attrs.POSITION = builder.floats(pos, 'VEC3', 3, true);
  attrs.TEXCOORD_0 = builder.floats(uv, 'VEC2', 2);
  const indicesAcc = builder.indices(idx);
  const built = builder.finish();
  writeGlb(path.join(OUT, file), {
    asset: { version: '2.0', generator: 'theme-melawai' },
    scene: 0,
    scenes: [{ name: 'Scene', nodes: [0] }],
    nodes: [{ name: 'streets', mesh: 0 }],
    meshes: [{ name: 'streets', primitives: [{ attributes: attrs, indices: indicesAcc, mode: 4 }] }],
    accessors: built.accessors,
    bufferViews: built.bufferViews,
    buffers: [],
  }, built.bin);
  const tex = makeStreetTextureMelawai();
  for (const rel of STREET_TEXTURES) writePng(path.join(OUT, rel), tex.w, tex.h, tex.rgba);
  return `streets (${file}): ${roadCount} roads, ${pos.length / 3} verts, ${idx.length / 3} tris; texture ${tex.w}x${tex.h}`;
}

// ---------------------------------------------------------------- terrain rasters

function terrainPx(W, xm) { return W * (xm / 1600 + 0.5); }
function terrainPy(W, ym) { return W * (0.5 - ym / 1600); }

function tnoise(x, y) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) ^ 0x5bd1e995;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function rasterPoly(buf, W, H, polyPx, rgb, noise = 0) {
  let minY = Infinity, maxY = -Infinity;
  for (const p of polyPx) { if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]; }
  const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(H - 1, Math.ceil(maxY));
  for (let y = y0; y <= y1; y++) {
    const sy = y + 0.5;
    const xs = [];
    for (let i = 0, j = polyPx.length - 1; i < polyPx.length; j = i++) {
      const xi = polyPx[i][0], yi = polyPx[i][1], xj = polyPx[j][0], yj = polyPx[j][1];
      if ((yi > sy) !== (yj > sy)) xs.push(xi + ((sy - yi) * (xj - xi)) / (yj - yi));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.max(0, Math.round(xs[k])), xb = Math.min(W - 1, Math.round(xs[k + 1]) - 1);
      for (let x = xa; x <= xb; x++) {
        const n = noise ? (tnoise(x, y) - 0.5) * 2 * noise : 0;
        const i = (y * W + x) * 4;
        buf[i] = Math.max(0, Math.min(255, Math.round(rgb[0] + n)));
        buf[i + 1] = Math.max(0, Math.min(255, Math.round(rgb[1] + n)));
        buf[i + 2] = Math.max(0, Math.min(255, Math.round(rgb[2] + n)));
        buf[i + 3] = 255;
      }
    }
  }
}

function drawTerrainLine(buf, W, H, x0, y0, x1, y1, rgba, widthPx) {
  const r = widthPx / 2;
  const minx = Math.max(0, Math.floor(Math.min(x0, x1) - r - 1));
  const maxx = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + r + 1));
  const miny = Math.max(0, Math.floor(Math.min(y0, y1) - r - 1));
  const maxy = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + r + 1));
  const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy || 1;
  for (let y = miny; y <= maxy; y++) {
    for (let x = minx; x <= maxx; x++) {
      const px = x + 0.5, py = y + 0.5;
      let t = ((px - x0) * dx + (py - y0) * dy) / l2;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
      if (d <= r) {
        const a = (rgba[3] ?? 1) * Math.min(1, r - d + 0.5);
        const i = (y * W + x) * 4;
        buf[i] = Math.round(buf[i] * (1 - a) + rgba[0] * a);
        buf[i + 1] = Math.round(buf[i + 1] * (1 - a) + rgba[1] * a);
        buf[i + 2] = Math.round(buf[i + 2] * (1 - a) + rgba[2] * a);
        buf[i + 3] = 255;
      }
    }
  }
}

const TERRAIN_ROAD_STYLE = {
  primary: { rgb: [86, 76, 64], w: 4.4, a: 0.9 },
  secondary: { rgb: [98, 88, 76], w: 3.8, a: 0.88 },
  tertiary: { rgb: [110, 100, 86], w: 3.2, a: 0.86 },
  primary_link: { rgb: [116, 106, 92], w: 2.8, a: 0.84 },
  secondary_link: { rgb: [120, 110, 96], w: 2.6, a: 0.84 },
  busway: { rgb: [92, 102, 74], w: 3.4, a: 0.88 },
  residential: { rgb: [138, 128, 112], w: 2.2, a: 0.82 },
  service: { rgb: [154, 144, 128], w: 1.6, a: 0.78 },
};

function processTerrain() {
  const t0 = Date.now();
  // terrainData2 — flat, full coverage
  {
    const W = 256, rgba = Buffer.alloc(W * W * 4);
    for (let i = 0; i < W * W; i++) {
      rgba[i * 4] = 255; rgba[i * 4 + 1] = 0; rgba[i * 4 + 2] = 0; rgba[i * 4 + 3] = 255;
    }
    for (const rel of ['img/terrainData2.6ab056f5.png', 'img/terrainData2.54804d71.png']) {
      writePng(path.join(OUT, rel), W, W, rgba);
    }
  }
  // terrainData1 — all black (no holes)
  for (const rel of ['img/terrainData1.f3359479.jpg', 'img/terrainData1.6ab6692c.jpg']) {
    execFileSync('magick', ['-size', '2048x2048', 'xc:black', '-quality', '68', path.join(OUT, rel)]);
  }
  // terrainData3 — real land-use paint
  const W = 1024, H = 1024;
  const buf = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const n = (tnoise(x, y) - 0.5) * 6;
      buf[i] = Math.max(0, Math.round(246 + n));
      buf[i + 1] = Math.max(0, Math.round(240 + n));
      buf[i + 2] = Math.max(0, Math.round(226 + n));
      buf[i + 3] = 255;
    }
  }
  const toPx = (pts) => pts.map(([xm, ym]) => [terrainPx(W, xm), terrainPy(W, ym)]);
  rasterPoly(buf, W, H, toPx(MELAWAI.ring), [236, 226, 204], 6);
  // green spaces
  for (const gp of MELAWAI.green) {
    if (gp.pts.length < 3 || gp.area < 80) continue;
    const rgb = /pitch/i.test(gp.kind || '') ? [176, 192, 150] : [188, 204, 164];
    rasterPoly(buf, W, H, toPx(gp.pts), rgb, 5);
  }
  // building footprints
  for (const b of MELAWAI.buildings) {
    let w = b.w, d = b.d;
    if (b.id !== '539176312' && w * d > b.area * 1.7) { const f = Math.sqrt((b.area * 1.7) / (w * d)); w *= f; d *= f; }
    const c = Math.cos((b.rot || 0) + (b.id === '516775418' ? Math.PI / 2 : 0)), s = Math.sin((b.rot || 0) + (b.id === '516775418' ? Math.PI / 2 : 0));
    const hw = Math.max(w, 4) / 2, hd = Math.max(d, 4) / 2;
    const L = (u, v) => [b.cx + u * c - v * s, b.cy + u * s + v * c];
    const quadPts = toPx([L(-hw, -hd), L(hw, -hd), L(hw, hd), L(-hw, hd)]);
    const tint = 4 + Math.floor((hashStr(b.id) % 7));
    rasterPoly(buf, W, H, quadPts, [190 + tint, 180 + tint, 160 + tint], 5);
  }
  // roads
  for (const r of MELAWAI.roads) {
    const st = TERRAIN_ROAD_STYLE[r.class] || TERRAIN_ROAD_STYLE.service;
    for (let i = 0; i < r.pts.length - 1; i++) {
      const a = r.pts[i], b = r.pts[i + 1];
      drawTerrainLine(buf, W, H, terrainPx(W, a[0]), terrainPy(W, a[1]), terrainPx(W, b[0]), terrainPy(W, b[1]), [st.rgb[0], st.rgb[1], st.rgb[2], st.a], st.w);
    }
  }
  // kelurahan boundary outline
  const ringPx = toPx(MELAWAI.ring);
  for (let i = 0; i < ringPx.length; i++) {
    const a = ringPx[i], b = ringPx[(i + 1) % ringPx.length];
    drawTerrainLine(buf, W, H, a[0], a[1], b[0], b[1], [52, 46, 38, 0.95], 2.4);
  }
  const tmp = path.join(ROOT, 'scripts', '.terrain-tmp.png');
  writePng(tmp, W, H, buf);
  for (const rel of ['img/terrainData3.fbded28f.jpg', 'img/terrainData3.9bedbb99.jpg']) {
    execFileSync('magick', [tmp, '-quality', '86', path.join(OUT, rel)]);
  }
  fs.unlinkSync(tmp);
  return `terrain rasters written in ${((Date.now() - t0) / 1000).toFixed(1)}s`;
}

// ---------------------------------------------------------------- main

const T0 = Date.now();
console.log('=== Melawai 1:1 rebuild ===');
console.log(processVillage(VILLAGE_FILES[0], 'merfy'));
console.log(processVillage(VILLAGE_FILES[1], 'avize'));
console.log(processFields('merfy'));
console.log(processFields('avize'));
fs.writeFileSync(path.join(ROOT, 'scripts', 'melawai-field-poses.json'), JSON.stringify(FIELD_POSES, null, 2));
console.log(processPlants(PLANT_FILE));
console.log(processStreets(STREET_FILES[0]));
processStreets(STREET_FILES[1]);
console.log(processTerrain());
console.log('Done. Melawai 1:1 theme generated in ' + ((Date.now() - T0) / 1000).toFixed(1) + 's.');
