import { useCallback, useEffect, useState } from 'react';
import { api, type Session } from './api.ts';
import { AssemblyPage } from './AssemblyPage.tsx';
import { Catalogue } from './Catalogue.tsx';
import { Modal } from './Modal.tsx';

const route = () => {
  const m = location.hash.match(/^#\/a\/([a-z0-9-]+)(?:\/(\d+))?$/);
  return m ? { id: m[1], row: m[2] ? Number(m[2]) : null } : null;
};

export function App() {
  const [page, setPage] = useState(route);
  const [session, setSession] = useState<Session>({ canEdit: false, hasPassword: true });
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    const on = () => setPage(route());
    addEventListener('hashchange', on);
    api.session().then(setSession, () => {});
    return () => removeEventListener('hashchange', on);
  }, []);

  const signOut = useCallback(() => {
    api.signOut();
    setSession((s) => ({ ...s, canEdit: false }));
  }, []);

  const account = session.hasPassword && (session.canEdit
    ? <button className="quiet" onClick={signOut}>Sign out</button>
    : <button className="quiet" onClick={() => setSigningIn(true)}>Staff sign in</button>);

  return (
    <>
      {page
        ? <AssemblyPage key={`${page.id}/${page.row}`} id={page.id} firstRow={page.row} canEdit={session.canEdit} account={account} />
        : <Catalogue canEdit={session.canEdit} account={account} />}
      {signingIn && <SignIn onClose={() => setSigningIn(false)} onDone={(s) => { setSession(s); setSigningIn(false); }} />}
    </>
  );
}

function SignIn({ onClose, onDone }: { onClose(): void; onDone(s: Session): void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Staff sign in" onClose={onClose}>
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
        <label className="field">Password
          <input name="password" type="password" autoComplete="current-password" autoFocus required />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions"><button className="primary" disabled={busy}>Sign in</button></div>
      </form>
    </Modal>
  );
}
