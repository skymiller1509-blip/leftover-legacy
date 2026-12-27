// Leftover Legacy: zero-dependency Node server that runs as a Fly.io Sprite service.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as S from './lib/state.js';
import * as box from './lib/box.js';
import * as groq from './lib/groq.js';
import { runAgent } from './lib/agent.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const PUBLIC = path.join(__dirname, 'public');
const SETUP_TOKEN_FILE = path.join(path.dirname(groq.KEY_FILE), 'setup_token');
const MAX_BODY = 9 * 1024 * 1024;

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

function send(res, code, obj, headers = {}) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, { 'content-type': typeof obj === 'string' ? 'text/plain' : 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(Object.assign(new Error('too big'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('bad json'), { status: 400 })); } });
    req.on('error', reject);
  });
}

// Tiny per-IP rate limit for the LLM endpoints (protects the Groq key + Sprite credit).
const hits = new Map();
function limited(req, max = 25, windowMs = 10 * 60 * 1000) {
  const ip = req.headers['fly-client-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket.remoteAddress;
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < windowMs);
  arr.push(now); hits.set(ip, arr);
  return arr.length > max;
}

function snapshot() {
  const st = S.get();
  return {
    today: S.today(),
    inventory: S.rankedInventory(),
    gifts: st.gifts,
    memory: st.memory,
    reminders: S.remindersDue(21),
    drafts: st.drafts || [],
    recipes: st.recipes || [],
    shopping: st.shopping || [],
    updated: st.updated,
    groq_ready: groq.hasKey(),
    model: groq.TEXT_MODEL,
  };
}

function serveStatic(req, res, urlPath) {
  let p = decodeURIComponent(urlPath);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) return send(res, 403, 'no');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found (the Grinch took it)');
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': p.endsWith('.html') ? 'no-cache' : 'public, max-age=300' });
    res.end(data);
  });
}

