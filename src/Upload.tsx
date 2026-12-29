import { useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { suggestMode } from './explode.ts';
import { loadModel, stepToGlb } from './model.ts';
import { Modal } from './Modal.tsx';
import { buildRows } from './parts.ts';
import { SYSTEMS, type Axis, type Row } from './types.ts';
import { Viewer } from './viewer.ts';

interface Ready { glb: ArrayBuffer; rows: Row[]; pieces: number; up: Axis; title: string }

// crypto.randomUUID only exists on https and localhost; shops may run this on a plain local network.
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export function Upload({ first, machines, onClose }: { first?: File; machines: string[]; onClose(): void }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [over, setOver] = useState(false);
  const [ready, setReady] = useState<Ready | null>(null);
  const abort = useRef<AbortController | null>(null);

  const open = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    const step = /\.(step|stp)$/i.test(file.name);
    if (!step && !/\.glb$/i.test(file.name)) {
      setError('Choose a .step, .stp or .glb file. If you have a .gltf, export it as .glb first.');
      return;
    }
    abort.current?.abort();
    const ctl = (abort.current = new AbortController());
    setBusy(step ? 'Converting the STEP file. Large assemblies can take several minutes.' : 'Reading the model…');
    try {
      let glb = await file.arrayBuffer();
      if (step) glb = await stepToGlb(glb, ctl.signal);
      const model = await loadModel(glb).catch((e) => {
        throw step ? new Error('This STEP file has no solid parts in it. If it only links to separate part files, export the assembly again as one single STEP file.') : e;
      });
      if (ctl.signal.aborted) return;
      setReady({
        glb, rows: buildRows(model.pieces), pieces: model.pieces.length,
        up: step ? 'z' : 'y', title: file.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' '),
      });
    } catch (e) {
      if (ctl.signal.aborted) return;
      setError(step ? (e as Error).message : `This GLB file could not be opened. ${(e as Error).message}`);
    }
    setBusy('');
  };

  useEffect(() => {
    open(first);
    return () => abort.current?.abort();
  }, []);

  return (
    <Modal title="Add assembly" wide onClose={onClose}>
      {ready ? <Details ready={ready} machines={machines} /> : busy ? (
        <div className="drop"><progress /><p role="status">{busy}</p></div>
      ) : (
        <label className={`drop ${over ? 'over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); open(e.dataTransfer.files[0]); }}>
          <strong>Choose a STEP or GLB file</strong>
          <span className="muted">or drop it here</span>
          <input type="file" accept=".step,.stp,.glb" onChange={(e) => open(e.target.files?.[0])} />
        </label>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </Modal>
  );
}

function Details({ ready, machines }: { ready: Ready; machines: string[] }) {
  const stage = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const [up, setUp] = useState<Axis>(ready.up);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const v = (viewer.current = new Viewer(stage.current!));
    v.setState({ scope: null, hidden: new Set(), selected: null, look: 'place', mode: 'radial', oneByOne: false, balloons: false, spin: false });
    let live = true;
    loadModel(ready.glb).then((m) => live && v.setModel(m, ready.rows, up), (e) => live && setError(e.message));
    return () => { live = false; v.dispose(); };
  }, [ready, up]);

  const save = async (form: FormData) => {
    setSaving(true);
    setError('');
    const field = (k: string) => String(form.get(k) ?? '').trim();
    try {
      const v = viewer.current!;
      const id = newId();
      await api.create({
        id, title: field('title'), machine: field('machine'), system: field('system'),
        up, explode: suggestMode(v.boxes()), rows: ready.rows,
      }, ready.glb, await v.picture());
      location.hash = `#/a/${id}`;
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  return (
    <form className="details" onSubmit={(e) => { e.preventDefault(); save(new FormData(e.currentTarget)); }}>
      <div>
        <div className="stage preview" ref={stage} />
        <p className="muted">Drag to turn the model. This view becomes the cover picture.</p>
      </div>
      <div>
        <p><strong>{ready.rows.length}</strong> different parts, <strong>{ready.pieces}</strong> pieces in total.</p>
        {ready.pieces === 1 && (
          <p className="warn">This file is a single solid, so it cannot be exploded. Export the assembly from your CAD program with its parts kept separate.</p>
        )}
        <label className="field">Assembly name<input name="title" defaultValue={ready.title} required maxLength={200} /></label>
        <label className="field">Tractor model<input name="machine" list="machines" maxLength={200} /></label>
        <datalist id="machines">{machines.map((m) => <option key={m} value={m} />)}</datalist>
        <label className="field">System
          <select name="system" defaultValue=""><option value="">Not set</option>{SYSTEMS.map((s) => <option key={s}>{s}</option>)}</select>
        </label>
        <label className="field">Top of the model
          <select value={up} onChange={(e) => setUp(e.target.value as Axis)}>
            <option value="y">Y axis points up</option>
            <option value="z">Z axis points up</option>
            <option value="x">X axis points up</option>
          </select>
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions"><button className="primary" disabled={saving}>{saving ? 'Saving…' : 'Save to catalogue'}</button></div>
      </div>
    </form>
  );
}
