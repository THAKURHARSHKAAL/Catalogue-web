import type { Assembly, CatalogueData, Hit, Tractor } from './types.ts';

const KEY = 'catalogue-password';
const headers = (): Record<string, string> => {
  const p = sessionStorage.getItem(KEY);
  return p ? { 'x-admin-password': p } : {};
};

async function call(url: string, init: RequestInit = {}) {
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: { ...headers(), ...(init.headers as object) } });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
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
const put = (value: unknown): RequestInit => ({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });

// crypto.randomUUID only exists on https and localhost; shops may run this on a plain local network.
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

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
  catalogue: () => json<CatalogueData>('/api/catalogue'),
  search: (q: string, signal: AbortSignal) =>
    json<{ total: number; hits: Hit[] }>(`/api/search?q=${encodeURIComponent(q)}`, { signal }),

  saveTractor: (t: Tractor) => json<Tractor>(`/api/models/${t.id}`, put(t)),
  removeTractor: (id: string) => call(`/api/models/${id}`, { method: 'DELETE' }),
  savePhoto: (id: string, photo: Blob) => json<Tractor>(`/api/models/${id}/photo`, { method: 'PUT', body: photo }),
  photo: (t: Tractor) => `/api/models/${t.id}/photo?v=${t.photo}`,

  get: (id: string) => json<Assembly>(at(id)),
  cover: (id: string) => `${at(id)}/cover.png`,
  /** Download the 3D file, reporting how much has arrived (0 to 1). */
  async model(id: string, onProgress: (part: number) => void, signal: AbortSignal): Promise<ArrayBuffer> {
    const res = await call(`${at(id)}/model.glb`, { signal });
    const total = Number(res.headers.get('content-length'));
    if (!res.body || !total || res.headers.get('content-encoding')) return res.arrayBuffer();
    const out = new Uint8Array(total);
    let size = 0;
    for (const reader = res.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) return out.buffer;
      out.set(value, size);
      onProgress((size += value.length) / total);
    }
  },
  save: (a: Assembly) => json<Assembly>(at(a.id), put(a)),
  async create(a: Assembly, glb: ArrayBuffer, cover: Blob) {
    try {
      await call(`${at(a.id)}/model.glb`, { method: 'PUT', body: glb });
      await call(`${at(a.id)}/cover.png`, { method: 'PUT', body: cover });
      return await api.save(a);
    } catch (e) {
      api.remove(a.id).catch(() => {}); // do not leave half an upload on the disk
      throw e;
    }
  },
  remove: (id: string) => call(at(id), { method: 'DELETE' }),
};