const routes = {
  'GET /healthz': async () => ({ ok: true, groq_ready: groq.hasKey() }),
  'GET /api/state': async () => { await S.load(); return snapshot(); },
  'GET /api/box/tree': async () => ({ root: 'Leftover Legacy', tree: await box.tree() }),
  'POST /api/reset': async () => { const receipts = await S.reset(); return { ok: true, receipts, state: snapshot() }; },
  'POST /api/agent': async (req) => {
    if (limited(req)) throw Object.assign(new Error('Whoa there, Rudolph! Too many requests. Try again in a few minutes.'), { status: 429 });
    await S.load();
    const body = await readBody(req);
    const mode = body.mode === 'gifts' ? 'gifts' : 'fridge';
    const message = String(body.message || '').slice(0, 2000);
    const pre = []; const preReceipts = [];
    let imageNote = null;
    if (body.image?.dataUrl && /^data:image\/(png|jpe?g|webp|gif);base64,/.test(body.image.dataUrl)) {
      const b64 = body.image.dataUrl.split(',')[1];
      const buf = Buffer.from(b64, 'base64');
      const ext = body.image.dataUrl.slice(11, body.image.dataUrl.indexOf(';')).replace('jpeg', 'jpg');
      const t0 = Date.now();
      const up = await box.writeFile(`photos/${new Date().toISOString().replace(/[:.]/g, '-')}-${mode}.${ext}`, buf, `image/${ext === 'jpg' ? 'jpeg' : ext}`);
      preReceipts.push(up);
      pre.push({ tool: 'box_write', args: `photo → ${up.path}`, result: `saved ${Math.round(buf.length / 1024)} KB`, ms: Date.now() - t0, ok: true });
      const t1 = Date.now();
      const prompt = mode === 'gifts'
        ? 'This is a photo of a holiday gift, gift tag, card, or receipt. Extract: what the gift is, who it is from (if a tag/card shows it), the store, price, purchase date and any return policy or return-by date. Be concise, plain text, bullet list. Say "unknown" for anything not visible.'
        : 'This is a photo of a fridge, leftovers, or food. List each visible food item with an estimated quantity and how fresh it looks. Be concise: a plain bullet list, one item per line. Do not invent items you cannot see.';
      try {
        const v = await groq.describeImage(body.image.dataUrl, prompt);
        imageNote = v.text.slice(0, 2500);
        pre.push({ tool: 'vision', args: v.model, result: imageNote.replace(/\s+/g, ' ').slice(0, 150), ms: Date.now() - t1, ok: true });
      } catch (e) {
        pre.push({ tool: 'vision', args: 'photo', result: `vision elf unavailable: ${e.message.slice(0, 100)}`, ms: Date.now() - t1, ok: false });
        imageNote = '(the photo could not be read; ask the user to describe it)';
      }
    }
    if (!message && !imageNote) throw Object.assign(new Error('Tell me what is in the fridge (or what you unwrapped)!'), { status: 400 });
    const out = await runAgent({ mode, message, history: Array.isArray(body.history) ? body.history : [], imageNote });
    return { ...out, trace: [...pre, ...out.trace], receipts: [...preReceipts, ...out.receipts], state: snapshot() };
  },
  'POST /api/gifts/thanked': async (req) => {
    await S.load();
    const { id, thanked = true } = await readBody(req);
    const g = S.get().gifts.find(x => x.id === id);
    if (!g) throw Object.assign(new Error('no such gift'), { status: 404 });
    g.thanked = !!thanked;
    const receipts = await S.persist(['gifts']);
    return { ok: true, receipts, state: snapshot() };
  },
  // ---- one-time Groq key installation (see README "How the key got here") ----
  // Probe used by the operator's key-injecting proxy: 200 only if the injected header looks like a Groq key.
  // It never echoes or stores anything.
  'GET /__setup/probe': async (req) => {
    const k = String(req.headers['x-setup-groq-key'] || '');
    if (!fs.existsSync(SETUP_TOKEN_FILE)) throw Object.assign(new Error('setup disabled'), { status: 410 });
    if (!/^gsk_[A-Za-z0-9]{20,}$/.test(k)) throw Object.assign(new Error('no key'), { status: 401 });
    return { ok: true };
  },
  'POST /__setup/groq': async (req) => {
    if (!fs.existsSync(SETUP_TOKEN_FILE)) throw Object.assign(new Error('setup disabled'), { status: 410 });
    const expected = fs.readFileSync(SETUP_TOKEN_FILE, 'utf8').trim();
    const given = String(req.headers['x-setup-token'] || '');
    if (!expected || given.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) throw Object.assign(new Error('bad token'), { status: 403 });
    const k = String(req.headers['x-setup-groq-key'] || '').trim();
    if (!/^gsk_[A-Za-z0-9]{20,}$/.test(k)) throw Object.assign(new Error('no key header'), { status: 400 });
    fs.mkdirSync(path.dirname(groq.KEY_FILE), { recursive: true, mode: 0o700 });
    fs.writeFileSync(groq.KEY_FILE, k + '\n', { mode: 0o600 });
    fs.chmodSync(groq.KEY_FILE, 0o600);
    fs.unlinkSync(SETUP_TOKEN_FILE); // one-shot: endpoint is now disabled
    let check = 'unverified';
    try { const ids = await groq.models(); check = ids.includes(groq.TEXT_MODEL) ? 'ok' : 'key ok, model missing'; } catch (e) { check = `groq check failed: ${e.message}`; }
    return { stored: true, groq: check, setup_disabled: true };
  },
  'GET /api/selftest': async () => {
    const out = { groq_key_installed: groq.hasKey(), setup_endpoint_enabled: fs.existsSync(SETUP_TOKEN_FILE) };
    try { const ids = await groq.models(); out.text_model_available = ids.includes(groq.TEXT_MODEL); out.vision_models_available = groq.VISION_MODELS.filter(m => ids.includes(m)); } catch (e) { out.groq_error = e.message; }
    try { const me = await box.me(); out.box_connector = `ok (${me.name})`; } catch (e) { out.box_error = e.message; }
    return out;
  },
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const key = `${req.method} ${url.pathname}`;
  const handler = routes[key];
  if (handler) {
    try { send(res, 200, await handler(req, res)); }
    catch (e) {
      const status = e.status && e.status < 600 ? e.status : 500;
      if (status >= 500) console.error(key, e.message);
      send(res, status, { error: e.message.replace(/gsk_[A-Za-z0-9]+/g, '[redacted]') });
    }
    return;
  }
  if (req.method === 'GET') return serveStatic(req, res, url.pathname);
  send(res, 404, { error: 'not found' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🎄 Leftover Legacy listening on :${PORT} (groq key installed: ${groq.hasKey()})`);
  S.load().catch(e => console.error('initial load:', e.message));
});
