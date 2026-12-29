// Works out where every piece goes in the exploded view.
import * as THREE from 'three';
import type { Axis, ExplodeMode } from './types.ts';

export interface Boxed {
  row: number;
  box: THREE.Box3;
  /** Optional outline seen along the axis, so parts leave on the side where nothing blocks them. */
  foot?: Footprint;
}

/** For each cell of a grid across the axis: the lowest and highest point of the part there. */
export type Footprint = Map<number, [number, number]>;

export function footprint(
  meshes: { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }[], axis: Axis, cell: number,
): Footprint {
  const [u, v] = others(axis);
  const out: Footprint = new Map();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (const { geometry, matrix } of meshes) {
    const pos = geometry.getAttribute('position');
    const index = geometry.index;
    const at = (t: THREE.Vector3, i: number) => t.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(matrix);
    for (let i = 0; i + 2 < (index ? index.count : pos.count); i += 3) {
      at(a, i); at(b, i + 1); at(c, i + 2);
      const span = Math.max(
        Math.abs(a[u] - b[u]), Math.abs(b[u] - c[u]), Math.abs(c[u] - a[u]),
        Math.abs(a[v] - b[v]), Math.abs(b[v] - c[v]), Math.abs(c[v] - a[v]));
      const n = Math.min(400, Math.max(1, Math.ceil(span / (cell * 0.7))));
      for (let p = 0; p <= n; p++)
        for (let q = 0; q <= n - p; q++) {
          const x = p / n, y = q / n, z = 1 - x - y;
          const key = Math.round((a[u] * x + b[u] * y + c[u] * z) / cell) * 65536 + Math.round((a[v] * x + b[v] * y + c[v] * z) / cell);
          const h = a[axis] * x + b[axis] * y + c[axis] * z;
          const e = out.get(key);
          if (!e) out.set(key, [h, h]);
          else if (h < e[0]) e[0] = h;
          else if (h > e[1]) e[1] = h;
        }
    }
  }
  return out;
}

/** Above zero when `a` sits on top of `b` along the axis, below zero when under it. */
function above(a: Footprint, b: Footprint, tol: number): number {
  if (a.size > b.size) return -above(b, a, tol);
  let votes = 0;
  for (const [key, [lo, hi]] of a) {
    const e = b.get(key);
    // Where the two pass through the same height (a shaft in its bore) neither is on top.
    if (e) votes += lo >= e[1] - tol ? 1 : hi <= e[0] + tol ? -1 : 0;
  }
  return votes;
}

/** Stack order along the axis: nothing goes before a part it rests on; otherwise lowest first. */
function stackOrder<T extends { at: number; foot: Footprint | null }>(items: T[], tol: number): T[] {
  const left = [...items].sort((a, b) => a.at - b.at);
  if (left.some((c) => !c.foot)) return left;
  const under = new Map<T, Set<T>>(left.map((c) => [c, new Set()]));
  left.forEach((a, i) => left.slice(i + 1).forEach((b) => {
    const v = above(a.foot!, b.foot!, tol);
    if (v > 0) under.get(a)!.add(b);
    if (v < 0) under.get(b)!.add(a);
  }));
  const out: T[] = [];
  while (left.length) {
    // Interlocked parts can wait on each other in a circle; then take the least blocked one.
    let best = 0;
    left.forEach((c, i) => { if (under.get(c)!.size < under.get(left[best])!.size) best = i; });
    const [next] = left.splice(best, 1);
    out.push(next);
    for (const c of left) under.get(c)!.delete(next);
  }
  return out;
}

const others = (a: Axis): [Axis, Axis] => (a === 'x' ? ['y', 'z'] : a === 'y' ? ['x', 'z'] : ['x', 'y']);
const union = (parts: Boxed[]) => parts.reduce((b, p) => b.union(p.box), new THREE.Box3());

/** Identical pieces at the same height on the axis (a ring of bolts) move together. */
function cluster(parts: Boxed[], axis: Axis, tol: number) {
  const out: { row: number; at: number; min: number; max: number; members: number[] }[] = [];
  parts.forEach((p, i) => {
    const at = (p.box.min[axis] + p.box.max[axis]) / 2;
    const c = out.find((c) => c.row === p.row && Math.abs(c.at - at) < tol);
    if (c) {
      c.members.push(i);
      c.min = Math.min(c.min, p.box.min[axis]);
      c.max = Math.max(c.max, p.box.max[axis]);
    } else out.push({ row: p.row, at, min: p.box.min[axis], max: p.box.max[axis], members: [i] });
  });
  return out;
}

