// Builds public/sample/front-hub.glb: a made-up tractor front wheel hub, used to try the catalogue.
import { writeFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';

globalThis.FileReader = class {
  readAsArrayBuffer(blob) { blob.arrayBuffer().then((b) => { this.result = b; this.onloadend(); }); }
};

const mat = (color, roughness, metalness) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
const steel = mat('#aeb6bd', 0.35, 0.7);
const dark = mat('#5a636b', 0.5, 0.5);
const cast = mat('#7f8a92', 0.7, 0.3);
const rubber = mat('#2b2e31', 0.9, 0);
const paint = mat('#d9a320', 0.45, 0.1);
const seal = mat('#7a3b26', 0.8, 0);
const brass = mat('#c29b4b', 0.4, 0.6);

// Everything is turned around the X axis. Profiles are [radius, x] in millimetres.
const mm = 0.001;
const lathe = (pts, seg = 96) => {
  const g = new THREE.LatheGeometry([...pts, pts[0]].map(([r, x]) => new THREE.Vector2(r * mm, x * mm)), seg).toNonIndexed();
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g.rotateZ(-Math.PI / 2);
  return crease(g);
};
// Smooth across shallow angles, keep sharp corners sharp.
function crease(g, limit = 0.6) {
  const p = g.attributes.position, faces = [], at = new Map();
  const v = [0, 1, 2].map(() => new THREE.Vector3());
  for (let i = 0; i < p.count; i += 3) {
    v.forEach((q, k) => q.fromBufferAttribute(p, i + k));
    const n = v[1].clone().sub(v[0]).cross(v[2].clone().sub(v[0]));
    faces.push(n);
    v.forEach((q) => {
      const key = q.toArray().map((x) => Math.round(x * 1e6)).join();
      at.set(key, [...(at.get(key) ?? []), n]);
    });
  }
  const out = [];
  for (let i = 0; i < p.count; i++) {
    const f = faces[Math.floor(i / 3)], n = new THREE.Vector3(), q = new THREE.Vector3().fromBufferAttribute(p, i);
    for (const o of at.get(q.toArray().map((x) => Math.round(x * 1e6)).join())) if (o.lengthSq() && f.lengthSq() && o.angleTo(f) < limit) n.add(o);
    out.push(...n.normalize().toArray());
  }
  g.setAttribute('normal', new THREE.Float32BufferAttribute(out, 3));
  return g;
}
const extrude = (shape, x0, x1) => {
  const g = new THREE.ExtrudeGeometry(shape, { depth: (x1 - x0) * mm, bevelEnabled: false, curveSegments: 24 });
  g.rotateY(Math.PI / 2);
  g.translate(x0 * mm, 0, 0);
  return g;
};
const circle = (r, y = 0, z = 0, Kind = THREE.Path) => new Kind().absarc(z * mm, y * mm, r * mm, 0, Math.PI * 2);
const hex = (af, bore) => {
  const s = new THREE.Shape();
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3, r = (af / Math.sqrt(3)) * mm;
    i ? s.lineTo(Math.cos(a) * r, Math.sin(a) * r) : s.moveTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  s.closePath();
  if (bore) s.holes.push(circle(bore));
  return s;
};

const scene = new THREE.Scene();
const group = (name, parent = scene) => { const g = new THREE.Group(); g.name = name; parent.add(g); return g; };
const add = (parent, name, geometry, material, place) => {
  const m = new THREE.Mesh(geometry, material);
  m.name = name;
  place?.(m);
  parent.add(m);
};
const ring = (parent, name, geometry, material, n, r) => {
  for (let i = 0; i < n; i++)
    add(parent, `${name}:${i + 1}`, geometry, material, (m) => {
      const a = (i * 2 * Math.PI) / n;
      m.position.set(0, Math.sin(a) * r * mm, Math.cos(a) * r * mm);
    });
};

const root = group('Front wheel hub');
const spindle = group('Spindle and bearings', root);
add(spindle, 'DEMO-1001 Spindle', lathe([[0, -150], [42, -150], [42, -95], [78, -95], [78, -78], [44, -78], [44, -70], [35, -66], [35, 12], [25, 16], [25, 41], [20, 42], [20, 72], [0, 72]]), dark);
add(spindle, 'DEMO-1002 Hub oil seal', lathe([[44.5, -70], [62, -70], [62, -58], [57, -58], [57, -66], [44.5, -66]]), seal);

const bearing = (prefix, no, x, w, bore, od) => {
  const g = group(`${prefix} bearing`, spindle);
  const b = (od - bore) / 4;
  add(g, `${no} ${prefix} bearing cone`, lathe([[bore, x], [bore + b * 0.9, x], [bore + b * 0.7, x + w], [bore, x + w]]), steel);
  add(g, `${no.slice(0, -1)}${+no.slice(-1) + 1} ${prefix} bearing cup`, lathe([[od - b * 0.7, x], [od, x], [od, x + w], [od - b * 0.9, x + w]]), steel);
};
bearing('Inner', 'DEMO-1003', -56, 24, 35.2, 62);
bearing('Outer', 'DEMO-1005', 18, 20, 25.2, 50);

add(root, 'DEMO-1010 Wheel hub', lathe([[62.2, -72], [76, -72], [80, -30], [80, -14], [112, -12], [112, 7.8], [72, 7.8], [64, 50], [50.2, 50], [50.2, 14], [44, 12], [44, -28], [62.2, -30]]), cast);

const lock = group('Hub lock', root);
add(lock, 'DEMO-1011 Tab washer', lathe([[25.3, 39], [38, 39], [38, 42], [25.3, 42]]), brass);
const castle = hex(52, 20.2);
add(lock, 'DEMO-1012 Castle nut', extrude(castle, 42.5, 60), steel);
add(lock, 'DEMO-1013 Split pin', new THREE.CylinderGeometry(2 * mm, 2 * mm, 62 * mm, 16).translate(56 * mm, 0, 0), brass);
add(lock, 'DEMO-1014 Dust cap', lathe([[50.4, 51], [56, 51], [56, 56], [46, 60], [44, 100], [36, 108], [0, 110], [0, 106], [35, 104], [41, 98], [43, 57], [50.4, 55]]), cast);

const wheel = group('Wheel', root);
const stud = lathe([[0, -19], [12, -19], [12, -12.2], [7, -12.2], [7, 42], [6, 44], [0, 44]], 32);
ring(wheel, 'DEMO-1020 Wheel stud', stud, steel, 6, 96);
// Disc with bolt holes, then the rim barrel.
const disc = new THREE.Shape();
disc.absarc(0, 0, 205 * mm, 0, Math.PI * 2);
disc.holes.push(circle(74));
for (let i = 0; i < 6; i++) disc.holes.push(circle(7.6, Math.sin((i * Math.PI) / 3) * 96, Math.cos((i * Math.PI) / 3) * 96));
for (let i = 0; i < 6; i++) disc.holes.push(circle(19, Math.sin(((i + 0.5) * Math.PI) / 3) * 155, Math.cos(((i + 0.5) * Math.PI) / 3) * 155));
add(wheel, 'DEMO-1021 Wheel disc', extrude(disc, 8, 16), paint);
add(wheel, 'DEMO-1022 Rim', lathe([[205.2, -20], [205.2, 40], [212, 60], [226, 66], [226, 90], [250, 92], [250, 97], [221, 95], [221, 71], [208, 65], [200, 42], [200, -40], [208, -65], [221, -71], [221, -95], [250, -97], [250, -92], [226, -90], [226, -66], [212, -60], [205.2, -40]].reverse()), paint);
ring(wheel, 'DEMO-1023 Wheel nut', extrude(hex(24, 7.1), 17, 32), steel, 6, 96);
// Ribbed front tyre.
const tyre = [[228, -86], [262, -108], [310, -112], [345, -96], [352, -88]];
for (const c of [-60, -20, 20, 60]) tyre.push([356, c - 22], [372, c - 11], [372, c + 11], [356, c + 22]);
tyre.push([352, 88], [345, 96], [310, 112], [262, 108], [228, 86], [240, 84], [268, 97], [308, 100], [336, 80], [336, -80], [308, -100], [268, -97], [240, -84]);
add(wheel, 'DEMO-1024 Tyre 6.00-16', lathe(tyre.reverse(), 128), rubber);

const glb = await new GLTFExporter().parseAsync(scene, { binary: true });
await writeFile(new URL('../public/sample/front-hub.glb', import.meta.url), Buffer.from(glb));
console.log(`front-hub.glb: ${(glb.byteLength / 1e6).toFixed(2)} MB`);
