// The pages customers walk through: tractors, then aggregates, then assemblies.
import { useEffect, useState, type ReactNode } from 'react';
import { api } from './api.ts';
import type { CatalogueData, Hit, Tractor } from './types.ts';

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function Top({ children }: { children?: ReactNode }) {
  return (
    <header className="top">
      <a className="brand" href="#/">Tractor spare parts</a>
      <div className="spacer" />
      {children ?? <a className="side" href="#/admin">Admin</a>}
    </header>
  );
}

export function Crumbs({ trail }: { trail: [string, string][] }) {
  return (
    <nav className="crumbs" aria-label="You are here">
      <ol>{trail.map(([label, href]) => <li key={href}><a href={href}>{label}</a></li>)}</ol>
    </nav>
  );
}

function Card({ href, image, title, lines }: { href: string; image?: string; title: string; lines: string[] }) {
  return (
    <li>
      <a className="card" href={href}>
        <span className="cover">{image ? <img src={image} alt="" loading="lazy" decoding="async" /> : <span className="muted">No picture</span>}</span>
        <strong>{title}</strong>
        {lines.filter(Boolean).map((l) => <span key={l} className="muted">{l}</span>)}
      </a>
    </li>
  );
}

/** The tractor's own photo, or its first assembly until there is one. */
export function tractorImage(t: Tractor, data: CatalogueData) {
  if (t.photo) return api.photo(t);
  const first = data.assemblies.find((a) => a.modelId === t.id);
  return first && api.cover(first.id);
}

export function Home({ data, canEdit }: { data: CatalogueData; canEdit: boolean }) {
  const [query, setQuery] = useState('');
  const count = (t: Tractor) => data.assemblies.filter((a) => a.modelId === t.id).length;
  const shown = canEdit ? data.models : data.models.filter(count);
  useEffect(() => { document.title = 'Tractor spare parts'; }, []);
  return (
    <>
      <Top />
      <main className="sheet">
        <label className="search">
          <span>Find a part by number or name</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        {query.trim() ? <Results query={query.trim()} /> : (
          <>
            <h1>Choose your tractor</h1>
            {!shown.length && (
              <p className="muted">{canEdit
                ? <>No tractors yet. <a href="#/admin">Add the first one in Admin.</a></>
                : 'The catalogue is still being filled. Please come back soon.'}</p>
            )}
            <ul className="cards big">
              {shown.map((t) => (
                <Card key={t.id} href={`#/m/${t.id}`} image={tractorImage(t, data)} title={t.name} lines={[t.note, plural(count(t), 'assembly', 'assemblies')]} />
              ))}
            </ul>
          </>
        )}
      </main>
    </>
  );
}

function Results({ query }: { query: string }) {
  const [found, setFound] = useState<{ q: string; total: number; hits: Hit[] } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const ctl = new AbortController();
    const timer = setTimeout(() => api.search(query, ctl.signal).then(
      (r) => { setFound({ q: query, ...r }); setError(''); },
      (e) => ctl.signal.aborted || setError(e.message)), 180);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [query]);
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!found) return <p className="muted">Searching…</p>;
  if (!found.total) return <p className="muted">Nothing matches “{found.q}”. Check the number, or try part of the name.</p>;
  return (
    <>
      <p className="muted" role="status">{plural(found.total, 'match', 'matches')}{found.total > found.hits.length && `, showing the first ${found.hits.length}`}</p>
      <ul className="hits">
        {found.hits.map((h) => (
          <li key={`${h.assembly}/${h.row ?? ''}`}>
            <a href={`#/a/${h.assembly}${h.row ? `/${h.row}` : ''}`}>
              <strong>{h.row ? h.name : h.title}</strong>
              {h.row && h.partNo && h.partNo !== h.name && <span className="no">{h.partNo}</span>}
              <span className="muted">{h.row ? `${h.title}, ${h.where}` : `Assembly, ${h.where}`}</span>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

const Missing = ({ what }: { what: string }) => (
  <><Top /><main className="sheet"><p>This {what} is not in the catalogue any more. <a href="#/">See all tractors</a></p></main></>
);

export function TractorPage({ data, tractorId }: { data: CatalogueData; tractorId: string }) {
  const t = data.models.find((m) => m.id === tractorId);
  useEffect(() => { if (t) document.title = `${t.name} | Tractor spare parts`; }, [t]);
  if (!t) return <Missing what="tractor" />;
  const groups = t.aggregates
    .map((g) => ({ g, list: data.assemblies.filter((a) => a.aggregateId === g.id && a.modelId === t.id) }))
    .filter(({ list }) => list.length);
  return (
    <>
      <Top />
      <main className="sheet">
        <Crumbs trail={[['All tractors', '#/']]} />
        <h1>{t.name}</h1>
        {t.note && <p className="muted">{t.note}</p>}
        {!groups.length && <p className="muted">No assemblies have been added for this tractor yet.</p>}
        <ul className="cards">
          {groups.map(({ g, list }) => (
            <Card key={g.id} href={`#/m/${t.id}/${g.id}`} image={api.cover(list[0].id)} title={g.name} lines={[plural(list.length, 'assembly', 'assemblies')]} />
          ))}
        </ul>
      </main>
    </>
  );
}

export function AggregatePage({ data, tractorId, aggregateId }: { data: CatalogueData; tractorId: string; aggregateId: string }) {
  const t = data.models.find((m) => m.id === tractorId);
  const g = t?.aggregates.find((x) => x.id === aggregateId);
  useEffect(() => { if (t && g) document.title = `${g.name}, ${t.name} | Tractor spare parts`; }, [t, g]);
  if (!t || !g) return <Missing what="page" />;
  const list = data.assemblies.filter((a) => a.modelId === t.id && a.aggregateId === g.id);
  return (
    <>
      <Top />
      <main className="sheet">
        <Crumbs trail={[['All tractors', '#/'], [t.name, `#/m/${t.id}`]]} />
        <h1>{g.name}</h1>
        {!list.length && <p className="muted">No assemblies here yet.</p>}
        <ul className="cards">
          {list.map((a) => (
            <Card key={a.id} href={`#/a/${a.id}`} image={api.cover(a.id)} title={a.title} lines={[`${plural(a.parts, 'part')}, ${plural(a.pieces, 'piece')}`]} />
          ))}
        </ul>
      </main>
    </>
  );
}
