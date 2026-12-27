// Box client that talks ONLY to the Sprites connector gateway.
// The Sprite never holds a Box token: the gateway at sprite.internal injects
// the OAuth credential on the wire for the "Box" connector.
import fs from 'node:fs';
import path from 'node:path';

const GATEWAY = (process.env.BOX_GATEWAY ||
  'http://sprite.internal/v1/gateway/box/Oebf-8o5HkqRujbrP_WW9Q').replace(/\/$/, '');
const ROOT_NAME = process.env.BOX_ROOT_FOLDER || 'Leftover Legacy';
const CACHE_FILE = path.join(process.env.LL_DATA_DIR || path.join(process.env.HOME || '/tmp', '.leftover-legacy'), 'box-ids.json');

let ids = {}; // virtual path -> {type, id}
try { ids = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { /* fresh */ }
function persistIds() {
  try { fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true }); fs.writeFileSync(CACHE_FILE, JSON.stringify(ids)); } catch { }
}

async function api(method, p, body, extraHeaders = {}) {
  const res = await fetch(GATEWAY + p, {
    method,
    headers: body && !(body instanceof FormData) ? { 'content-type': 'application/json', ...extraHeaders } : extraHeaders,
    body: body ? (body instanceof FormData ? body : JSON.stringify(body)) : undefined,
    redirect: 'follow',
  });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!res.ok) {
    const err = new Error(`Box ${method} ${p} -> ${res.status}: ${json.message || json.code || text.slice(0, 200)}`);
    err.status = res.status; err.body = json; throw err;
  }
  return json;
}

export async function rootId() {
  if (ids['/']) return ids['/'].id;
  const items = await api('GET', `/2.0/folders/0/items?fields=id,name,type&limit=1000`);
  let f = items.entries.find(e => e.type === 'folder' && e.name === ROOT_NAME);
  if (!f) f = await api('POST', '/2.0/folders', { name: ROOT_NAME, parent: { id: '0' } });
  ids['/'] = { type: 'folder', id: f.id }; persistIds();
  return f.id;
}

async function listFolder(folderId) {
  const out = [];
  let offset = 0;
  for (;;) {
    const r = await api('GET', `/2.0/folders/${folderId}/items?fields=id,name,type,size,modified_at&limit=1000&offset=${offset}`);
    out.push(...r.entries);
    offset += r.entries.length;
    if (offset >= r.total_count || r.entries.length === 0) break;
  }
  return out;
}

// Resolve (and optionally create) the folder for a virtual dir like "fridge" or "".
const folderLocks = new Map();
async function folderFor(dir, create = true) {
  dir = (dir || '').replace(/^\/+|\/+$/g, '');
  if (ids[dir]?.type === 'folder' || !dir) return folderForUnlocked(dir, create);
  // serialize lookups/creates of the same folder so parallel uploads don't race
  const prev = folderLocks.get(dir) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => folderForUnlocked(dir, create));
  folderLocks.set(dir, next);
  try { return await next; } finally { if (folderLocks.get(dir) === next) folderLocks.delete(dir); }
}
async function folderForUnlocked(dir, create) {
  if (!dir) return rootId();
  if (ids[dir]?.type === 'folder') return ids[dir].id;
  const parts = dir.split('/');
  let parentId = await rootId();
  let acc = '';
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    if (ids[acc]?.type === 'folder') { parentId = ids[acc].id; continue; }
    const entries = await listFolder(parentId);
    let f = entries.find(e => e.type === 'folder' && e.name === part);
    if (!f) {
      if (!create) return null;
      try { f = await api('POST', '/2.0/folders', { name: part, parent: { id: parentId } }); }
      catch (e) {
        if (e.status === 409) { const c = e.body?.context_info?.conflicts; f = { id: Array.isArray(c) ? c[0]?.id : c?.id }; if (!f.id) throw e; }
        else throw e;
      }
    }
    ids[acc] = { type: 'folder', id: f.id }; parentId = f.id;
  }
  persistIds();
  return parentId;
}

