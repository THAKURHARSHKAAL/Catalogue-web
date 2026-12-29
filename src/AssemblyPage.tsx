import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from './api.ts';
import { loadModel } from './model.ts';
import type { Group } from './parts.ts';
import { SYSTEMS, type Assembly, type ExplodeMode, type Row } from './types.ts';
import { Viewer, type Look } from './viewer.ts';

const LOOKS: [Look, string][] = [['place', 'In place'], ['through', 'See through'], ['alone', 'On its own']];
const MODES: [ExplodeMode, string][] = [
  ['radial', 'All directions'], ['x', 'Side to side'], ['y', 'Up and down'], ['z', 'Front to back'],
];

export function AssemblyPage({ id, firstRow, canEdit, account }: { id: string; firstRow: number | null; canEdit: boolean; account: ReactNode }) {
  const [data, setData] = useState<Assembly | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [status, setStatus] = useState('Loading the 3D model…');
  const [error, setError] = useState('');

  const [selected, setSelected] = useState<number | null>(firstRow);
  const [look, setLook] = useState<Look>('place');
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [scopeKey, setScopeKey] = useState('');
  const [mode, setMode] = useState<ExplodeMode>('radial');
  const [oneByOne, setOneByOne] = useState(false);
  const [balloons, setBalloons] = useState(true);
  const [spin, setSpin] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [anim, setAnim] = useState<{ t: number; playing: boolean; row: number | null }>({ t: 0, playing: false, row: null });
  const [filter, setFilter] = useState('');
  const [draft, setDraft] = useState<Assembly | null>(null);

  const stage = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const list = useRef<HTMLOListElement>(null);

  useEffect(() => {
    let live = true;
    let v: Viewer;
    try {
      v = viewer.current = new Viewer(stage.current!, {
        onPick: (r) => setSelected(r),
        onHover: setHover,
        onExplode: (t, playing, row) => setAnim({ t, playing, row }),
      });
    } catch {
      setStatus('');
      setError('This browser cannot show 3D. Turn on hardware acceleration in its settings, or try another browser.');
      return;
    }
    (async () => {
      try {
        const a = await api.get(id);
        if (!live) return;
        document.title = `${a.title} | Tractor spare parts`;
        setData(a);
        setMode(a.explode);
        setBalloons(a.rows.length <= 80);
        const model = await loadModel(await api.model(id));
        if (!live) return;
        v.setModel(model, a.rows, a.up);
        setGroups(model.groups);
        setStatus('');
      } catch (e) {
        if (!live) return;
        setStatus('');
        setError((e as Error).message);
      }
    })();
    return () => { live = false; v.dispose(); };
  }, [id]);

  const scope = useMemo(() => groups.find((g) => String(g.key) === scopeKey)?.nodes ?? null, [groups, scopeKey]);
  useEffect(() => {
    viewer.current?.setState({ scope, hidden, selected, look, mode, oneByOne, balloons, spin });
  }, [scope, hidden, selected, look, mode, oneByOne, balloons, spin]);
  useEffect(() => viewer.current?.setHover(hover), [hover]);

  const shown = draft ?? data;
  const numbered = useMemo(() => (shown?.rows ?? []).map((r, i) => ({
    r, n: i + 1, qty: scope ? r.nodes.filter((x) => scope.has(x)).length : r.nodes.length,
  })), [shown, scope]);
  const q = filter.trim().toLowerCase();
  const visible = numbered.filter(({ r, qty }) => qty && `${r.partNo} ${r.name} ${r.note}`.toLowerCase().includes(q));
  const current = numbered.find(({ r }) => r.id === selected);
  const moving = anim.row === null ? undefined : numbered.find(({ r }) => r.id === anim.row);

  // Bring a part picked in the 3D view into sight in the list, without scrolling the whole page.
  useEffect(() => {
    const box = list.current;
    const li = box?.querySelector<HTMLElement>(`[data-row="${selected}"]`);
    if (!box || !li) return;
    const b = box.getBoundingClientRect(), r = li.getBoundingClientRect();
    if (r.top < b.top || r.bottom > b.bottom) box.scrollTop += r.top - b.top - b.height / 3;
  }, [selected, data]);

  const step = (by: number) => {
    const all = visible.length ? visible : numbered.filter((x) => x.qty);
    const at = all.findIndex(({ r }) => r.id === selected);
    setSelected(all[(at + by + all.length) % all.length].r.id);
  };
  const changeScope = (k: string) => {
    setScopeKey(k);
    const s = groups.find((g) => String(g.key) === k)?.nodes;
    if (s && !shown?.rows.find((r) => r.id === selected)?.nodes.some((n) => s.has(n))) setSelected(null);
  };
  const toggleHidden = (row: number) => setHidden((h) => {
    const next = new Set(h);
    next.delete(row) || next.add(row);
    return next;
  });

  return (
    <div className="page">
      <header className="top">
        <a className="back" href="#/">All assemblies</a>
        <div>
          <h1>{shown?.title}</h1>
          <p className="muted">{[shown?.machine, shown?.system].filter(Boolean).join(', ')}</p>
        </div>
        <div className="spacer" />
        {account}
        {canEdit && data && !draft && <button onClick={() => setDraft(structuredClone(data))}>Edit</button>}
      </header>

      <main className="viewer">
        <div className="stage" ref={stage} onKeyDown={(e) => e.key === 'Escape' && setSelected(null)}>
          {(status || error) && <p className={error ? 'cover-note error' : 'cover-note'} role={error ? 'alert' : 'status'}>{error || status}</p>}
          {!status && !error && <button className="reset" onClick={() => viewer.current?.fit(false)}>Reset view</button>}
          {moving && <p className="caption"><b>{moving.n}</b>{moving.r.name}</p>}
        </div>

        {current && (
          <section className="chosen" aria-label="Selected part">
            <b className="num">{current.n}</b>
            <div className="what">
              <strong>{current.r.name}</strong>
              <span>{current.r.partNo && current.r.partNo !== current.r.name ? `${current.r.partNo}, ` : ''}{current.qty} fitted</span>
              {current.r.note && <span>{current.r.note}</span>}
            </div>
            <div className="seg" role="group" aria-label="How to show this part">
              {LOOKS.map(([k, label]) => <button key={k} aria-pressed={look === k} onClick={() => setLook(k)}>{label}</button>)}
            </div>
            <div className="seg">
              <button onClick={() => step(-1)}>Previous</button>
              <button onClick={() => step(1)}>Next</button>
            </div>
            <button className="quiet" onClick={() => { setSelected(null); setLook('place'); }}>Clear</button>
          </section>
        )}

        <section className="controls" aria-label="View controls">
          <button className="primary play" disabled={!!status || !!error}
            onClick={() => (anim.playing ? viewer.current?.pause() : viewer.current?.playTo(anim.t < 0.5 ? 1 : 0))}>
            {anim.playing ? 'Pause' : anim.t < 0.5 ? 'Take apart' : 'Put together'}
          </button>
          <label className="slide">
            <span>Explode</span>
            <input type="range" min="0" max="100" step="0.1" value={anim.t * 100} aria-valuetext={`${Math.round(anim.t * 100)}%`}
              onChange={(e) => viewer.current?.setExplode(Number(e.target.value) / 100)} />
          </label>
          <label>
            <span>Direction</span>
            <select value={mode} onChange={(e) => setMode(e.target.value as ExplodeMode)}>
              {MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
          <div className="checks">
            <Check label="One by one" on={oneByOne} set={setOneByOne} />
            <Check label="Numbers" on={balloons} set={setBalloons} />
            <Check label="Rotate" on={spin} set={setSpin} />
          </div>
        </section>
      </main>

      <aside className="parts">
        {draft ? (
          <Editor draft={draft} setDraft={setDraft as (a: Assembly) => void} mode={mode}
            onCancel={() => setDraft(null)} onSaved={(a) => { setData(a); setDraft(null); }} />
        ) : (
          <>
            <div className="parts-head">
              <h2>Parts list</h2>
              <input type="search" aria-label="Find in this list" placeholder="Find in this list" value={filter} onChange={(e) => setFilter(e.target.value)} />
              {!!groups.length && (
                <select aria-label="Show" value={scopeKey} onChange={(e) => changeScope(e.target.value)}>
                  <option value="">Whole assembly</option>
                  {groups.map((g) => <option key={g.key} value={g.key}>{'\u2003'.repeat(g.depth)}{g.name} ({g.nodes.size})</option>)}
                </select>
              )}
              {!!hidden.size && <button className="quiet" onClick={() => setHidden(new Set())}>Show {hidden.size} hidden</button>}
            </div>
            <ol className="rows" ref={list}>
              {visible.map(({ r, n, qty }) => (
                <li key={r.id} data-row={r.id}
                  className={`${r.id === selected ? 'sel' : ''} ${r.id === hover || r.id === anim.row ? 'hov' : ''} ${hidden.has(r.id) ? 'off' : ''}`}
                  onPointerEnter={(e) => e.pointerType === 'mouse' && setHover(r.id)} onPointerLeave={() => setHover(null)}>
                  <button className="row" aria-pressed={r.id === selected} onClick={() => setSelected(r.id === selected ? null : r.id)}>
                    <b className="num">{n}</b>
                    <span className="what">
                      <strong>{r.name}</strong>
                      {r.partNo && r.partNo !== r.name && <span className="no">{r.partNo}</span>}
                      {r.note && <span className="muted">{r.note}</span>}
                    </span>
                    <span className="qty" aria-label={`Quantity ${qty}`}>{qty}</span>
                  </button>
                  <button className="quiet hide" aria-label={`${hidden.has(r.id) ? 'Show' : 'Hide'} ${r.name}`} onClick={() => toggleHidden(r.id)}>
                    {hidden.has(r.id) ? 'Show' : 'Hide'}
                  </button>
                </li>
              ))}
            </ol>
            {data && !visible.length && <p className="muted pad">No part in this list matches.</p>}
          </>
        )}
      </aside>
    </div>
  );
}

function Check({ label, on, set }: { label: string; on: boolean; set(v: boolean): void }) {
  return <label className="check"><input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />{label}</label>;
}

function Editor({ draft, setDraft, mode, onCancel, onSaved }: {
  draft: Assembly; setDraft(a: Assembly): void; mode: ExplodeMode; onCancel(): void; onSaved(a: Assembly): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try { await job(); } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  const row = (i: number, change: Partial<Row>) =>
    setDraft({ ...draft, rows: draft.rows.map((r, n) => (n === i ? { ...r, ...change } : r)) });

  return (
    <form className="editor" onSubmit={(e) => { e.preventDefault(); run(async () => onSaved(await api.save({ ...draft, explode: mode }))); }}>
      <div className="parts-head">
        <label className="field">Assembly name<input required maxLength={200} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
        <label className="field">Tractor model<input maxLength={200} value={draft.machine} onChange={(e) => setDraft({ ...draft, machine: e.target.value })} /></label>
        <label className="field">System
          <select value={draft.system} onChange={(e) => setDraft({ ...draft, system: e.target.value })}>
            <option value="">Not set</option>{SYSTEMS.map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
      </div>
      <ol className="rows">
        {draft.rows.map((r, i) => (
          <li key={r.id} className="edit-row">
            <b className="num">{i + 1}</b>
            <div>
              <input aria-label={`Part ${i + 1} name`} placeholder="Name" required maxLength={200} value={r.name} onChange={(e) => row(i, { name: e.target.value })} />
              <input aria-label={`Part ${i + 1} number`} placeholder="Part number" maxLength={80} value={r.partNo} onChange={(e) => row(i, { partNo: e.target.value })} />
              <input aria-label={`Part ${i + 1} note`} placeholder="Note" maxLength={500} value={r.note} onChange={(e) => row(i, { note: e.target.value })} />
            </div>
          </li>
        ))}
      </ol>
      <footer>
        {error && <p className="error" role="alert">{error}</p>}
        <p className="muted">The explode direction you have chosen is saved too.</p>
        <div className="actions">
          <button type="button" className="danger" disabled={busy} onClick={() =>
            confirm(`Delete “${draft.title}” and its 3D model from the catalogue? This cannot be undone.`)
            && run(async () => { await api.remove(draft.id); location.hash = '#/'; })}>Delete</button>
          <div className="spacer" />
          <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
          <button className="primary" disabled={busy}>Save</button>
        </div>
      </footer>
    </form>
  );
}
