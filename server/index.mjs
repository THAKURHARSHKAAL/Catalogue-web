// Catalogue server: serves the web app and stores uploaded assemblies on disk.
//   data/<id>/meta.json   title, parts list, view settings
//   data/<id>/model.glb   the 3D model
//   data/<id>/cover.png   the picture on the catalogue page
import express from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, 'data'));
const password = process.env.ADMIN_PASSWORD || '';
const port = Number(process.env.PORT || 3000);
// Without a password anyone who can reach the server can edit, so stay on this computer only.
const host = password ? process.env.HOST || '0.0.0.0' : '127.0.0.1';
const MAX_MODEL = 500 * 1024 * 1024;
const MAX_COVER = 5 * 1024 * 1024;

await mkdir(dataDir, { recursive: true });
const app = express();
app.disable('x-powered-by');

const digest = (s) => createHash('sha256').update(s).digest();
const isAdmin = (req) =>
  !password || timingSafeEqual(digest(req.get('x-admin-password') || ''), digest(encodeURIComponent(password)));

async function requireAdmin(req, res, next) {
  if (isAdmin(req)) return next();
  await new Promise((r) => setTimeout(r, 600));
  res.status(401).json({ error: 'Wrong or missing password.' });
}

const ID = /^[a-z0-9-]{8,64}$/;
app.param('id', (_req, res, next, id) =>
  ID.test(id) ? next() : res.status(400).json({ error: 'Bad id.' }));
const file = (id, name) => path.join(dataDir, id, name);

async function readMeta(id) {
  try {
    return JSON.parse(await readFile(file(id, 'meta.json'), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

app.get('/api/session', (req, res) => res.json({ canEdit: isAdmin(req), hasPassword: !!password }));
app.post('/api/session', requireAdmin, (_req, res) => res.json({ canEdit: true, hasPassword: !!password }));

app.get('/api/assemblies', async (_req, res) => {
  const ids = (await readdir(dataDir)).filter((d) => ID.test(d));
  const all = (await Promise.all(ids.map(readMeta))).filter(Boolean);
  all.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  res.json(all.map(({ id, title, machine, system, updatedAt, rows }) => ({
    id, title, machine, system, updatedAt,
    pieces: rows.reduce((n, r) => n + r.nodes.length, 0),
    parts: rows.map((r) => ({ id: r.id, name: r.name, partNo: r.partNo })),
  })));
});

app.get('/api/assemblies/:id', async (req, res) => {
  const meta = await readMeta(req.params.id);
  meta ? res.json(meta) : res.status(404).json({ error: 'This assembly is not in the catalogue.' });
});

for (const [name, type] of [['model.glb', 'model/gltf-binary'], ['cover.png', 'image/png']]) {
  app.get(`/api/assemblies/:id/${name}`, (req, res, next) => {
    res.type(type).set('Cache-Control', 'no-cache');
    res.sendFile(name, { root: path.join(dataDir, req.params.id) }, (e) => {
      if (e && !res.headersSent) e.statusCode === 404 ? res.status(404).end() : next(e);
    });
  });
}

/** Stream a request body to a file, replacing the old one only when it has fully arrived. */
async function receive(req, id, name, max) {
  await mkdir(path.join(dataDir, id), { recursive: true });
  const tmp = file(id, `${name}.${process.pid}-${Date.now()}.part`);
  let size = 0;
  try {
    await pipeline(req, async function* (source) {
      for await (const chunk of source) {
        size += chunk.length;
        if (size > max) throw Object.assign(new Error('File is too large.'), { status: 413 });
        yield chunk;
      }
    }, createWriteStream(tmp));
    await rename(tmp, file(id, name));
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

app.put('/api/assemblies/:id/model.glb', requireAdmin, async (req, res) => {
  await receive(req, req.params.id, 'model.glb', MAX_MODEL);
  res.json({ ok: true });
});
app.put('/api/assemblies/:id/cover.png', requireAdmin, async (req, res) => {
  await receive(req, req.params.id, 'cover.png', MAX_COVER);
  res.json({ ok: true });
});

const text = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const oneOf = (v, options) => (options.includes(v) ? v : options[0]);

function cleanMeta(id, b) {
  if (!text(b?.title)) return null;
  if (!Array.isArray(b.rows) || !b.rows.length) return null;
  const rows = b.rows.map((r, i) => ({
    id: Number.isInteger(r?.id) ? r.id : i + 1,
    name: text(r?.name) || `Part ${i + 1}`,
    partNo: text(r?.partNo, 80),
    note: text(r?.note, 500),
    nodes: Array.isArray(r?.nodes) ? r.nodes.filter(Number.isInteger) : [],
  }));
  if (rows.some((r) => !r.nodes.length)) return null;
  return {
    id, title: text(b.title), machine: text(b.machine), system: text(b.system),
    up: oneOf(b.up, ['y', 'z', 'x']),
    explode: oneOf(b.explode, ['radial', 'x', 'y', 'z']),
    rows, updatedAt: new Date().toISOString(),
  };
}

// Saved last on upload, so a half-finished upload never shows in the catalogue.
app.put('/api/assemblies/:id', requireAdmin, express.json({ limit: '20mb' }), async (req, res) => {
  const { id } = req.params;
  const meta = cleanMeta(id, req.body);
  if (!meta) return res.status(400).json({ error: 'A title and at least one part are needed.' });
  try {
    const tmp = file(id, `meta.${process.pid}-${Date.now()}.part`);
    await writeFile(tmp, JSON.stringify(meta));
    await rename(tmp, file(id, 'meta.json'));
  } catch (e) {
    if (e.code === 'ENOENT') return res.status(404).json({ error: 'Upload the model first.' });
    throw e;
  }
  res.json(meta);
});

app.delete('/api/assemblies/:id', requireAdmin, async (req, res) => {
  await rm(path.join(dataDir, req.params.id), { recursive: true, force: true });
  res.json({ ok: true });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

if (process.argv.includes('--dev')) {
  const { createServer } = await import('vite');
  const vite = await createServer({ root, server: { middlewareMode: true } });
  app.use(vite.middlewares);
} else {
  app.use(express.static(path.join(root, 'dist')));
}

app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  if (!res.headersSent) res.status(status).json({ error: status >= 500 ? 'The server had a problem.' : err.message });
});

app.listen(port, host, () => {
  console.log(`Catalogue running at http://localhost:${port}`);
  if (!password) console.log('No ADMIN_PASSWORD set: editing is open, so only this computer can connect.');
});
