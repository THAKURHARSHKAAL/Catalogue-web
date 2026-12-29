// Works out the parts list from a model: which pieces are the same part, and what it is called.
import * as THREE from 'three';
import type { Row } from './types.ts';

export interface Piece {
  node: number;
  name: string;
  triangles: number;
  area: number;
  volume: number;
}

/** A sub-assembly found in the file's own structure. */
export interface Group {
  key: number;
  name: string;
  depth: number;
  nodes: Set<number>;
}

/** Drop the suffixes CAD programs add to copies: "Bolt:3", "Bolt<2>", "Bolt (4)", "Bolt.001". */
export function cleanName(raw: string): string {
  return raw
    .replace(/(:\d+|<\d+>|\s?\(\d+\)|\.\d{3})$/, '')
    .replace(/\.(step|stp|sldprt|sldasm|ipt|iam|prt|catpart|catproduct)$/i, '')
    .replace(/_+/g, ' ')
    .trim();
}

/** "Bolt-3" and "Bolt-4" may be copies too; only trusted when the shapes match. */
const looseName = (raw: string) => cleanName(raw).replace(/[-\s]\d{1,3}$/, '').toLowerCase();

const GENERIC = /^(|solid|mesh|body|part|object|node|shape|component|compound|shell|geom(etry)?|unnamed|none|(trm\s)?srf|srev|surface|face|linked face|bounded plane|extrude)[-\s_]*(\(?\d+\)?)?$/i;

/** "87340123 - Bearing" → number and name. Needs 4+ digits so "M10 bolt" is left alone. */
export function splitPartNo(name: string): { partNo: string; name: string } {
  const m = name.match(/^([A-Za-z0-9][A-Za-z0-9./-]*?\d{4,}[A-Za-z0-9./-]*)(?:\s*[-–:]\s*|\s+|$)(.*)$/);
  if (!m) return { partNo: '', name };
  const partNo = m[1].replace(/[-./]+$/, '');
  return { partNo, name: m[2].trim() || partNo };
}

const close = (a: number, b: number) => Math.abs(a - b) <= 0.005 * Math.max(Math.abs(a), Math.abs(b));

export function buildRows(pieces: Piece[]): Row[] {
  const groups: Piece[][] = [];
  const buckets = new Map<string, Piece[][]>();
  for (const p of pieces) {
    const loose = looseName(p.name);
    const key = `${GENERIC.test(loose) ? '' : loose}|${p.triangles}`;
    const bucket = buckets.get(key) ?? [];
    buckets.set(key, bucket);
    const match = bucket.find(([q]) => close(q.area, p.area) && close(q.volume, p.volume));
    if (match) match.push(p);
    else {
      const g = [p];
      bucket.push(g);
      groups.push(g);
    }
  }
  return groups.map((g, i) => {
    const names = new Set(g.map((p) => cleanName(p.name)));
    let name = cleanName(g[0].name);
    if (names.size > 1) name = name.replace(/[-\s]\d{1,3}$/, '');
    if (GENERIC.test(name)) name = `Part ${i + 1}`;
    return { id: i + 1, ...splitPartNo(name), note: '', nodes: g.map((p) => p.node) };
  });
}

/** Area, volume and triangle count do not change when a part is turned, so copies can be matched. */
export function measure(meshes: { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }[]) {
  let area = 0, volume = 0, triangles = 0;
  // Measured around the middle of the surface, so parts that are not quite closed can be matched too.
  const mid = new THREE.Vector3(), sum = new THREE.Vector3();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  for (const pass of [0, 1]) for (const { geometry, matrix } of meshes) {
    const pos = geometry.getAttribute('position');
    const index = geometry.index;
    const count = index ? index.count : pos.count;
    for (let i = 0; i + 2 < count; i += 3) {
      a.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(matrix);
      b.fromBufferAttribute(pos, index ? index.getX(i + 1) : i + 1).applyMatrix4(matrix);
      c.fromBufferAttribute(pos, index ? index.getX(i + 2) : i + 2).applyMatrix4(matrix);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      const cross = ab.cross(ac);
      if (pass) {
        volume += a.sub(mid).dot(cross) / 6;
        continue;
      }
      const size = cross.length() / 2;
      area += size;
      sum.addScaledVector(a.add(b).add(c), size / 3);
      triangles++;
    }
    if (!pass && area) mid.copy(sum).divideScalar(area);
  }
  return { area, volume: Math.abs(volume), triangles };
}

interface GltfJson {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: { name?: string; mesh?: number; children?: number[] }[];
  meshes?: { name?: string }[];
}

/** A name for every node. Unnamed nodes with a shape take their mesh's name, or their parent's. */
export function nodeNames(json: GltfJson): string[] {
  const nodes = json.nodes ?? [];
  const parent: number[] = [];
  nodes.forEach((n, i) => n.children?.forEach((c) => (parent[c] = i)));
  return nodes.map((n, i) =>
    n.name || (n.mesh !== undefined && (json.meshes?.[n.mesh]?.name || nodes[parent[i]]?.name)) || '');
}

/** Branches of the file's tree that hold several pieces but not the whole model. */
export function buildGroups(json: GltfJson, pieceNodes: Set<number>): Group[] {
  const names = nodeNames(json);
  const out: Group[] = [];
  const visit = (i: number, depth: number, parentSize: number): Set<number> => {
    const nodes = new Set<number>();
    if (pieceNodes.has(i)) nodes.add(i);
    const at = out.length;
    const n = json.nodes![i];
    const all = countBelow(i);
    const own = all > 1 && all < parentSize;
    for (const c of n.children ?? [])
      for (const x of visit(c, own ? depth + 1 : depth, own ? all : parentSize)) nodes.add(x);
    if (own) out.splice(at, 0, { key: i, name: cleanName(names[i]) || `Group ${i}`, depth, nodes });
    return nodes;
  };
  const cache = new Map<number, number>();
  const countBelow = (i: number): number => {
    let n = cache.get(i);
    if (n === undefined) {
      n = (pieceNodes.has(i) ? 1 : 0)
        + (json.nodes![i].children ?? []).reduce((s, c) => s + countBelow(c), 0);
      cache.set(i, n);
    }
    return n;
  };
  for (const i of json.scenes?.[json.scene ?? 0]?.nodes ?? []) visit(i, 0, pieceNodes.size);
  return out;
}
