// Rebuilds the parts of a file whose converter broke them into loose surfaces (see stitch.ts).
import type { Document, Material } from '@gltf-transform/core';
import { openEdges, stitch, type Skin } from './stitch.ts';

export interface Rebuilt { surfaces: number; parts: number; doubles: number }

interface Part { skins: number[]; triangles: number; area: number; centre: number[]; size: number; lo: number[]; hi: number[] }

const MANY = 40;

/** Changes the document only when most of it is loose surfaces; otherwise returns null. */
export function rebuild(doc: Document): Rebuilt | null {
  const root = doc.getRoot();
  const nodes = root.listNodes().filter((n) => n.getMesh());
  if (nodes.length < MANY || root.listTextures().length) return null;

  const loose: (Skin & { normals: Float32Array | null; material: Material | null; place: string })[] = [];
  for (const n of nodes) {
    const m = n.getWorldMatrix();
    const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
    for (const prim of n.getMesh()!.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (!pos || prim.getMode() !== 4) continue;
      const nor = prim.getAttribute('NORMAL');
      const count = pos.getCount();
      const positions = new Float64Array(count * 3);
      const normals = nor ? new Float32Array(count * 3) : null;
      const e = [0, 0, 0];
      for (let i = 0; i < count; i++) {
        pos.getElement(i, e);
        for (let k = 0; k < 3; k++) positions[i * 3 + k] = m[k] * e[0] + m[4 + k] * e[1] + m[8 + k] * e[2] + m[12 + k];
        if (!normals) continue;
        nor!.getElement(i, e);
        const t = [0, 1, 2].map((k) => m[k] * e[0] + m[4 + k] * e[1] + m[8 + k] * e[2]);
        const len = Math.hypot(...t) || 1;
        for (let k = 0; k < 3; k++) normals[i * 3 + k] = t[k] / len;
      }
      const src = prim.getIndices()?.getArray();
      const index = src ? Uint32Array.from(src) : Uint32Array.from({ length: count }, (_, i) => i);
      if (det < 0) for (let i = 0; i + 2 < index.length; i += 3) [index[i], index[i + 1]] = [index[i + 1], index[i]];
      loose.push({ positions, normals, index, material: prim.getMaterial(), place: m.map((v) => v.toPrecision(6)).join() });
    }
  }
  const skins = dropCopies(loose);
  const { part, parts: count, solid, open } = stitch(skins);
  if (open < 0.5 || count > skins.length * 0.7) return null;

  const all: Part[] = Array.from({ length: count }, () => ({
    skins: [], triangles: 0, area: 0, centre: [0, 0, 0], size: 0, lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity],
  }));
  skins.forEach((s, i) => {
    const p = all[part[i]];
    p.skins.push(i);
    p.triangles += s.index.length / 3;
    p.area += area(s);
    for (let j = 0; j < s.positions.length; j++) {
      p.lo[j % 3] = Math.min(p.lo[j % 3], s.positions[j]);
      p.hi[j % 3] = Math.max(p.hi[j % 3], s.positions[j]);
    }
  });
  for (const p of all) {
    p.centre = p.lo.map((v, k) => (v + p.hi[k]) / 2);
    p.size = Math.hypot(...p.lo.map((v, k) => p.hi[k] - v));
  }
  all.sort((a, b) => b.size - a.size);

  // The same part drawn twice in the same place would only flicker and give a wrong quantity.
  const whole = all[0].size;
  const kept: Part[] = [];
  for (const p of all) {
    const thin = Math.min(...p.lo.map((v, k) => p.hi[k] - v)) / 2;
    const tol = Math.max(p.size * 0.005, Math.min(whole * 6e-4, p.size * 0.04, thin));
    const twin = kept.some((q) => q.triangles === p.triangles
      && Math.abs(q.area - p.area) <= 0.005 * q.area
      && p.lo.every((v, k) => Math.abs(v - q.lo[k]) <= tol && Math.abs(p.hi[k] - q.hi[k]) <= tol));
    if (!twin) kept.push(p);
  }
  const doubles = all.length - kept.length;
  attachDetails(kept, skins, solid);

  const buffer = root.listBuffers()[0] ?? doc.createBuffer();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  scene.listChildren().forEach((c) => scene.removeChild(c));
  root.listNodes().forEach((n) => n.dispose());
  root.listMeshes().forEach((m) => m.dispose());
  root.listAnimations().forEach((a) => a.dispose());
  kept.forEach((p, i) => {
    const mesh = doc.createMesh(`Part ${i + 1}`);
    const byMaterial = new Map<Material | null, number[]>();
    for (const s of p.skins) {
      const list = byMaterial.get(skins[s].material) ?? [];
      byMaterial.set(skins[s].material, list);
      list.push(s);
    }
    for (const [material, list] of byMaterial) {
      const verts = list.reduce((n, s) => n + skins[s].positions.length, 0);
      const pos = new Float32Array(verts), nor = new Float32Array(verts);
      const idx = new Uint32Array(list.reduce((n, s) => n + skins[s].index.length, 0));
      let v = 0, t = 0;
      const smooth = list.every((s) => skins[s].normals);
      for (const s of list) {
        const { positions, normals, index } = skins[s];
        for (let j = 0; j < index.length; j++) idx[t++] = index[j] + v / 3;
        if (normals) nor.set(normals, v);
        for (let j = 0; j < positions.length; j++) pos[v++] = positions[j] - p.centre[j % 3];
      }
      const make = (array: Float32Array<ArrayBuffer>) => doc.createAccessor().setType('VEC3').setArray(array).setBuffer(buffer);
      const prim = doc.createPrimitive().setAttribute('POSITION', make(pos)).setMaterial(material)
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(idx).setBuffer(buffer));
      if (smooth) prim.setAttribute('NORMAL', make(nor));
      mesh.addPrimitive(prim);
    }
    scene.addChild(doc.createNode(`Part ${i + 1}`).setMesh(mesh).setTranslation(p.centre as [number, number, number]));
  });
  return { surfaces: loose.length, parts: kept.length, doubles };
}

