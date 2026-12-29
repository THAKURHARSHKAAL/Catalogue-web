// Gets an uploaded file ready for the web, off the main thread because large files take a while:
// STEP becomes GLB, and every GLB is made as small as possible without changing its shape.
import { WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, weld } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { rebuild, type Rebuilt } from './rebuild.ts';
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

async function stepToGlb(data: ArrayBuffer): Promise<ArrayBuffer> {
  const { default: occtimportjs } = await import('occt-import-js');
  const occt = await occtimportjs({ locateFile: () => wasmUrl });
  const result = occt.ReadStepFile(new Uint8Array(data), {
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
  return (await new GLTFExporter().parseAsync(scene, { binary: true })) as ArrayBuffer;
}

const COMPRESSED = ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_meshopt_compression'];

interface Prepared { glb: ArrayBuffer; rebuilt: Rebuilt | null }

async function shrink(glb: ArrayBuffer): Promise<Prepared> {
  const head = new DataView(glb);
  if (glb.byteLength < 20 || head.getUint32(0, true) !== 0x46546c67) throw new Error('This is not a GLB file.');
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, head.getUint32(12, true))));
  if (json.extensionsUsed?.some((e: string) => COMPRESSED.includes(e))) return { glb, rebuilt: null };
  try {
    await MeshoptEncoder.ready;
    const io = new WebIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
    const doc = await io.readBinary(new Uint8Array(glb));
    const rebuilt = rebuild(doc);
    // Shared meshes are merged below, so keep each part's own name on its node first.
    for (const n of doc.getRoot().listNodes()) if (!n.getName() && n.getMesh()) n.setName(n.getMesh()!.getName());
    await doc.transform(dedup(), prune(), weld(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
    const small = await io.writeBinary(doc);
    return rebuilt || small.byteLength < glb.byteLength ? { glb: small.slice().buffer as ArrayBuffer, rebuilt } : { glb, rebuilt };
  } catch (e) {
    console.warn('Keeping the original file, it could not be compressed:', e);
    return { glb, rebuilt: null };
  }
}

self.onmessage = async (e: MessageEvent<{ data: ArrayBuffer; step: boolean }>) => {
  try {
    const { data, step } = e.data;
    const done = await shrink(step ? await stepToGlb(data) : data);
    self.postMessage(done, { transfer: [done.glb] });
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
};
