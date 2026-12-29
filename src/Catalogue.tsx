import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from './api.ts';
import type { Summary } from './types.ts';
import { Upload } from './Upload.tsx';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const unique = (v: string[]) => [...new Set(v.filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

export function Catalogue({ canEdit, account }: { canEdit: boolean; account: ReactNode }) {
  const [list, setList] = useState<Summary[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [machine, setMachine] = useState('');
  const [system, setSystem] = useState('');
  const [upload, setUpload] = useState<{ file?: File } | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);

  useEffect(() => {
    document.title = 'Tractor spare parts catalogue';
    api.list().then(setList, (e) => setError(e.message));
  }, []);

  const q = query.trim().toLowerCase();
  const shown = useMemo(() => (list ?? [])
    .filter((a) => (!machine || a.machine === machine) && (!system || a.system === system))
    .map((a) => ({ a, hits: q ? a.parts.filter((p) => `${p.partNo} ${p.name}`.toLowerCase().includes(q)) : [] }))
    .filter(({ a, hits }) => !q || hits.length || `${a.title} ${a.machine} ${a.system}`.toLowerCase().includes(q)),
  [list, q, machine, system]);

  const sample = async () => {
    setLoadingSample(true);
    try {
      const res = await fetch('/sample/front-hub.glb');
      if (!res.ok) throw new Error('The sample file is missing from this installation.');
      setUpload({ file: new File([await res.blob()], 'Front wheel hub.glb') });
    } catch (e) {
      setError((e as Error).message);
    }
    setLoadingSample(false);
  };

  return (
    <div className="catalogue">
      <header className="top">
        <h1>Tractor spare parts</h1>
        <div className="spacer" />
        {account}
        {canEdit && <button className="primary" onClick={() => setUpload({})}>Add assembly</button>}
      </header>

      {!!list?.length && (
        <div className="finder">
          <label className="search">
            <span>Part number or name</span>
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <Choice label="Tractor" all="All tractors" value={machine} set={setMachine} options={unique(list.map((a) => a.machine))} />
          <Choice label="System" all="All systems" value={system} set={setSystem} options={unique(list.map((a) => a.system))} />
        </div>
      )}

      {error && <p className="error" role="alert">{error}</p>}
      {!list && !error && <p className="muted">Loading the catalogue…</p>}

      {list?.length === 0 && (
        <section className="empty">
          <h2>No assemblies yet</h2>
          {canEdit ? (
            <>
              <p>Add a STEP or GLB file of an assembly. You get a 3D exploded view and a numbered parts list from it.</p>
              <div className="actions start">
                <button className="primary" onClick={() => setUpload({})}>Add assembly</button>
                <button onClick={sample} disabled={loadingSample}>Try the sample wheel hub</button>
              </div>
            </>
          ) : <p>Staff can sign in to add the first one.</p>}
        </section>
      )}

      {!!list?.length && !shown.length && <p className="muted">No part or assembly matches. Check the number, or clear the filters.</p>}

      <ul className="cards">
        {shown.map(({ a, hits }) => (
          <li key={a.id} className="card">
            <a className="cover" href={`#/a/${a.id}`}>
              <img src={api.cover(a)} alt="" loading="lazy" />
              <strong>{a.title}</strong>
            </a>
            <p className="muted">{[a.machine, a.system].filter(Boolean).join(', ')}</p>
            {hits.length ? (
              <ul className="hits">
                {hits.slice(0, 4).map((p) => (
                  <li key={p.id}><a href={`#/a/${a.id}/${p.id}`}>
                    {p.partNo && <span className="no">{p.partNo}</span>} {p.name !== p.partNo && p.name}
                  </a></li>
                ))}
                {hits.length > 4 && <li className="muted">and {hits.length - 4} more</li>}
              </ul>
            ) : <p className="muted">{plural(a.parts.length, 'part')}, {plural(a.pieces, 'piece')}</p>}
          </li>
        ))}
      </ul>

      {upload && <Upload first={upload.file} machines={unique((list ?? []).map((a) => a.machine))} onClose={() => setUpload(null)} />}
    </div>
  );
}

function Choice(p: { label: string; all: string; value: string; set(v: string): void; options: string[] }) {
  if (!p.options.length) return null;
  return (
    <label>
      <span>{p.label}</span>
      <select value={p.value} onChange={(e) => p.set(e.target.value)}>
        <option value="">{p.all}</option>
        {p.options.map((o) => <option key={o}>{o}</option>)}
      </select>
    </label>
  );
}
