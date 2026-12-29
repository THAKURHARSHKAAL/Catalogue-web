// Some converters break every part into its separate surfaces and lose the assembly structure.
// Neighbouring surfaces of one part still meet along the same edges, so the parts can be rebuilt.

export interface Skin {
  /** Corner positions in the model's own space, x y z after each other. */
  positions: Float64Array;
  index: ArrayLike<number>;
}

/** Edges used by only one triangle, as pairs of corner numbers. Empty for a closed solid. */
export function openEdges({ positions: p, index }: Skin, tol: number): [number, number][] {
  const seen = new Map<string, number>();
  const id = new Int32Array(p.length / 3);
  for (let i = 0; i < id.length; i++) {
    const key = `${Math.round(p[i * 3] / tol)},${Math.round(p[i * 3 + 1] / tol)},${Math.round(p[i * 3 + 2] / tol)}`;
    const first = seen.get(key);
    if (first === undefined) seen.set(key, i);
    id[i] = first ?? i;
  }
  const n = id.length;
  const edges = new Map<number, number>();
  for (let t = 0; t + 2 < index.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = id[index[t + k]], b = id[index[t + ((k + 1) % 3)]];
      if (a === b) continue;
      const key = Math.min(a, b) * n + Math.max(a, b);
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  const out: [number, number][] = [];
  for (const [key, count] of edges) if (count % 2) out.push([Math.floor(key / n), key % n]);
  return out;
}

/** Gives every distinct place in space one number, treating points closer than `tol` as the same. */
class Places {
  private cells = new Map<number, number[]>();
  private at: number[] = [];
  private tol: number;
  constructor(tol: number) { this.tol = tol; }
  find(x: number, y: number, z: number): number {
    const c = this.tol * 2, t2 = this.tol ** 2;
    const span = (v: number) => [Math.round((v - this.tol) / c), Math.round((v + this.tol) / c)];
    const [xa, xb] = span(x), [ya, yb] = span(y), [za, zb] = span(z);
    for (let i = xa; i <= xb; i++) for (let j = ya; j <= yb; j++) for (let k = za; k <= zb; k++)
      for (const p of this.cells.get(hash(i, j, k)) ?? [])
        if ((this.at[p * 3] - x) ** 2 + (this.at[p * 3 + 1] - y) ** 2 + (this.at[p * 3 + 2] - z) ** 2 <= t2) return p;
    const id = this.at.length / 3;
    this.at.push(x, y, z);
    const key = hash(Math.round(x / c), Math.round(y / c), Math.round(z / c));
    const cell = this.cells.get(key);
    cell ? cell.push(id) : this.cells.set(key, [id]);
    return id;
  }
}
const hash = (i: number, j: number, k: number) => (Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(k, 83492791)) >>> 0;

export interface Stitched {
  /** Part number of every skin. */
  part: number[];
  parts: number;
  /** Skins that are complete solids by themselves. */
  solid: boolean[];
  /** Share of skins that were not closed solids to begin with. */
  open: number;
}

export function stitch(skins: Skin[]): Stitched {
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const { positions: p } of skins)
    for (let i = 0; i < p.length; i++) {
      lo[i % 3] = Math.min(lo[i % 3], p[i]);
      hi[i % 3] = Math.max(hi[i % 3], p[i]);
    }
  const tol = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 1e-5;

  const parent = skins.map((_, i) => i);
  const find = (a: number) => {
    while (parent[a] !== a) a = parent[a] = parent[parent[a]];
    return a;
  };
  const places = new Places(tol);
  const edgeOwner = new Map<number, number>();
  const corners = new Map<number, Set<number>>();
  const solid: boolean[] = [];
  skins.forEach((s, me) => {
    const edges = openEdges(s, tol * 0.1);
    // A few stray gaps are normal in a solid; a surface has a real border.
    solid.push(edges.length <= (s.index.length / 3) * 0.02);
    for (const [a, b] of edges) {
      const p = s.positions;
      const u = places.find(p[a * 3], p[a * 3 + 1], p[a * 3 + 2]);
      const v = places.find(p[b * 3], p[b * 3 + 1], p[b * 3 + 2]);
      if (u === v) continue;
      const key = Math.min(u, v) * 2 ** 26 + Math.max(u, v);
      const other = edgeOwner.get(key);
      if (other === undefined) edgeOwner.set(key, me);
      else parent[find(me)] = find(other);
      for (const c of [u, v]) {
        const set = corners.get(c) ?? new Set();
        corners.set(c, set.add(me));
      }
    }
  });
  // Neighbours divided into different steps do not share whole edges, but still share their corners.
  const shared = new Map<number, number>();
  for (const set of corners.values()) {
    if (set.size > 12) continue;
    const list = [...set];
    list.forEach((a, i) => list.slice(i + 1).forEach((b) => {
      const key = Math.min(a, b) * skins.length + Math.max(a, b);
      const n = (shared.get(key) ?? 0) + 1;
      shared.set(key, n);
      if (n === 2) parent[find(a)] = find(b);
    }));
  }
  const number = new Map<number, number>();
  const part = skins.map((_, i) => {
    const r = find(i);
    if (!number.has(r)) number.set(r, number.size);
    return number.get(r)!;
  });
  return { part, parts: number.size, solid, open: solid.filter((x) => !x).length / skins.length };
}
