// Staff area: make tractors, set up their aggregates, upload 3D files.
import { lazy, Suspense, useEffect, useState } from 'react';
import { api, newId, type Session } from './api.ts';
import { Crumbs, plural, Top, tractorImage } from './Browse.tsx';
import { Modal } from './Modal.tsx';
import { USUAL_AGGREGATES, type Aggregate, type CatalogueData, type Tractor } from './types.ts';

const Upload = lazy(() => import('./Upload.tsx').then((m) => ({ default: m.Upload })));

interface Props { data: CatalogueData; session: Session; setSession(s: Session): void; reload(): Promise<void> }

export function Admin(p: Props & { tractorId?: string }) {
  useEffect(() => { document.title = 'Admin | Tractor spare parts'; }, []);
  const { session, setSession, data } = p;
  if (!session.canEdit) return <><Top><a className="side" href="#/">Catalogue</a></Top><SignIn onDone={setSession} /></>;
  const t = data.models.find((m) => m.id === p.tractorId);
  return (
    <>
      <Top>
        <a className="side" href="#/">Catalogue</a>
        {session.hasPassword && <button className="quiet" onClick={() => { api.signOut(); setSession({ ...session, canEdit: false }); }}>Sign out</button>}
      </Top>
      {t ? <TractorAdmin key={t.id} t={t} {...p} /> : <TractorList {...p} />}
    </>
  );
}

function SignIn({ onDone }: { onDone(s: Session): void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <main className="sheet narrow">
      <h1>Admin sign in</h1>
      <form onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          onDone(await api.signIn(String(new FormData(e.currentTarget).get('password'))));
        } catch (err) {
          setError((err as Error).message);
          setBusy(false);
        }
      }}>
        <label className="field">Password<input name="password" type="password" autoComplete="current-password" autoFocus required /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions"><button className="primary" disabled={busy}>Sign in</button></div>
      </form>
    </main>
  );
}

function TractorList({ data, reload }: Props) {
  const [adding, setAdding] = useState(false);
  return (
    <main className="sheet">
      <div className="bar">
        <h1>Tractors</h1>
        <button className="primary" onClick={() => setAdding(true)}>Add tractor</button>
      </div>
      {!data.models.length && <p className="muted">Add a tractor model first. Then open it to upload GLB files under its engine, axle and other aggregates.</p>}
      <ul className="list">
        {data.models.map((t) => {
          const n = data.assemblies.filter((a) => a.modelId === t.id).length;
          const img = tractorImage(t, data);
          return (
            <li key={t.id}>
              <a href={`#/admin/${t.id}`}>
                <span className="thumb">{img && <img src={img} alt="" loading="lazy" />}</span>
                <strong>{t.name}</strong>
                <span className="muted">{plural(n, 'assembly', 'assemblies')}</span>
              </a>
            </li>
          );
        })}
      </ul>
      {adding && <TractorForm onClose={() => setAdding(false)} onSaved={async (t) => { await reload(); location.hash = `#/admin/${t.id}`; }} />}
    </main>
  );
}

/** Shrink a photo before upload; phone pictures are far larger than the page needs. */
async function shrinkPhoto(file: File): Promise<Blob> {
  let img: ImageBitmap;
  try {
    img = await createImageBitmap(file);
  } catch {
    throw new Error('This picture could not be opened. Use a JPG, PNG or WebP file.');
  }
  const k = Math.min(1, 960 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k);
  c.height = Math.round(img.height * k);
  const g = c.getContext('2d')!;
  g.fillStyle = '#e8edf1';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('This picture could not be used.'))), 'image/jpeg', 0.84));
}

function TractorForm({ tractor, onClose, onSaved }: { tractor?: Tractor; onClose(): void; onSaved(t: Tractor): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [id] = useState(() => tractor?.id ?? newId());
  return (
    <Modal title={tractor ? 'Tractor details' : 'Add tractor'} onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        setBusy(true);
        setError('');
        try {
          const file = f.get('photo') as File;
          const photo = file.size ? await shrinkPhoto(file) : null;
          const aggregates = tractor?.aggregates ?? USUAL_AGGREGATES.map((name) => ({ id: newId(), name }));
          let t = await api.saveTractor({ id, name: String(f.get('name')), note: String(f.get('note')), photo: '', aggregates });
          if (photo) t = await api.savePhoto(id, photo);
          onSaved(t);
        } catch (err) {
          setError((err as Error).message);
          setBusy(false);
        }
      }}>
        <label className="field">Model name<input name="name" defaultValue={tractor?.name} required maxLength={200} autoFocus /></label>
        <label className="field">Short description<input name="note" defaultValue={tractor?.note} maxLength={500} /></label>
        <label className="field">Photo<input name="photo" type="file" accept="image/*" /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions"><button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></div>
      </form>
    </Modal>
  );
}

