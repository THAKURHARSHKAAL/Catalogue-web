// Catalogue server: serves the web app and stores everything on disk.
//   data/catalogue.json    tractor models and their aggregates
//   data/photos/<id>       tractor photos
//   data/<id>/             one assembly: meta.json, model.glb, cover.png
import express from 'express';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, 'data'));
const photoDir = path.join(dataDir, 'photos');
const password = process.env.ADMIN_PASSWORD || '';
const port = Number(process.env.PORT || 3000);
// Without a password anyone who can reach the server can edit, so stay on this computer only.
const host = password ? process.env.HOST || '0.0.0.0' : '127.0.0.1';
const MAX_MODEL = 500 * 1024 * 1024;
const MAX_PICTURE = 5 * 1024 * 1024;
const ID = /^[a-z0-9-]{8,64}$/;

const text = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const oneOf = (v, options) => (options.includes(v) ? v : options[0]);
const fail = (status, message) => Object.assign(new Error(message), { status });
const file = (id, name) => path.join(dataDir, id, name);

/* ---------- Storage: kept in memory, written through to disk ---------- */

async function readJson(p, fallback) {
  try {
    return JSON.parse(await readFile(p, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`Could not read ${p}: ${e.message}`);
  }
}
async function writeJson(p, value) {
  const tmp = `${p}.${randomUUID()}.part`;
  await writeFile(tmp, JSON.stringify(value));
  await rename(tmp, p);
}

await mkdir(photoDir, { recursive: true });
let models = (await readJson(path.join(dataDir, 'catalogue.json'), { models: [] })).models;
const assemblies = new Map();
for (const id of (await readdir(dataDir)).filter((d) => ID.test(d))) {
  const meta = await readJson(file(id, 'meta.json'), null);
  if (meta) assemblies.set(id, meta);
}

// One change at a time, so two people saving together cannot undo each other.
let queue = Promise.resolve();
const exclusive = (job) => {
  const run = queue.then(job);
  queue = run.catch(() => {});
  return run;
};
async function saveModels(next) {
  await writeJson(path.join(dataDir, 'catalogue.json'), { models: next });
  models = next;
}
const findModel = (id) => models.find((m) => m.id === id);
const assembliesOf = (modelId) => [...assemblies.values()].filter((a) => a.modelId === modelId);

// Assemblies saved by the first version had free-text machine and system names.
for (const a of assemblies.values()) {
  if (a.modelId) continue;
  const name = a.machine || 'Not sorted yet';
  let model = models.find((m) => m.name === name);
  if (!model) models = [...models, (model = { id: randomUUID(), name, note: '', photo: '', aggregates: [] })];
  let agg = model.aggregates.find((g) => g.name === (a.system || 'Other'));
  if (!agg) model.aggregates.push((agg = { id: randomUUID(), name: a.system || 'Other' }));
  const { machine, system, ...rest } = a;
  const next = { ...rest, modelId: model.id, aggregateId: agg.id };
  await saveModels(models);
  await writeJson(file(a.id, 'meta.json'), next);
  assemblies.set(a.id, next);
}

/* ---------- App ---------- */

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
app.param('id', (_req, _res, next, id) => next(ID.test(id) ? undefined : fail(400, 'Bad id.')));
const body = express.json({ limit: '20mb' });

app.get('/api/session', (req, res) => res.json({ canEdit: isAdmin(req), hasPassword: !!password }));
app.post('/api/session', requireAdmin, (_req, res) => res.json({ canEdit: true, hasPassword: !!password }));

app.get('/api/catalogue', (_req, res) => {
  const list = [...assemblies.values()]
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }))
    .map(({ id, title, modelId, aggregateId, rows }) => ({
      id, title, modelId, aggregateId,
      parts: rows.length,
      pieces: rows.reduce((n, r) => n + (r.glue ? 1 : r.nodes.length), 0),
    }));
  res.json({ models, assemblies: list });
});

app.get('/api/search', (req, res) => {
  const words = text(req.query.q, 100).toLowerCase().split(/\s+/).filter(Boolean);
  const hits = [];
  const has = (s) => words.every((w) => s.toLowerCase().includes(w));
  if (words.length)
    for (const a of assemblies.values()) {
      const m = findModel(a.modelId);
      const where = [m?.name, m?.aggregates.find((g) => g.id === a.aggregateId)?.name].filter(Boolean).join(', ');
      if (has(a.title)) hits.push({ assembly: a.id, title: a.title, where });
      for (const r of a.rows)
        if (has(`${r.partNo} ${r.name}`)) hits.push({ assembly: a.id, title: a.title, where, row: r.id, name: r.name, partNo: r.partNo });
    }
  res.json({ total: hits.length, hits: hits.slice(0, 60) });
});

/* Tractor models */

app.put('/api/models/:id', requireAdmin, body, (req, res) => exclusive(async () => {
  const { id } = req.params;
  const old = findModel(id);
  const name = text(req.body?.name);
  if (!name) throw fail(400, 'Give the tractor a name.');
  const aggregates = (Array.isArray(req.body.aggregates) ? req.body.aggregates : [])
    .map((g) => ({ id: ID.test(g?.id) ? g.id : randomUUID(), name: text(g?.name) }))
    .filter((g) => g.name);
  const kept = new Set(aggregates.map((g) => g.id));
  if (assembliesOf(id).some((a) => !kept.has(a.aggregateId)))
    throw fail(409, 'That aggregate still has assemblies in it. Move or delete them first.');
  const model = { id, name, note: text(req.body.note, 500), photo: old?.photo ?? '', aggregates };
  await saveModels(old ? models.map((m) => (m.id === id ? model : m)) : [...models, model]);
  res.json(model);
}));

