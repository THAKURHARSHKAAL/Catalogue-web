// Turns a STEP file into a GLB, off the main thread because large files take a while.
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import occtimportjs from 'occt-import-js';
import wasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url';

type RGB = [number, number, number];
interface OcctMesh {
  name: string;
  color?: RGB;
  brep_faces: { first: number; last: number; color: RGB | null }[];
  attributes: { position: { array: number[] }; normal?: { array: number[] } };
  index: { array: number[] };
}
interface OcctNode { name: string; meshes: number[]; children: OcctNode[] }

const materials = new Map<string, THREE.MeshStandardMaterial>();
function material(rgb: RGB) {
  const key = rgb.map((v) => v.toFixed(3)).join();
  let m = materials.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.15, side: THREE.DoubleSide });
    m.color.setRGB(...rgb, THREE.SRGBColorSpace);
    materials.set(key, m);
  }
  return m;
}

function toMesh(src: OcctMesh): THREE.Mesh {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(src.attributes.position.array, 3));
  if (src.attributes.normal) g.setAttribute('normal', new THREE.Float32BufferAttribute(src.attributes.normal.array, 3));
  const base: RGB = src.color ?? [0.68, 0.71, 0.74];

  // Collect triangles by colour so painted faces survive as separate materials.
  const byColor = new Map<string, { color: RGB; tris: number[] }>();
  const add = (color: RGB, first: number, last: number) => {
    const key = color.join();
    const e = byColor.get(key) ?? { color, tris: [] };
    byColor.set(key, e);
    for (let i = first * 3; i < (last + 1) * 3; i++) e.tris.push(src.index.array[i]);
  };
  if (src.brep_faces?.length) for (const f of src.brep_faces) add(f.color ?? base, f.first, f.last);
  else add(base, 0, src.index.array.length / 3 - 1);

  const index: number[] = [];
  const mats: THREE.Material[] = [];
  for (const { color, tris } of byColor.values()) {
    g.addGroup(index.length, tris.length, mats.length);
    for (const t of tris) index.push(t);
    mats.push(material(color));
  }
  g.setIndex(index);
  if (!src.attributes.normal) g.computeVertexNormals();
  if (mats.length === 1) g.clearGroups();
  return new THREE.Mesh(g, mats.length === 1 ? mats[0] : mats);
}

self.onmessage = async (e: MessageEvent<ArrayBuffer>) => {
  try {
    const occt = await occtimportjs({ locateFile: () => wasmUrl });
    const result = occt.ReadStepFile(new Uint8Array(e.data), {
      linearUnit: 'meter',
      linearDeflectionType: 'bounding_box_ratio',
      linearDeflection: 0.001,
      angularDeflection: 0.4,
    });
    if (!result.success) throw new Error('This STEP file could not be read. It may be damaged or not a STEP file.');

    const meshes = result.meshes as OcctMesh[];
    const build = (n: OcctNode): THREE.Object3D => {
      const solids = n.meshes.filter((i) => meshes[i].index.array.length);
      if (solids.length === 1 && !n.children.length) {
        const m = toMesh(meshes[solids[0]]);
        m.name = n.name || meshes[solids[0]].name;
        return m;
      }
      const g = new THREE.Group();
      g.name = n.name;
      for (const i of solids) {
        const m = toMesh(meshes[i]);
        m.name = meshes[i].name || n.name;
        g.add(m);
      }
      for (const c of n.children) g.add(build(c));
      return g;
    };
    const scene = new THREE.Scene();
    scene.add(build(result.root));
    const glb = (await new GLTFExporter().parseAsync(scene, { binary: true })) as ArrayBuffer;
    self.postMessage({ glb }, { transfer: [glb] });
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
};
