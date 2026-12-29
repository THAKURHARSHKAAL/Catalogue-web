// The 3D view: draws the model, moves pieces for the exploded view, and places the balloon numbers.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { explodeOffsets, footprint, progress, removalOrder, type Boxed } from './explode.ts';
import { upMatrix, type Model } from './model.ts';
import type { Axis, ExplodeMode, Row } from './types.ts';

const ACCENT = '#c8381c';
const EDGE = '#26323d';
const EDGE_LIMIT = 800_000; // outlines are skipped on very heavy models
const FOOTPRINT_LIMIT = 600; // above this many pieces, comparing every pair takes too long
const SVG = 'http://www.w3.org/2000/svg';

export type Look = 'place' | 'through' | 'alone';

export interface ViewState {
  /** Pieces in the chosen sub-assembly, or null for everything. */
  scope: Set<number> | null;
  hidden: Set<number>;
  selected: number | null;
  look: Look;
  mode: ExplodeMode;
  oneByOne: boolean;
  balloons: boolean;
  spin: boolean;
}

interface Item {
  node: number;
  row: number;
  home: THREE.Box3;
  holder: THREE.Group;
  meshes: { mesh: THREE.Mesh; base: THREE.Material | THREE.Material[]; edges?: THREE.LineSegments }[];
  offset: THREE.Vector3;
  step: number;
  /** Sits far away from everything else, usually a slip in the CAD file. */
  stray: boolean;
}

interface Balloon { row: number; g: SVGGElement; line: SVGLineElement; dot: SVGCircleElement; x: number; y: number; placed: boolean }

