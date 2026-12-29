import { useEffect, useRef, useState } from 'react';
import { api, newId } from './api.ts';
import { plural } from './Browse.tsx';
import { suggestMode } from './explode.ts';
import { loadModel, prepare } from './model.ts';
import { Modal } from './Modal.tsx';
import { buildRows } from './parts.ts';
import type { Rebuilt } from './rebuild.ts';
import type { Aggregate, Axis, Row, Tractor } from './types.ts';
import { Viewer } from './viewer.ts';

interface Ready { glb: ArrayBuffer; rows: Row[]; pieces: number; title: string; before: number; rebuilt: Rebuilt | null }

const mb = (n: number) => n < 1e6 ? `${Math.ceil(n / 1e3)} KB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
const isStep = (name: string) => /\.(step|stp)$/i.test(name);

/** Takes one or many files and walks through them one at a time. */
export function Upload({ tractor, aggregate, onSaved, onClose }: {
  tractor: Tractor; aggregate: Aggregate; onSaved(): Promise<void>; onClose(): void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [at, setAt] = useState(0);
  const [ready, setReady] = useState<Ready | null>(null);
  const [up, setUp] = useState<Axis | null>(null); // kept from file to file; one CAD program means one direction
  const [error, setError] = useState('');
  const [over, setOver] = useState(false);
  const file = files[at];

  const choose = (list: FileList | File[] | null) => {
    const all = [...(list ?? [])];
    const good = all.filter((f) => /\.(glb|step|stp)$/i.test(f.name));
    setError(good.length < all.length ? 'Only .glb, .step and .stp files can be used. The others were left out.' : '');
    setFiles(good);
    setAt(0);
  };

  useEffect(() => {
    if (!file) return;
    const ctl = new AbortController();
    setReady(null);
    (async () => {
      const step = isStep(file.name);
      try {
        const { glb, rebuilt } = await prepare(await file.arrayBuffer(), step, ctl.signal);
        const model = await loadModel(glb).catch((e) => {
          throw step ? new Error('This STEP file has no solid parts in it. If it only links to separate part files, export the assembly again as one single STEP file.') : e;
        });
        if (ctl.signal.aborted) return;
        setUp((u) => u ?? (step ? 'z' : 'y'));
        setReady({
          glb, rows: buildRows(model.pieces), pieces: model.pieces.length, before: file.size, rebuilt,
          title: file.name.replace(/^(\w+[-_])?ImageToStl\.com[-_ ]*/i, '').replace(/(\.(glb|step|stp|sldasm|asm|prt))+$/i, '').replace(/_+/g, ' ').trim(),
        });
      } catch (e) {
        if (!ctl.signal.aborted) setError(`${file.name} could not be opened. ${(e as Error).message}`);
      }
    })();
    return () => ctl.abort();
  }, [file]);

  const next = () => {
    setError('');
    if (at + 1 < files.length) setAt(at + 1);
    else onClose();
  };
  const more = at + 1 < files.length;

  return (
    <Modal title={`Upload to ${tractor.name}, ${aggregate.name}`} wide onClose={onClose}>
      {!file ? (
        <label className={`drop ${over ? 'over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); choose(e.dataTransfer.files); }}>
          <strong>Choose GLB files</strong>
          <span className="muted">or drop them here. One file for each assembly. STEP files work too.</span>
          <input type="file" multiple accept=".glb,.step,.stp" onChange={(e) => choose(e.target.files)} />
        </label>
      ) : (
        <>
          {files.length > 1 && <p className="muted">File {at + 1} of {files.length}: {file.name}</p>}
          {ready && up ? (
            <Details key={at} ready={ready} up={up} setUp={setUp} more={more} onSkip={next}
              place={{ modelId: tractor.id, aggregateId: aggregate.id }} onSaved={async () => { await onSaved(); next(); }} />
          ) : !error && (
            <div className="drop still"><progress /><p role="status">{isStep(file.name) ? 'Converting the STEP file. Large ones can take several minutes.' : 'Reading the file and making it lighter for the web…'}</p></div>
          )}
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {!file && !!error && <div className="actions"><button onClick={() => setError('')}>OK</button></div>}
      {file && !ready && error && (
        <div className="actions">
          {more ? <button className="primary" onClick={next}>Skip to the next file</button>
            : <button className="primary" onClick={() => choose([])}>Choose another file</button>}
        </div>
      )}
    </Modal>
  );
}

function Details({ ready, up, setUp, more, place, onSkip, onSaved }: {
  ready: Ready; up: Axis; setUp(a: Axis): void; more: boolean; place: { modelId: string; aggregateId: string };
  onSkip(): void; onSaved(): Promise<void>;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const [shown, setShown] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const v = (viewer.current = new Viewer(stage.current!));
    v.setState({ scope: null, hidden: new Set(), selected: null, look: 'place', mode: 'radial', oneByOne: false, balloons: false, spin: false });
    let live = true;
    setShown(false);
    loadModel(ready.glb).then((m) => {
      if (!live) return;
      v.setModel(m, ready.rows, up);
      setShown(true);
    }, (e) => live && setError(e.message));
    return () => { live = false; v.dispose(); };
  }, [ready, up]);

  const save = async (title: string) => {
    setSaving(true);
    setError('');
    try {
      const v = viewer.current!;
      await api.create({ id: newId(), title, ...place, up, explode: suggestMode(v.boxes()), rows: ready.rows }, ready.glb, await v.picture());
      await onSaved();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  return (
    <form className="details" onSubmit={(e) => { e.preventDefault(); save(String(new FormData(e.currentTarget).get('title'))); }}>
      <div>
        <div className="stage preview" ref={stage} />
        <p className="muted">Drag to turn the model. This view becomes the cover picture.</p>
      </div>
      <div>
        <p><strong>{ready.rows.length}</strong> different parts, <strong>{ready.pieces}</strong> pieces in total.</p>
        <p className="muted">Size on the web: {mb(ready.glb.byteLength)} (your file: {mb(ready.before)})</p>
        {ready.rebuilt && (
          <p className="warn">
            The converter broke this file into {ready.rebuilt.surfaces.toLocaleString('en')} loose surfaces without part names. They were joined back into parts
            {ready.rebuilt.doubles > 0 && `, and ${plural(ready.rebuilt.doubles, 'part')} drawn twice in the same place left out`}.
            Check the result, and fill in names under Edit parts. Uploading the original STEP file keeps its names.
          </p>
        )}
        {ready.pieces === 1 && (
          <p className="warn">This file is one single part, so it cannot be exploded. Convert the assembly again with its parts kept separate.</p>
        )}
        <label className="field">Assembly name<input name="title" defaultValue={ready.title} required maxLength={200} /></label>
        <label className="field">Top of the model
          <select value={up} onChange={(e) => setUp(e.target.value as Axis)}>
            <option value="y">Y axis points up</option>
            <option value="z">Z axis points up</option>
            <option value="x">X axis points up</option>
          </select>
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          {more && <button type="button" disabled={saving} onClick={onSkip}>Skip</button>}
          <button className="primary" disabled={saving || !shown}>{saving ? 'Saving…' : more ? 'Save and next' : 'Save'}</button>
        </div>
      </div>
    </form>
  );
}
