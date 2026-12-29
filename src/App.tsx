import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Admin } from './Admin.tsx';
import { api, type Session } from './api.ts';
import { AggregatePage, Home, TractorPage } from './Browse.tsx';
import type { CatalogueData } from './types.ts';

// The 3D code is large, so it is only fetched when an assembly is opened.
const loadAssembly = () => import('./AssemblyPage.tsx');
const AssemblyPage = lazy(() => loadAssembly().then((m) => ({ default: m.AssemblyPage })));

const route = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);

export function App() {
  const [path, setPath] = useState(route);
  const [session, setSession] = useState<Session | null>(null);
  const [data, setData] = useState<CatalogueData | null>(null);
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    try {
      setData(await api.catalogue());
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    const on = () => { setPath(route()); scrollTo(0, 0); };
    addEventListener('hashchange', on);
    api.session().then(setSession, () => {});
    // Fetch the 3D code quietly once the first page is up, so opening an assembly feels instant.
    reload().then(() => setTimeout(loadAssembly, 800));
    return () => removeEventListener('hashchange', on);
  }, [reload]);

  const [page, a, b] = path;
  if (page === 'a') return (
    <Suspense fallback={<p className="wait">Loading…</p>}>
      <AssemblyPage key={`${a}/${b ?? ''}`} id={a} firstRow={b ? Number(b) : null} data={data} canEdit={!!session?.canEdit} onChanged={reload} />
    </Suspense>
  );
  if (error) return (
    <main className="wait"><p className="error" role="alert">{error}</p><button onClick={reload}>Try again</button></main>
  );
  if (!data || !session) return <p className="wait">Loading the catalogue…</p>;
  if (page === 'admin') return <Admin data={data} tractorId={a} session={session} setSession={setSession} reload={reload} />;
  if (page === 'm' && b) return <AggregatePage data={data} tractorId={a} aggregateId={b} />;
  if (page === 'm') return <TractorPage data={data} tractorId={a} />;
  return <Home data={data} canEdit={session.canEdit} />;
}
