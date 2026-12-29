import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { explodeOffsets, footprint, progress, suggestMode, type Boxed } from '../src/explode.ts';
import { applyCsv, toCsv } from '../src/csv.ts';
import { buildGroups, buildRows, cleanName, measure, nodeNames, splitPartNo } from '../src/parts.ts';

const piece = (node: number, name: string, area = 1, volume = 1, triangles = 12) => ({ node, name, area, volume, triangles });
const box = (row: number, x0: number, x1: number, r: number, y = 0): Boxed => ({
  row, box: new THREE.Box3(new THREE.Vector3(x0, y - r, -r), new THREE.Vector3(x1, y + r, r)),
});

test('copies of a part share one row', () => {
  const rows = buildRows([piece(0, 'Bolt-1'), piece(1, 'Bolt-2', 1.001), piece(2, 'Bolt-3', 2, 2), piece(3, 'Hub')]);
  assert.deepEqual(rows.map((r) => [r.name, r.nodes]), [['Bolt', [0, 1]], ['Bolt-3', [2]], ['Hub', [3]]]);
});

test('unnamed solids are matched by shape and given a name', () => {
  const rows = buildRows([piece(0, 'Solid1'), piece(1, ''), piece(2, 'Solid2', 5, 5)]);
  assert.deepEqual(rows.map((r) => [r.name, r.nodes.length]), [['Part 1', 2], ['Part 2', 1]]);
});

test('names and part numbers', () => {
  assert.equal(cleanName('Wheel_nut:12'), 'Wheel nut');
  assert.deepEqual(splitPartNo('87340123 - Bearing'), { partNo: '87340123', name: 'Bearing' });
  assert.deepEqual(splitPartNo('SJ-10234A Oil seal'), { partNo: 'SJ-10234A', name: 'Oil seal' });
  assert.deepEqual(splitPartNo('M10 bolt'), { partNo: '', name: 'M10 bolt' });
});

test('measure ignores rotation and position', () => {
  const g = new THREE.BoxGeometry(1, 2, 3);
  const m = measure([{ geometry: g, matrix: new THREE.Matrix4().makeRotationX(1).setPosition(50, 3, 9) }]);
  assert.ok(Math.abs(m.volume - 6) < 1e-4 && Math.abs(m.area - 22) < 1e-4);
});

test('sub-assemblies come from the file tree', () => {
  const json = { scenes: [{ nodes: [0] }], nodes: [{ name: 'All', children: [1, 4] }, { name: 'Sub', children: [2, 3] }, { mesh: 0 }, { mesh: 0 }, { mesh: 0 }] };
  assert.deepEqual(buildGroups(json, new Set([2, 3, 4])).map((g) => [g.name, [...g.nodes]]), [['Sub', [2, 3]]]);
});

test('parts on a shaft separate along it without overlapping', () => {
  const parts = [box(1, -10, 10, 1), box(2, -3, 3, 4), box(3, 2, 4, 2), box(4, 3, 5, 2)];
  assert.equal(suggestMode(parts), 'x');
  const off = explodeOffsets(parts, 'x');
  const spans = parts.map((p, i) => [p.box.min.x + off[i].x, p.box.max.x + off[i].x]).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i++) assert.ok(spans[i][0] > spans[i - 1][1]);
  assert.equal(off[1].x, 0, 'the biggest part stays put');
});

test('a washer leaves a flanged shaft on the open side', () => {
  const tube = (x0: number, x1: number, r: number, inner: number) => {
    const g = new THREE.LatheGeometry([[inner, x0], [r, x0], [r, x1], [inner, x1], [inner, x0]].map(([a, b]) => new THREE.Vector2(a, b)), 32);
    return { geometry: g, matrix: new THREE.Matrix4().makeRotationZ(-Math.PI / 2) };
  };
  // Shaft from -2 to 20 with a flange at its left end; the washer's centre is left of the shaft's.
  const make = (row: number, meshes: ReturnType<typeof tube>[]): Boxed => {
    const b = new THREE.Box3();
    for (const m of meshes) b.union(new THREE.Box3().setFromBufferAttribute(m.geometry.getAttribute('position') as THREE.BufferAttribute).applyMatrix4(m.matrix));
    return { row, box: b, foot: footprint(meshes, 'x', 0.1) };
  };
  const off = explodeOffsets([make(1, [tube(-2, 0, 5, 0), tube(0, 20, 2, 0)]), make(2, [tube(0, 1, 4, 2.05)])], 'x');
  assert.ok(off[1].x - off[0].x > 19, 'the washer slides right, past the end of the shaft');
});

test('every step starts at rest and finishes', () => {
  for (let s = 0; s < 9; s++) {
    assert.equal(progress(0, s, 9), 0);
    assert.equal(progress(1, s, 9), 1);
  }
});

test('a wrapped, unnamed shape takes its parent name', () => {
  assert.deepEqual(nodeNames({ nodes: [{ name: 'Hub', children: [1] }, { mesh: 0 }], meshes: [{}] }), ['Hub', 'Hub']);
});

test('parts list survives a trip through a spreadsheet', () => {
  const rows = buildRows([piece(0, 'Bolt, "M10"', 1), piece(1, 'Hub', 9)]);
  assert.equal(applyCsv(rows, toCsv(rows)).changed, 0);
  const r = applyCsv(rows, 'No;Part number;Name;Note\r\n2;0045;;"Two\nlines"\r\n');
  assert.deepEqual([r.changed, r.rows[1].partNo, r.rows[1].name, r.rows[1].note], [1, '0045', 'Hub', 'Two\nlines']);
  assert.throws(() => applyCsv(rows, 'No,Name\n7,X'), /not in this parts list/);
});

test('loose surfaces are joined back into parts', async () => {
  const { Document } = await import('@gltf-transform/core');
  const { rebuild } = await import('../src/rebuild.ts');
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  const box = new THREE.BoxGeometry(1, 1, 1);
  const pos = box.getAttribute('position').array, idx = box.index!.array;
  // Nine boxes, each broken into its six faces; the last one is drawn on top of the eighth.
  for (let b = 0; b < 9; b++) for (let f = 0; f < 6; f++) {
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos.slice(f * 12, f * 12 + 12))).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(Uint16Array.from(idx.slice(f * 6, f * 6 + 6), (i) => i - f * 4)).setBuffer(buffer));
    scene.addChild(doc.createNode(`TRM_SRF${b * 6 + f}`).setMesh(doc.createMesh().addPrimitive(prim)).setTranslation([Math.min(b, 7) * 3, 0, 0]));
  }
  assert.deepEqual(rebuild(doc), { surfaces: 54, parts: 8, doubles: 0 });
  const triangles = doc.getRoot().listNodes().map((n) => n.getMesh()!.listPrimitives().reduce((s, p) => s + p.getIndices()!.getCount() / 3, 0));
  assert.deepEqual(triangles, Array(8).fill(12));
});