function TractorAdmin({ t, data, reload }: Props & { t: Tractor }) {
  const [editing, setEditing] = useState(false);
  const [uploadTo, setUploadTo] = useState<Aggregate | null>(null);
  const [naming, setNaming] = useState<string | null>(null); // id of the aggregate being named, '' for a new one
  const [error, setError] = useState('');
  const mine = data.assemblies.filter((a) => a.modelId === t.id);

  const run = async (job: () => Promise<unknown>) => {
    setError('');
    try { await job(); await reload(); } catch (e) { setError((e as Error).message); }
  };
  const setAggregates = (aggregates: Aggregate[]) => run(() => api.saveTractor({ ...t, aggregates }));
  const move = (i: number, by: number) => {
    const next = [...t.aggregates];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    setAggregates(next);
  };
  const rename = (g: Aggregate | null) => (
    <form className="naming" onSubmit={(e) => {
      e.preventDefault();
      const name = String(new FormData(e.currentTarget).get('name')).trim();
      setNaming(null);
      if (name) setAggregates(g ? t.aggregates.map((x) => (x.id === g.id ? { ...x, name } : x)) : [...t.aggregates, { id: newId(), name }]);
    }}>
      <input name="name" aria-label="Aggregate name" defaultValue={g?.name} required maxLength={200} autoFocus />
      <button className="primary">Save</button>
      <button type="button" onClick={() => setNaming(null)}>Cancel</button>
    </form>
  );

  return (
    <main className="sheet">
      <Crumbs trail={[['Tractors', '#/admin']]} />
      <div className="bar">
        <h1>{t.name}</h1>
        <a className="side" href={`#/m/${t.id}`}>View as customer</a>
        <button onClick={() => setEditing(true)}>Edit details</button>
        <button className="danger" onClick={() =>
          confirm(`Delete “${t.name}”${mine.length ? ` and its ${plural(mine.length, 'assembly', 'assemblies')}` : ''}? This cannot be undone.`)
          && run(async () => { await api.removeTractor(t.id); location.hash = '#/admin'; })}>Delete</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}

      {t.aggregates.map((g, i) => {
        const list = mine.filter((a) => a.aggregateId === g.id);
        return (
          <section key={g.id} className="aggregate">
            <div className="bar">
              {naming === g.id ? rename(g) : (
                <>
                  <h2>{g.name}</h2>
                  <button className="quiet" onClick={() => setNaming(g.id)}>Rename</button>
                  <button className="quiet" disabled={!i} aria-label={`Move ${g.name} up`} onClick={() => move(i, -1)}>Up</button>
                  <button className="quiet" disabled={i === t.aggregates.length - 1} aria-label={`Move ${g.name} down`} onClick={() => move(i, 1)}>Down</button>
                  {!list.length && <button className="quiet" aria-label={`Remove ${g.name}`} onClick={() => setAggregates(t.aggregates.filter((x) => x.id !== g.id))}>Remove</button>}
                </>
              )}
              <div className="spacer" />
              <button aria-label={`Upload GLB files to ${g.name}`} onClick={() => setUploadTo(g)}>Upload GLB files</button>
            </div>
            {!!list.length && (
              <ul className="list">
                {list.map((a) => (
                  <li key={a.id}>
                    <a href={`#/a/${a.id}`}>
                      <span className="thumb"><img src={api.cover(a.id)} alt="" loading="lazy" /></span>
                      <strong>{a.title}</strong>
                      <span className="muted">{plural(a.parts, 'part')}</span>
                    </a>
                    <button className="quiet" aria-label={`Delete ${a.title}`} onClick={() =>
                      confirm(`Delete “${a.title}” and its parts list? This cannot be undone.`) && run(() => api.remove(a.id))}>Delete</button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
      <div className="bar end">{naming === '' ? rename(null) : <button onClick={() => setNaming('')}>Add aggregate</button>}</div>

      {editing && <TractorForm tractor={t} onClose={() => setEditing(false)} onSaved={async () => { await reload(); setEditing(false); }} />}
      {uploadTo && (
        <Suspense fallback={null}>
          <Upload tractor={t} aggregate={uploadTo} onSaved={reload} onClose={() => setUploadTo(null)} />
        </Suspense>
      )}
    </main>
  );
}