/** Pick the direction that suits the model: along a shared centre line if there is one. */
export function suggestMode(parts: Boxed[]): ExplodeMode {
  const size = union(parts).getSize(new THREE.Vector3()).length();
  let best: ExplodeMode = 'radial', bestShare = 0.5;
  for (const axis of ['x', 'y', 'z'] as const) {
    const [u, v] = others(axis);
    const centres = cluster(parts, axis, size * 0.005).map((c) => {
      const b = union(c.members.map((i) => parts[i])).getCenter(new THREE.Vector3());
      return [b[u], b[v]];
    });
    if (centres.length < 3) continue;
    const most = Math.max(...centres.map(([a, b]) =>
      centres.filter(([c, d]) => Math.hypot(a - c, b - d) < size * 0.02).length));
    if (most / centres.length > bestShare) {
      best = axis;
      bestShare = most / centres.length;
    }
  }
  return best;
}

export function explodeOffsets(parts: Boxed[], mode: ExplodeMode): THREE.Vector3[] {
  const whole = union(parts);
  const size = whole.getSize(new THREE.Vector3()).length();
  if (mode === 'radial') {
    const c = whole.getCenter(new THREE.Vector3());
    return parts.map((p) => p.box.getCenter(new THREE.Vector3()).sub(c).multiplyScalar(1.4));
  }

  // Slide pieces along the axis until nothing that sits in line still overlaps.
  const [u, v] = others(mode);
  const inLine = (a: THREE.Box3, b: THREE.Box3) =>
    a.min[u] < b.max[u] && b.min[u] < a.max[u] && a.min[v] < b.max[v] && b.min[v] < a.max[v];
  const gap = size * 0.03;
  const clusters = stackOrder(cluster(parts, mode, size * 0.005).map((c) => {
    let foot: Footprint | null = null;
    if (c.members.every((m) => parts[m].foot)) {
      foot = c.members.length === 1 ? parts[c.members[0]].foot! : new Map();
      if (c.members.length > 1)
        for (const m of c.members) for (const [k, [lo, hi]] of parts[m].foot!) {
          const e = foot.get(k);
          foot.set(k, e ? [Math.min(e[0], lo), Math.max(e[1], hi)] : [lo, hi]);
        }
    }
    return { ...c, foot };
  }), size * 0.002);
  const shifts: number[] = [];
  clusters.forEach((c, i) => {
    let shift = i ? shifts[i - 1] : 0; // keep the original order for pieces that are side by side
    for (let j = 0; j < i; j++) {
      const need = clusters[j].max + shifts[j] + gap - c.min;
      if (need > shift && c.members.some((m) => clusters[j].members.some((n) => inLine(parts[m].box, parts[n].box))))
        shift = need;
    }
    shifts.push(shift);
  });

  // The biggest piece stays put and the rest come away from it.
  const bulk = (m: number) => {
    const s = parts[m].box.getSize(new THREE.Vector3());
    return s.x * s.y * s.z;
  };
  let anchor = 0;
  clusters.forEach((c, i) => {
    if (bulk(c.members[0]) > bulk(clusters[anchor].members[0])) anchor = i;
  });
  const out = parts.map(() => new THREE.Vector3());
  clusters.forEach((c, i) => c.members.forEach((m) => (out[m][mode] = shifts[i] - shifts[anchor])));
  return out;
}

/**
 * How far each piece has moved when the slider is at `t` (0 to 1).
 * With `order`, pieces leave one after another; without it they all move together.
 */
export function progress(t: number, step: number, steps: number): number {
  const width = 1.5; // a piece starts before the previous one has fully stopped
  const x = Math.min(1, Math.max(0, (t * (steps - 1 + width) - step) / width));
  return x * x * (3 - 2 * x);
}

/** Order of removal: whatever travels farthest comes off first. Same row and offset = same step. */
export function removalOrder(parts: Boxed[], offsets: THREE.Vector3[]): { step: number[]; steps: number; rowAt: number[] } {
  const keys = new Map<string, { row: number; dist: number; members: number[] }>();
  const far = Math.max(...offsets.map((o) => o.length()), 1e-9);
  offsets.forEach((o, i) => {
    const dist = o.length();
    if (dist < far * 1e-3) return;
    const side = Math.sign(o.x + o.y + o.z);
    const k = `${parts[i].row}|${Math.round((dist / far) * 200)}|${side}`;
    const e = keys.get(k) ?? { row: parts[i].row, dist, members: [] };
    e.members.push(i);
    keys.set(k, e);
  });
  const list = [...keys.values()].sort((a, b) => b.dist - a.dist);
  const step = offsets.map(() => 0);
  list.forEach((e, s) => e.members.forEach((m) => (step[m] = s)));
  return { step, steps: Math.max(1, list.length), rowAt: list.map((e) => e.row) };
}