/** Leave out surfaces that lie exactly on top of an identical one. */
function dropCopies<T extends Skin>(skins: T[]): T[] {
  const boxes = skins.map(({ positions: p }) => {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i++) {
      b[i % 3] = Math.min(b[i % 3], p[i]);
      b[3 + (i % 3)] = Math.max(b[3 + (i % 3)], p[i]);
    }
    return b;
  });
  const spread = Math.max(...[0, 1, 2].map((k) => boxes.reduce((m, b) => Math.max(m, b[3 + k]), -Infinity) - boxes.reduce((m, b) => Math.min(m, b[k]), Infinity)));
  const seen = new Set<string>();
  return skins.filter((s, i) => {
    const key = `${s.index.length}|${boxes[i].map((v) => Math.round(v / (spread * 2e-6))).join()}|${area(s).toPrecision(4)}`;
    return !seen.has(key) && !!seen.add(key);
  });
}

/** Raised letters and stray scraps of surface are not spare parts; give them to the part they sit on. */
function attachDetails(all: Part[], skins: (Skin & { material: Material | null; place: string })[], solid: boolean[]) {
  const whole = all[0].size;
  const details = new Set<Part>();

  // Letters: many small, mostly different solids of one colour that were placed together.
  const sets = new Map<string, Part[]>();
  for (const p of all) {
    if (p.skins.length !== 1 || !solid[p.skins[0]]) continue;
    const { material, place } = skins[p.skins[0]];
    const key = `${material?.getName()}|${material?.getBaseColorFactor()}|${place}`;
    sets.set(key, [...(sets.get(key) ?? []), p]);
  }
  for (const set of sets.values()) {
    const mid = [...set].sort((a, b) => a.size - b.size)[set.length >> 1].size;
    const alike = set.filter((p) => p.size < mid * 2 && p.size > mid / 3);
    if (alike.length >= 6 && new Set(alike.map((p) => p.triangles)).size >= alike.length / 2) alike.forEach((p) => details.add(p));
  }
  const letters = new Set(details);
  for (const p of all) {
    if (p.triangles > 60 || p.size > whole * 0.05) continue;
    const loose = p.skins.reduce((n, s) => n + openEdges(skins[s], whole * 1e-6).length, 0);
    if (loose && !p.skins.every((s) => solid[s])) details.add(p);
  }

  const hosts = all.filter((p) => !details.has(p));
  for (const d of details) {
    let best: Part | null = null, near = letters.has(d) ? d.size : whole * 0.002;
    for (const h of hosts) {
      if (h.size < d.size * 3 || d.centre.some((c, k) => c < h.lo[k] - near || c > h.hi[k] + near)) continue;
      const dist = distance(d.centre, h, skins, near);
      if (dist < near) { near = dist; best = h; }
    }
    if (!best) continue;
    best.skins.push(...d.skins);
    best.triangles += d.triangles;
    best.area += d.area;
    all.splice(all.indexOf(d), 1);
  }
}

/** Shortest distance from a point to a part's surface, giving up on anything beyond `limit`. */
function distance(c: number[], part: Part, skins: Skin[], limit: number): number {
  let best = limit;
  const a = [0, 0, 0], ab = [0, 0, 0], ac = [0, 0, 0];
  for (const s of part.skins) {
    const { positions: p, index } = skins[s];
    for (let i = 0; i + 2 < index.length; i += 3) {
      const [x, y, z] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
      let far = false;
      for (let k = 0; k < 3 && !far; k++) {
        const lo = Math.min(p[x + k], p[y + k], p[z + k]), hi = Math.max(p[x + k], p[y + k], p[z + k]);
        far = c[k] < lo - best || c[k] > hi + best;
      }
      if (far) continue;
      for (let k = 0; k < 3; k++) { a[k] = c[k] - p[x + k]; ab[k] = p[y + k] - p[x + k]; ac[k] = p[z + k] - p[x + k]; }
      const edge = (o: number[], d: number[]) => {
        const t = Math.min(1, Math.max(0, dot(o, d) / (dot(d, d) || 1)));
        return Math.hypot(o[0] - d[0] * t, o[1] - d[1] * t, o[2] - d[2] * t);
      };
      const d00 = dot(ab, ab), d01 = dot(ab, ac), d11 = dot(ac, ac), d20 = dot(a, ab), d21 = dot(a, ac);
      const den = d00 * d11 - d01 * d01;
      const v = (d11 * d20 - d01 * d21) / den, w = (d00 * d21 - d01 * d20) / den;
      const d = den > 0 && v >= 0 && w >= 0 && v + w <= 1
        ? Math.hypot(...a.map((q, k) => q - v * ab[k] - w * ac[k]))
        : Math.min(edge(a, ab), edge(a, ac), edge(a.map((q, k) => q - ab[k]), ac.map((q, k) => q - ab[k])));
      if (d < best) best = d;
    }
  }
  return best;
}
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function area({ positions: p, index }: Skin): number {
  let sum = 0;
  for (let i = 0; i + 2 < index.length; i += 3) {
    const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    sum += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return sum;
}