function split(vpath) {
  vpath = vpath.replace(/^\/+/, '');
  const i = vpath.lastIndexOf('/');
  return i < 0 ? ['', vpath] : [vpath.slice(0, i), vpath.slice(i + 1)];
}

function safeName(name) {
  return String(name).replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'untitled';
}

async function findFile(vpath) {
  if (ids[vpath]?.type === 'file') return ids[vpath].id;
  const [dir, name] = split(vpath);
  const folderId = await folderFor(dir, false);
  if (!folderId) return null;
  const entries = await listFolder(folderId);
  const f = entries.find(e => e.type === 'file' && e.name === name);
  if (f) { ids[vpath] = { type: 'file', id: f.id }; persistIds(); return f.id; }
  return null;
}

/** Write (create or new version) a file at a virtual path under the root folder. */
export async function writeFile(vpath, content, contentType = 'text/plain') {
  const [dir, rawName] = split(vpath);
  const name = safeName(rawName);
  const full = dir ? `${dir}/${name}` : name;
  const blob = content instanceof Uint8Array || Buffer.isBuffer(content)
    ? new Blob([content], { type: contentType })
    : new Blob([String(content)], { type: contentType });
  let fileId = await findFile(full);
  const doUpload = async (existingId) => {
    const fd = new FormData();
    if (existingId) {
      fd.append('attributes', JSON.stringify({ name }));
      fd.append('file', blob, name);
      return api('POST', `/upload/files/${existingId}/content`, fd);
    }
    const parentId = await folderFor(dir, true);
    fd.append('attributes', JSON.stringify({ name, parent: { id: parentId } })); // attributes BEFORE file
    fd.append('file', blob, name);
    return api('POST', `/upload/files/content`, fd);
  };
  let r;
  try { r = await doUpload(fileId); }
  catch (e) {
    if (e.status === 409 && e.body?.context_info?.conflicts?.id) {
      fileId = e.body.context_info.conflicts.id; r = await doUpload(fileId);
    } else if (e.status === 404 && fileId) { delete ids[full]; fileId = null; r = await doUpload(null); }
    else throw e;
  }
  const entry = r.entries?.[0] || r;
  ids[full] = { type: 'file', id: entry.id }; persistIds();
  return { path: full, id: entry.id, size: entry.size, url: `https://app.box.com/file/${entry.id}` };
}

/** Read a text file at a virtual path. Returns null if missing. */
export async function readFile(vpath) {
  const fileId = await findFile(vpath.replace(/^\/+/, ''));
  if (!fileId) return null;
  const res = await fetch(`${GATEWAY}/2.0/files/${fileId}/content`, { redirect: 'follow' });
  if (res.status === 404) { delete ids[vpath]; persistIds(); return null; }
  if (!res.ok) throw new Error(`Box read ${vpath} -> ${res.status}`);
  return await res.text();
}

/** List a virtual directory. */
export async function list(dir = '') {
  const folderId = await folderFor(dir, false);
  if (!folderId) return [];
  const entries = await listFolder(folderId);
  return entries.map(e => ({ name: e.name, type: e.type, id: e.id, size: e.size, modified_at: e.modified_at, url: `https://app.box.com/${e.type === 'folder' ? 'folder' : 'file'}/${e.id}` }));
}

/** Recursive tree (2 levels) for the UI. */
export async function tree() {
  const top = await list('');
  const out = [];
  for (const e of top) {
    if (e.type === 'folder') {
      const kids = await list(e.name);
      out.push({ ...e, children: kids.sort((a, b) => (b.modified_at || '').localeCompare(a.modified_at || '')) });
    } else out.push(e);
  }
  return out;
}

export async function me() { return api('GET', '/2.0/users/me?fields=name,login'); }
export const gatewayHost = new URL(GATEWAY).host;
