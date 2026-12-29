import type { Assembly, Summary } from './types.ts';

const KEY = 'catalogue-password';
const headers = (): Record<string, string> => {
  const p = sessionStorage.getItem(KEY);
  return p ? { 'x-admin-password': p } : {};
};

async function call(url: string, init: RequestInit = {}) {
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: { ...headers(), ...(init.headers as object) } });
  } catch {
    throw new Error('Could not reach the catalogue server. Check that it is running, then try again.');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `The server answered with error ${res.status}.`);
  }
  return res;
}
const json = async <T>(url: string, init?: RequestInit): Promise<T> => (await call(url, init)).json();
const at = (id: string) => `/api/assemblies/${id}`;

export interface Session { canEdit: boolean; hasPassword: boolean }

export const api = {
  session: () => json<Session>('/api/session'),
  async signIn(password: string) {
    const encoded = encodeURIComponent(password);
    const s = await json<Session>('/api/session', { method: 'POST', headers: { 'x-admin-password': encoded } });
    sessionStorage.setItem(KEY, encoded);
    return s;
  },
  signOut: () => sessionStorage.removeItem(KEY),
  list: () => json<Summary[]>('/api/assemblies'),
  get: (id: string) => json<Assembly>(at(id)),
  model: async (id: string) => (await call(`${at(id)}/model.glb`)).arrayBuffer(),
  cover: (s: { id: string; updatedAt: string }) => `${at(s.id)}/cover.png?v=${encodeURIComponent(s.updatedAt)}`,
  save: (a: Assembly) =>
    json<Assembly>(at(a.id), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(a) }),
  async create(a: Assembly, glb: ArrayBuffer, cover: Blob) {
    await call(`${at(a.id)}/model.glb`, { method: 'PUT', body: glb });
    await call(`${at(a.id)}/cover.png`, { method: 'PUT', body: cover });
    return api.save(a);
  },
  remove: (id: string) => call(at(id), { method: 'DELETE' }),
};
