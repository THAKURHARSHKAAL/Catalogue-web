import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.ts';
import { Crumbs, plural } from './Browse.tsx';
import { applyCsv, toCsv } from './csv.ts';
import { loadModel } from './model.ts';
import type { Group } from './parts.ts';
import { quantity, type Assembly, type CatalogueData, type ExplodeMode, type Row } from './types.ts';
import { Viewer, type Look } from './viewer.ts';

const LOOKS: [Look, string][] = [['place', 'In place'], ['through', 'See through'], ['alone', 'On its own']];
const MODES: [ExplodeMode, string][] = [
  ['radial', 'All directions'], ['x', 'Side to side'], ['y', 'Up and down'], ['z', 'Front to back'],
];

export function AssemblyPage({ id, firstRow, data: catalogue, canEdit, onChanged }: {
  id: string; firstRow: number | null; data: CatalogueData | null; canEdit: boolean; onChanged(): Promise<void>;
}) {
  const [version, setVersion] = useState(0); // goes up when the pieces themselves change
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
    const ctl = new AbortController();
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
        const model = await loadModel(await api.model(id, (k) => live && setStatus(`Loading the 3D model, ${Math.round(k * 100)}%`), ctl.signal));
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
    return () => { live = false; ctl.abort(); v.dispose(); };
  }, [id, version]);

  const scope = useMemo(() => groups.find((g) => String(g.key) === scopeKey)?.nodes ?? null, [groups, scopeKey]);
  useEffect(() => {
    viewer.current?.setState({ scope, hidden, selected, look, mode, oneByOne, balloons, spin });
  }, [scope, hidden, selected, look, mode, oneByOne, balloons, spin]);
  useEffect(() => viewer.current?.setHover(hover), [hover]);

  const shown = draft ?? data;
  const tractor = catalogue?.models.find((m) => m.id === data?.modelId);
  const aggregate = tractor?.aggregates.find((g) => g.id === data?.aggregateId);
  const trail: [string, string][] = [['All tractors', '#/']];
  if (tractor) trail.push([tractor.name, `#/m/${tractor.id}`]);
  if (tractor && aggregate) trail.push([aggregate.name, `#/m/${tractor.id}/${aggregate.id}`]);
  const numbered = useMemo(() => (shown?.rows ?? []).map((r, i) => ({
    r, n: i + 1, qty: scope && !r.glue ? r.nodes.filter((x) => scope.has(x)).length : quantity(r),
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
        <div>
          <Crumbs trail={trail} />
          <h1>{shown?.title}</h1>
        </div>
        <div className="spacer" />
        {tractor && canEdit && <a className="side" href={`#/admin/${tractor.id}`}>Admin</a>}
        {canEdit && data && !draft && <button onClick={() => setDraft(structuredClone(data))}>Edit parts</button>}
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
          <Editor draft={draft} setDraft={setDraft as (a: Assembly) => void} mode={mode} catalogue={catalogue}
            onCancel={() => setDraft(null)} onPick={setSelected} picked={selected}
            onSaved={(a) => {
              const shape = (x: Assembly | null) => JSON.stringify(x?.rows.map((r) => [r.id, r.nodes, r.glue]));
              if (shape(a) !== shape(data)) { setVersion((v) => v + 1); setStatus('Updating the 3D view…'); setAnim({ t: 0, playing: false, row: null }); }
              setData(a); setDraft(null); setSelected(null); setHidden(new Set()); onChanged(); }}
            onDeleted={async () => { await onChanged(); location.hash = tractor ? `#/admin/${tractor.id}` : '#/admin'; }} />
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

function Editor({ draft, setDraft, mode, catalogue, onCancel, onSaved, onDeleted, onPick, picked }: {
  draft: Assembly; setDraft(a: Assembly): void; mode: ExplodeMode; catalogue: CatalogueData | null;
  onCancel(): void; onSaved(a: Assembly): void; onDeleted(): Promise<void>;
  onPick(row: number | null): void; picked: number | null;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try { await job(); } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  const [note, setNote] = useState('');
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const last = useRef<number | null>(null);
  const tick = (i: number, on: boolean, range: boolean) => {
    const from = range && last.current !== null ? last.current : i;
    last.current = i;
    const next = new Set(ticked);
    for (let k = Math.min(from, i); k <= Math.max(from, i); k++) on ? next.add(draft.rows[k].id) : next.delete(draft.rows[k].id);
    setTicked(next);
  };
  const chosen = draft.rows.filter((r) => ticked.has(r.id));
  const join = () => {
    const [first] = chosen;
    const one = { ...first, nodes: chosen.flatMap((r) => r.nodes), glue: true };
    setDraft({ ...draft, rows: draft.rows.filter((r) => r === first || !ticked.has(r.id)).map((r) => (r === first ? one : r)) });
    setTicked(new Set());
    setNote(`Joined into “${first.name}”. The 3D view updates when you save.`);
  };
  const remove = () => {
    setDraft({ ...draft, rows: draft.rows.filter((r) => !ticked.has(r.id)) });
    setTicked(new Set());
    setNote(`${plural(chosen.length, 'line')} removed. The 3D view updates when you save.`);
  };
  // A part clicked in the 3D view is brought into sight here.
  useEffect(() => {
    const li = document.getElementById(`edit-${picked}`);
    // Not when the click was in the list itself: moving it mid-click would make the click miss.
    if (li && !li.contains(document.activeElement)) li.scrollIntoView({ block: 'nearest' });
  }, [picked]);
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([toCsv(draft.rows)], { type: 'text/csv' }));
    a.download = `${draft.title.replace(/[^\p{L}\p{N} _-]/gu, '')}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const fill = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setError('');
    setNote('');
    try {
      const { rows, changed } = applyCsv(draft.rows, await file.text());
      setDraft({ ...draft, rows });
      setNote(changed ? `${plural(changed, 'part')} filled in from the file. Check the list, then save.` : 'The file matches the list, so nothing changed.');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const row = (i: number, change: Partial<Row>) =>
    setDraft({ ...draft, rows: draft.rows.map((r, n) => (n === i ? { ...r, ...change } : r)) });

  return (
    <form className="editor" onSubmit={(e) => { e.preventDefault(); run(async () => onSaved(await api.save({ ...draft, explode: mode }))); }}>
      <div className="parts-head">
        <label className="field">Assembly name<input required maxLength={200} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
        <label className="field">Tractor and aggregate
          <select value={`${draft.modelId}/${draft.aggregateId}`} onChange={(e) => {
            const [modelId, aggregateId] = e.target.value.split('/');
            setDraft({ ...draft, modelId, aggregateId });
          }}>
            {catalogue?.models.map((m) => (
              <optgroup key={m.id} label={m.name}>
                {m.aggregates.map((g) => <option key={g.id} value={`${m.id}/${g.id}`}>{m.name}, {g.name}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <div className="sheetfile">
          <button type="button" onClick={download}>Download list (CSV)</button>
          <label className="filebutton">Fill from CSV
            <input type="file" accept=".csv,text/csv" onChange={(e) => fill(e.target)} />
          </label>
        </div>
        {note && <p role="status">{note}</p>}
      </div>
      <ol className="rows">
        {draft.rows.map((r, i) => (
          <li key={r.id} id={`edit-${r.id}`} className={`edit-row ${r.id === picked ? 'sel' : ''}`} onFocus={() => r.id !== picked && onPick(r.id)}>
            <div className="lead">
              <b className="num">{i + 1}</b>
              <input type="checkbox" aria-label={`Choose part ${i + 1}`} checked={ticked.has(r.id)}
                onChange={(e) => tick(i, e.target.checked, (e.nativeEvent as MouseEvent).shiftKey)} />
            </div>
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
        {ticked.size > 0 && (
          <div className="ticked">
            <strong>{ticked.size} chosen</strong>
            <button type="button" disabled={ticked.size < 2} onClick={join}>Join into one part</button>
            <button type="button" disabled={ticked.size === draft.rows.length} onClick={remove}>Remove</button>
            <button type="button" className="quiet" onClick={() => setTicked(new Set())}>Clear</button>
          </div>
        )}
        <p className="muted">The explode direction you have chosen is saved too.</p>
        <div className="actions">
          <button type="button" className="danger" disabled={busy} onClick={() =>
            confirm(`Delete “${draft.title}” and its 3D model from the catalogue? This cannot be undone.`)
            && run(async () => { await api.remove(draft.id); await onDeleted(); })}>Delete</button>
          <div className="spacer" />
          <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
          <button className="primary" disabled={busy}>Save</button>
        </div>
      </footer>
    </form>
  );
}
