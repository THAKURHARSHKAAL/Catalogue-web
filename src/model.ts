// Loads a GLB and lists the pieces inside. Also hands uploads to the worker that prepares them.
import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { buildGroups, measure, nodeNames, type Group, type Piece } from './parts.ts';
import type { Rebuilt } from './rebuild.ts';
import type { Axis } from './types.ts';

export interface ModelPiece extends Piece {
  meshes: { mesh: THREE.Mesh; matrix: THREE.Matrix4 }[];
}
export interface Model {
  pieces: ModelPiece[];
  groups: Group[];
}

export function prepare(data: ArrayBuffer, step: boolean, signal: AbortSignal): Promise<{ glb: ArrayBuffer; rebuilt: Rebuilt | null }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./prepare.worker.ts', import.meta.url), { type: 'module' });
    const stop = () => worker.terminate();
    signal.addEventListener('abort', () => (stop(), reject(new DOMException('Cancelled', 'AbortError'))));
    worker.onmessage = (e) => {
      stop();
      e.data.glb ? resolve(e.data) : reject(new Error(e.data.error));
    };
    worker.onerror = () => {
      stop();
      reject(new Error('The file could not be processed. It may be too large for this computer’s memory.'));
    };
    worker.postMessage({ data, step }, [data]);
  });
}

const draco = new DRACOLoader();
const loader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);

export async function loadModel(glb: ArrayBuffer): Promise<Model> {
  const gltf = await loader.parseAsync(glb, '');
  const { parser, scene } = gltf;
  scene.updateMatrixWorld(true);
  const ref = (o: THREE.Object3D) => parser.associations.get(o) as { nodes?: number; meshes?: number } | undefined;

  const names = nodeNames(parser.json);
  const pieces: ModelPiece[] = [];
  scene.traverse((o) => {
    const r = ref(o);
    if (r?.nodes === undefined || r.meshes === undefined) return;
    // A piece with several colours arrives as a group of meshes that have no node number of their own.
    const meshes = [o, ...o.children.filter((c) => ref(c)?.nodes === undefined)]
      .filter((m): m is THREE.Mesh => (m as THREE.Mesh).isMesh)
      .map((mesh) => ({ mesh, matrix: mesh.matrixWorld.clone() }));
    if (!meshes.length) return;
    pieces.push({
      node: r.nodes,
      name: names[r.nodes],
      ...measure(meshes.map(({ mesh, matrix }) => ({ geometry: mesh.geometry, matrix }))),
      meshes,
    });
  });
  if (!pieces.length) throw new Error('No solid parts were found in this file.');
  return { pieces, groups: buildGroups(parser.json, new Set(pieces.map((p) => p.node))) };
}

export function upMatrix(up: Axis): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  if (up === 'z') m.makeRotationX(-Math.PI / 2);
  if (up === 'x') m.makeRotationZ(Math.PI / 2);
  return m;
}