export interface ViewerEvents {
  onPick?(row: number | null): void;
  onHover?(row: number | null): void;
  /** Slider position, whether it is playing, and the row that is moving right now. */
  onExplode?(t: number, playing: boolean, row: number | null): void;
}

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export class Viewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(28, 1, 0.01, 1000);
  private controls: OrbitControls;
  private env: THREE.Texture;
  private svg: SVGSVGElement;
  private items: Item[] = [];
  private balloons: Balloon[] = [];
  private edgeCache = new Map<THREE.BufferGeometry, THREE.EdgesGeometry>();
  private state: ViewState = {
    scope: null, hidden: new Set(), selected: null, look: 'place',
    mode: 'radial', oneByOne: false, balloons: true, spin: false,
  };
  private steps = 1;
  private rowAt: number[] = [];
  private t = 0;
  private play: { to: number; speed: number } | null = null;
  private tween: { from: [THREE.Vector3, THREE.Vector3]; to: [THREE.Vector3, THREE.Vector3]; start: number } | null = null;
  private hover: number | null = null;
  private dirty = true;
  private raf = 0;
  private last = 0;
  /** Average time per picture while moving; when it is too long, detail is dropped until things stop. */
  private pace = 16;
  private drew = false;
  private rough = false;
  private still = 0;
  private aim: PointerEvent | null = null;
  private resizer: ResizeObserver;
  private lit = new THREE.MeshStandardMaterial({ color: ACCENT, roughness: 0.5, metalness: 0.05, side: THREE.DoubleSide });
  private ghost = new THREE.MeshBasicMaterial({ color: '#7d8b98', transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide });
  private edgeMat = new THREE.LineBasicMaterial({ color: EDGE, transparent: true, opacity: 0.55 });
  private ghostEdge = new THREE.LineBasicMaterial({ color: EDGE, transparent: true, opacity: 0.1, depthWrite: false });
  private el: HTMLElement;
  private events: ViewerEvents;

  constructor(el: HTMLElement, events: ViewerEvents = {}) {
    this.el = el;
    this.events = events;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    el.append(this.renderer.domElement);
    this.svg = document.createElementNS(SVG, 'svg');
    this.svg.classList.add('balloons');
    this.svg.setAttribute('aria-hidden', 'true'); // the parts list says the same thing in text
    el.append(this.svg);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.scene.environment = this.env;
    this.scene.environmentIntensity = 0.75;
    const sun = new THREE.DirectionalLight('#ffffff', 1.6);
    sun.position.set(2, 4, 3);
    this.scene.add(sun);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.zoomToCursor = true;
    this.controls.addEventListener('change', () => (this.dirty = true));
    this.controls.addEventListener('start', () => (this.tween = null));

    this.pointer();
    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(el);
    this.resize();
    this.raf = requestAnimationFrame(this.frame);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.resizer.disconnect();
    this.controls.dispose();
    this.clear();
    for (const m of [this.lit, this.ghost, this.edgeMat, this.ghostEdge]) m.dispose();
    this.env.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.svg.remove();
  }

  private clear() {
    for (const i of this.items) {
      this.scene.remove(i.holder);
      for (const m of i.meshes) {
        m.mesh.geometry.dispose();
        for (const mat of [m.base].flat()) {
          for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
          mat.dispose();
        }
      }
    }
    this.edgeCache.forEach((g) => g.dispose());
    this.edgeCache.clear();
    this.items = [];
  }

  /** Show a model. The Model's meshes belong to this viewer afterwards. */
  setModel(model: Model, rows: Row[], up: Axis) {
    this.clear();
    const rowOf = new Map(rows.flatMap((r) => r.nodes.map((n) => [n, r.id] as const)));
    this.triangles = model.pieces.reduce((n, p) => n + p.triangles, 0);
    const outlines = this.triangles < EDGE_LIMIT;
    const turn = upMatrix(up);
    const glue = new Set(rows.filter((r) => r.glue).map((r) => r.id));
    const joined = new Map<number, Item>();
    for (const p of model.pieces) {
      const row = rowOf.get(p.node);
      if (row === undefined) continue;
      const known = joined.get(row);
      const holder = known?.holder ?? new THREE.Group();
      const home = known?.home ?? new THREE.Box3();
      const meshes: Item['meshes'] = known?.meshes ?? [];
      for (const { mesh: src, matrix } of p.meshes) {
        const mesh = new THREE.Mesh(src.geometry, src.material);
        mesh.matrixAutoUpdate = false;
        mesh.matrix.multiplyMatrices(turn, matrix);
        holder.add(mesh);
        src.geometry.computeBoundingBox();
        home.union(new THREE.Box3().setFromBufferAttribute(src.geometry.getAttribute('position') as THREE.BufferAttribute).applyMatrix4(mesh.matrix));
        let edges: THREE.LineSegments | undefined;
        if (outlines) {
          let g = this.edgeCache.get(src.geometry);
          if (!g) this.edgeCache.set(src.geometry, (g = new THREE.EdgesGeometry(src.geometry, 28)));
          edges = new THREE.LineSegments(g, this.edgeMat);
          edges.matrixAutoUpdate = false;
          edges.matrix.copy(mesh.matrix);
          edges.raycast = () => {};
          holder.add(edges);
        }
        // Push faces back a hair so outlines are not eaten by the surface.
        for (const m of [src.material].flat()) {
          m.polygonOffset = true;
          m.polygonOffsetFactor = m.polygonOffsetUnits = 1;
        }
        meshes.push({ mesh, base: src.material, edges });
      }
      if (known) continue;
      this.scene.add(holder);
      const item: Item = { node: p.node, row, home, holder, meshes, offset: new THREE.Vector3(), step: 0, stray: false };
      this.items.push(item);
      if (glue.has(row)) joined.set(row, item);
    }
    this.lit.polygonOffset = true;
    this.lit.polygonOffsetFactor = this.lit.polygonOffsetUnits = 1;
    this.edgeMat.opacity = this.triangles > 200_000 ? 0.3 : 0.55;
    this.markStrays();
    this.makeBalloons(rows);
    this.plan();
    this.apply();
    this.fit(false);
  }

  setState(next: ViewState) {
    const prev = this.state;
    this.state = next;
    const replan = prev.scope !== next.scope || prev.mode !== next.mode;
    if (replan) this.plan();
    this.apply();
    const alone = (s: ViewState) => (s.look === 'alone' && s.selected !== null ? s.selected : null);
    if (replan || alone(prev) !== alone(next)) this.fit(true);
    if (prev.oneByOne !== next.oneByOne && this.t > 0 && this.t < 1) this.dirty = true;
    this.controls.autoRotate = next.spin && !calm();
    this.controls.autoRotateSpeed = 1.6;
  }

  /** Boxes in assembled position, for choosing a default explode direction. */
  boxes(): Boxed[] {
    return this.items.filter((i) => !i.stray).map((i) => ({ row: i.row, box: i.home }));
  }

  setExplode(t: number) {
    this.play = null;
    this.moveTo(t);
    this.report();
  }

  playTo(to: number) {
    const span = this.state.oneByOne ? Math.min(40, Math.max(2.5, this.steps * 0.7)) : 2;
    if (calm() && !this.state.oneByOne) return this.setExplode(to);
    this.play = { to, speed: 1 / span };
    this.report();
  }

  pause() {
    this.play = null;
    this.report();
  }

  private report() {
    let row: number | null = null;
    if (this.play && this.state.oneByOne && this.steps > 1) {
      const step = Math.round(this.t * (this.steps - 1 + 1.5) - 0.75);
      row = this.rowAt[Math.min(this.steps - 1, Math.max(0, step))] ?? null;
    }
    this.events.onExplode?.(this.t, !!this.play, row);
  }

  private inScope(i: Item) {
    return !this.state.scope || this.state.scope.has(i.node);
  }

  /** Decide where each piece goes. Only depends on the scope and the direction. */
  private plan() {
    const active = this.items.filter((i) => this.inScope(i) && !i.stray);
    if (!active.length) return;
    const { mode } = this.state;
    const size = active.reduce((b, i) => b.union(i.home), new THREE.Box3()).getSize(new THREE.Vector3()).length();
    const boxed = active.map((i) => ({
      row: i.row,
      box: i.home,
      foot: mode !== 'radial' && active.length <= FOOTPRINT_LIMIT
        ? footprint(i.meshes.map(({ mesh }) => ({ geometry: mesh.geometry, matrix: mesh.matrix })), mode, size / 250)
        : undefined,
    }));
    const offsets = explodeOffsets(boxed, mode);
    const order = removalOrder(boxed, offsets);
    this.steps = order.steps;
    this.rowAt = order.rowAt;
    active.forEach((item, i) => {
      item.offset.copy(offsets[i]);
      item.step = order.step[i];
    });
  }

  private apply() {
    const { hidden, selected, look, oneByOne } = this.state;
    let shownAlone = false;
    for (const i of this.items) {
      const isSel = i.row === selected;
      const k = oneByOne ? progress(this.t, i.step, this.steps) : progress(this.t, 0, 1);
      i.holder.position.copy(i.offset).multiplyScalar(k);
      let visible = this.inScope(i) && (!hidden.has(i.row) || isSel);
      if (selected !== null && look === 'alone') {
        visible = isSel && this.inScope(i) && !shownAlone; // one piece is enough, however many are fitted
        shownAlone ||= visible;
      }
      i.holder.visible = visible;
      const faded = selected !== null && look === 'through' && !isSel;
      const marked = (isSel && look !== 'alone') || (i.row === this.hover && !faded);
      for (const m of i.meshes) {
        m.mesh.material = faded ? this.ghost : marked ? this.lit : m.base;
        if (m.edges) m.edges.material = faded ? this.ghostEdge : this.edgeMat;
      }
    }
    this.dirty = true;
  }

  /** Move the slider and keep the same relative zoom as the model grows or shrinks. */
  private moveTo(t: number) {
    this.finishTween();
    const before = this.bounds();
    const d0 = this.fitDistance(before);
    this.t = Math.min(1, Math.max(0, t));
    this.apply();
    const after = this.bounds();
    const ratio = this.fitDistance(after) / d0;
    if (!Number.isFinite(ratio)) return;
    const shift = after.getCenter(new THREE.Vector3()).sub(before.getCenter(new THREE.Vector3()));
    const arm = this.camera.position.clone().sub(this.controls.target).multiplyScalar(ratio);
    this.controls.target.add(shift);
    this.camera.position.copy(this.controls.target).add(arm);
    this.clip();
  }

  /** A few parts far from the rest must not make everything else tiny, so they do not count for zoom. */
  private markStrays() {
    if (this.items.length < 20) return;
    const c = this.items.map((i) => i.home.getCenter(new THREE.Vector3()));
    const middle = (k: 'x' | 'y' | 'z') => c.map((p) => p[k]).sort((a, b) => a - b)[c.length >> 1];
    const mid = new THREE.Vector3(middle('x'), middle('y'), middle('z'));
    const dist = c.map((p) => p.distanceTo(mid));
    const usual = [...dist].sort((a, b) => a - b)[Math.floor((c.length - 1) * 0.95)];
    const half = (i: Item) => i.home.getSize(new THREE.Vector3()).length() / 2;
    this.items.forEach((i, n) => (i.stray = dist[n] - half(i) > usual * 1.35));
  }

  /** The visible pieces that decide the zoom. */
  private framed() {
    const seen = this.items.filter((i) => i.holder.visible);
    const main = seen.filter((i) => !i.stray);
    return main.length ? main : seen;
  }

  private bounds() {
    const b = new THREE.Box3();
    const tmp = new THREE.Box3();
    for (const i of this.framed()) b.union(tmp.copy(i.home).translate(i.holder.position));
    return b;
  }

  /** Distance at which every visible piece is inside the picture, from the current angle. */
  private fitDistance(b: THREE.Box3) {
    if (b.isEmpty()) return 1;
    const c = b.getCenter(new THREE.Vector3());
    this.camera.updateMatrixWorld();
    const q = this.camera.quaternion.clone().invert();
    const tanV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 0.86;
    const tanH = tanV * this.camera.aspect;
    let d = 1e-6;
    const p = new THREE.Vector3();
    for (const { holder, home } of this.framed()) {
      for (let n = 0; n < 8; n++) {
        p.set(n & 1 ? home.max.x : home.min.x, n & 2 ? home.max.y : home.min.y, n & 4 ? home.max.z : home.min.z)
          .add(holder.position).sub(c).applyQuaternion(q);
        d = Math.max(d, p.z + Math.abs(p.x) / tanH, p.z + Math.abs(p.y) / tanV);
      }
    }
    return d;
  }

  private clip() {
    const b = this.bounds();
    const r = b.isEmpty() ? 1 : b.getSize(new THREE.Vector3()).length();
    const d = this.camera.position.distanceTo(b.isEmpty() ? this.controls.target : b.getCenter(new THREE.Vector3()));
    this.camera.near = Math.max(r / 500, d - r);
    this.camera.far = d + r * 8; // room for stray parts far behind
    this.controls.minDistance = r / 50;
    this.controls.maxDistance = r * 12;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  /** Bring what is showing into view. Without `keepAngle`, return to the standard angle. */
  fit(keepAngle: boolean) {
    this.finishTween();
    const b = this.bounds();
    if (b.isEmpty()) return;
    const target = b.getCenter(new THREE.Vector3());
    const from: [THREE.Vector3, THREE.Vector3] = [this.camera.position.clone(), this.controls.target.clone()];
    const dir = keepAngle ? from[0].clone().sub(from[1]).normalize() : new THREE.Vector3(0.75, 0.5, 1).normalize();
    this.camera.position.copy(target).add(dir);
    this.camera.lookAt(target);
    const position = target.clone().addScaledVector(dir, this.fitDistance(b));
    if (keepAngle && !calm()) {
      this.camera.position.copy(from[0]);
      this.camera.lookAt(from[1]);
      this.tween = { from, to: [position, target], start: performance.now() };
    } else {
      this.camera.position.copy(position);
      this.controls.target.copy(target);
      this.controls.update();
    }
    this.clip();
  }

  private finishTween() {
    if (!this.tween) return;
    this.camera.position.copy(this.tween.to[0]);
    this.controls.target.copy(this.tween.to[1]);
    this.camera.lookAt(this.tween.to[1]);
    this.tween = null;
  }

  private resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    const before = this.fitDistance(this.bounds());
    this.camera.aspect = w / h;
    const ratio = this.fitDistance(this.bounds()) / before;
    this.camera.position.sub(this.controls.target).multiplyScalar(ratio).add(this.controls.target);
    this.clip();
  }

  private pointer() {
    const el = this.renderer.domElement;
    const ray = new THREE.Raycaster();
    const hit = (e: PointerEvent): number | null => {
      const r = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), this.camera);
      const solid = this.items.filter((i) => i.holder.visible && !(this.state.look === 'through' && this.state.selected !== null && i.row !== this.state.selected));
      const first = ray.intersectObjects(solid.map((i) => i.holder), true)[0];
      return first ? solid.find((i) => i.holder === first.object.parent)!.row : null;
    };
    let down: [number, number] | null = null;
    el.addEventListener('pointerdown', (e) => (down = [e.clientX, e.clientY]));
    el.addEventListener('pointerup', (e) => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) this.events.onPick?.(hit(e));
      down = null;
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || e.buttons || this.play) return;
      this.aim = e;
    });
    el.addEventListener('pointerleave', () => {
      this.aim = null;
      this.events.onHover?.(null);
    });
    // At most one look-up per picture, and none on models where each one would cause a stutter.
    this.point = () => {
      const e = this.aim;
      this.aim = null;
      if (!e || this.triangles > EDGE_LIMIT) return;
      const row = hit(e);
      el.style.cursor = row === null ? '' : 'pointer';
      if (row !== this.hover) this.events.onHover?.(row);
    };
  }
  private point = () => {};
  private triangles = 0;

  private setRough(on: boolean) {
    this.rough = on;
    this.edgeMat.visible = this.ghostEdge.visible = !on;
    this.renderer.setPixelRatio(on ? Math.min(1, devicePixelRatio) : Math.min(devicePixelRatio, 2));
    this.dirty = true;
  }

  setHover(row: number | null) {
    if (row === this.hover) return;
    this.hover = row;
    this.apply();
  }

  private makeBalloons(rows: Row[]) {
    this.svg.replaceChildren();
    this.balloons = rows.map((r, n) => {
      const g = document.createElementNS(SVG, 'g');
      const line = document.createElementNS(SVG, 'line');
      const dot = document.createElementNS(SVG, 'circle');
      dot.setAttribute('r', '2.5');
      const c = document.createElementNS(SVG, 'circle');
      c.setAttribute('r', '13');
      c.classList.add('ring');
      const text = document.createElementNS(SVG, 'text');
      text.textContent = String(n + 1);
      const tag = document.createElementNS(SVG, 'g');
      tag.classList.add('tag');
      tag.append(c, text);
      tag.addEventListener('click', () => this.events.onPick?.(r.id));
      tag.addEventListener('pointerenter', () => this.events.onHover?.(r.id));
      tag.addEventListener('pointerleave', () => this.events.onHover?.(null));
      g.append(line, dot, tag);
      this.svg.append(g);
      return { row: r.id, g, line, dot, x: 0, y: 0, placed: false };
    });
  }

  private placeBalloons() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    const { selected, balloons, look } = this.state;
    const first = new Map<number, Item>();
    for (const i of this.items) if (i.holder.visible && !first.has(i.row)) first.set(i.row, i);
    const mid = this.bounds();
    const c = mid.getCenter(new THREE.Vector3()).project(this.camera);
    const cx = ((c.x + 1) / 2) * w, cy = ((1 - c.y) / 2) * h;

    const live: { b: Balloon; ax: number; ay: number; x: number; y: number }[] = [];
    for (const b of this.balloons) {
      const item = first.get(b.row);
      const wanted = b.row === selected || b.row === this.hover || (balloons && !(look === 'through' && selected !== null));
      const p = item?.home.getCenter(new THREE.Vector3()).add(item.holder.position).project(this.camera);
      const show = !!p && wanted && p.z < 1 && Math.abs(p.x) < 1.05 && Math.abs(p.y) < 1.05;
      b.g.style.display = show ? '' : 'none';
      if (!show) { b.placed = false; continue; }
      const ax = ((p.x + 1) / 2) * w, ay = ((1 - p.y) / 2) * h;
      let dx = ax - cx, dy = ay - cy;
      if (Math.hypot(dx, dy) < 4) { dx = 0; dy = -1; }
      // Lean upward so numbers on a long row of parts sit above or below it, not on the next part.
      dy += (dy >= 0 && this.balloons.indexOf(b) % 2 ? 1 : -1) * Math.abs(dx) * 1.6;
      const len = Math.hypot(dx, dy);
      const reach = Math.min(w, h) * 0.13 + 14;
      live.push({ b, ax, ay, x: ax + (dx / len) * reach, y: ay + (dy / len) * reach });
    }
    // Nudge overlapping numbers apart.
    if (live.length <= 150)
      for (let pass = 0; pass < 14; pass++) {
        for (let i = 0; i < live.length; i++)
          for (let j = i + 1; j < live.length; j++) {
            const p = live[i], q = live[j];
            let dx = q.x - p.x, dy = q.y - p.y;
            const d = Math.hypot(dx, dy);
            if (d >= 31) continue;
            if (d < 0.01) { dx = 1; dy = 0; }
            const push = (31 - d) / 2 / (d || 1);
            p.x -= dx * push; p.y -= dy * push;
            q.x += dx * push; q.y += dy * push;
          }
        for (const l of live) {
          l.x = Math.min(w - 18, Math.max(18, l.x));
          l.y = Math.min(h - 18, Math.max(18, l.y));
        }
      }
    let settling = false;
    for (const l of live) {
      const { b } = l;
      if (b.placed && !calm()) {
        b.x += (l.x - b.x) * 0.3;
        b.y += (l.y - b.y) * 0.3;
        if (Math.hypot(l.x - b.x, l.y - b.y) > 0.5) settling = true;
      } else { b.x = l.x; b.y = l.y; }
      b.placed = true;
      b.line.setAttribute('x1', String(l.ax));
      b.line.setAttribute('y1', String(l.ay));
      b.line.setAttribute('x2', String(b.x));
      b.line.setAttribute('y2', String(b.y));
      b.dot.setAttribute('cx', String(l.ax));
      b.dot.setAttribute('cy', String(l.ay));
      b.g.lastElementChild!.setAttribute('transform', `translate(${b.x} ${b.y})`);
      b.g.classList.toggle('on', b.row === selected || b.row === this.hover);
    }
    return settling;
  }

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (this.play) {
      const { to, speed } = this.play;
      const step = speed * dt;
      const done = Math.abs(to - this.t) <= step;
      this.moveTo(done ? to : this.t + Math.sign(to - this.t) * step);
      if (done) this.play = null;
      this.report();
    }
    if (this.tween) {
      const k = Math.min(1, Math.max(0, (now - this.tween.start) / 450));
      const s = 1 - (1 - k) ** 3;
      this.camera.position.lerpVectors(this.tween.from[0], this.tween.to[0], s);
      this.controls.target.lerpVectors(this.tween.from[1], this.tween.to[1], s);
      this.camera.lookAt(this.controls.target);
      if (k === 1) this.tween = null;
      this.clip();
    } else this.controls.update(dt);
    this.point();
    if (!this.dirty) {
      this.drew = false;
      if (this.rough && now - this.still > 200) this.setRough(false);
      return;
    }
    if (this.drew) {
      this.pace += (dt * 1000 - this.pace) * 0.15;
      if (!this.rough && this.pace > 32) this.setRough(true);
    } else this.pace = 16;
    this.drew = true;
    this.still = now;
    this.dirty = false;
    this.renderer.render(this.scene, this.camera);
    if (this.placeBalloons()) this.dirty = true;
  };

  /** A picture of the current view, for the catalogue page. */
  async picture(width = 640, height = 480): Promise<Blob> {
    this.finishTween();
    if (this.rough) this.setRough(false);
    const { aspect } = this.camera;
    const back = this.camera.position.clone();
    const before = this.fitDistance(this.bounds());
    this.camera.aspect = width / height;
    const ratio = this.fitDistance(this.bounds()) / before;
    this.camera.position.sub(this.controls.target).multiplyScalar(ratio).add(this.controls.target);
    this.clip();
    const pr = this.renderer.getPixelRatio();
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    this.renderer.render(this.scene, this.camera);
    const blob = new Promise<Blob>((ok, no) =>
      this.renderer.domElement.toBlob((b) => (b ? ok(b) : no(new Error('Could not take the cover picture.'))), 'image/png'));
    this.camera.aspect = aspect;
    this.camera.position.copy(back);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(this.el.clientWidth, this.el.clientHeight);
    this.clip();
    return blob;
  }
}