app.delete('/api/models/:id', requireAdmin, (req, res) => exclusive(async () => {
  const { id } = req.params;
  for (const a of assembliesOf(id)) await removeAssembly(a.id);
  await saveModels(models.filter((m) => m.id !== id));
  await rm(path.join(photoDir, id), { force: true });
  res.json({ ok: true });
}));

app.put('/api/models/:id/photo', requireAdmin, async (req, res) => {
  const { id } = req.params;
  if (!findModel(id)) throw fail(404, 'This tractor is not in the catalogue.');
  await receive(req, path.join(photoDir, id), MAX_PICTURE);
  await exclusive(() => saveModels(models.map((m) => (m.id === id ? { ...m, photo: String(Date.now()) } : m))));
  res.json(findModel(id));
});

/* Assemblies */

async function removeAssembly(id) {
  await rm(path.join(dataDir, id), { recursive: true, force: true });
  assemblies.delete(id);
}

/** Stream a request body to a file, replacing the old one only when it has fully arrived. */
async function receive(req, target, max) {
  const tmp = `${target}.${randomUUID()}.part`;
  let size = 0;
  try {
    await pipeline(req, async function* (source) {
      for await (const chunk of source) {
        size += chunk.length;
        if (size > max) throw fail(413, 'File is too large.');
        yield chunk;
      }
    }, createWriteStream(tmp));
    await rename(tmp, target);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** Picture and model addresses carry a version or never change, so browsers may keep them for good. */
const sendForever = (res, next, dir, name, type) => {
  res.type(type);
  res.sendFile(name, { root: dir, maxAge: '365d', immutable: true }, (e) => {
    if (e && !res.headersSent) e.statusCode === 404 ? res.status(404).json({ error: 'File not found.' }) : next(e);
  });
};
app.get('/api/models/:id/photo', (req, res, next) => sendForever(res, next, photoDir, req.params.id, 'image/jpeg'));
for (const [name, type, max] of [['model.glb', 'model/gltf-binary', MAX_MODEL], ['cover.png', 'image/png', MAX_PICTURE]]) {
  app.get(`/api/assemblies/:id/${name}`, (req, res, next) => sendForever(res, next, path.join(dataDir, req.params.id), name, type));
  app.put(`/api/assemblies/:id/${name}`, requireAdmin, async (req, res) => {
    if (assemblies.has(req.params.id)) throw fail(409, 'This assembly already has its files.');
    await mkdir(path.join(dataDir, req.params.id), { recursive: true });
    await receive(req, file(req.params.id, name), max);
    res.json({ ok: true });
  });
}

app.get('/api/assemblies/:id', (req, res) => {
  const meta = assemblies.get(req.params.id);
  if (!meta) throw fail(404, 'This assembly is not in the catalogue.');
  res.json(meta);
});

function cleanMeta(id, b) {
  if (!text(b?.title)) throw fail(400, 'Give the assembly a name.');
  if (!findModel(b.modelId)?.aggregates.some((g) => g.id === b.aggregateId))
    throw fail(400, 'Choose which tractor and aggregate this assembly belongs to.');
  const rows = (Array.isArray(b.rows) ? b.rows : []).map((r, i) => ({
    id: Number.isInteger(r?.id) ? r.id : i + 1,
    name: text(r?.name) || `Part ${i + 1}`,
    partNo: text(r?.partNo, 80),
    note: text(r?.note, 500),
    nodes: Array.isArray(r?.nodes) ? r.nodes.filter(Number.isInteger) : [],
    ...(r?.glue === true && { glue: true }),
  }));
  if (!rows.length || rows.some((r) => !r.nodes.length)) throw fail(400, 'The parts list is empty or damaged.');
  return {
    id, title: text(b.title), modelId: b.modelId, aggregateId: b.aggregateId,
    up: oneOf(b.up, ['y', 'z', 'x']),
    explode: oneOf(b.explode, ['radial', 'x', 'y', 'z']),
    rows, updatedAt: new Date().toISOString(),
  };
}

// Saved last on upload, so a half-finished upload never shows in the catalogue.
app.put('/api/assemblies/:id', requireAdmin, body, (req, res) => exclusive(async () => {
  const { id } = req.params;
  const meta = cleanMeta(id, req.body);
  try {
    await writeJson(file(id, 'meta.json'), meta);
  } catch (e) {
    throw e.code === 'ENOENT' ? fail(404, 'Upload the 3D file first.') : e;
  }
  assemblies.set(id, meta);
  res.json(meta);
}));

app.delete('/api/assemblies/:id', requireAdmin, (req, res) => exclusive(async () => {
  await removeAssembly(req.params.id);
  res.json({ ok: true });
}));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

if (process.argv.includes('--dev')) {
  const { createServer } = await import('vite');
  const vite = await createServer({ root, server: { middlewareMode: true } });
  app.use(vite.middlewares);
} else {
  const dist = path.join(root, 'dist');
  app.use('/assets', express.static(path.join(dist, 'assets'), { maxAge: '365d', immutable: true }));
  app.use(express.static(dist));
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
