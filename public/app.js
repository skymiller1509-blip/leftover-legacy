// Leftover Legacy front-end. Vanilla JS, no build step.
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1<i>$2</i>').split(/\n{2,}/).map(p => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');

let mode = 'fridge';
let state = null;
let history = [];
let photo = null;
let busy = false;

const CHIPS = {
  fridge: [
    'What should I cook tonight? Use what dies first.',
    'I just ate the stuffing. Add half a pumpkin pie and a tub of whipped cream.',
    'Cousin Dev is coming for lunch, something vegetarian please',
    'Brunch for 4 tomorrow with what we have?',
  ],
  gifts: [
    'Draft a thank-you card for Aunt Carol',
    'Who do I still owe a thank-you?',
    'Log it: my neighbor Mrs. Okafor gave me a tin of shortbread cookies today',
    'Which returns are closing soon?',
  ],
};
const PLACEHOLDER = { fridge: "Tell me what's in the fridge… (or snap a photo 📸)", gifts: 'Who gave you what? (or snap the gift tag / receipt 📸)' };
const THINKING = {
  fridge: ['The elves are rummaging through the crisper drawer…', 'Sniff-testing the gravy…', 'Consulting the Ghost of Leftovers Past…', 'Ranking leftovers by imminent doom…'],
  gifts: ['Sharpening the glitter pens…', 'Checking the Nice List twice…', 'Reading tiny gift tags with a magnifying glass…', 'Practicing heartfelt sincerity…'],
};
const MAGNET_PINS = ['#c8102e', '#0f5c3f', '#ffcc33', '#ff5fa2', '#3aa0ff'];

async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms); }
const rot = (seed) => ((Math.sin(seed * 9301 + 49297) * 233280) % 1) * 4 - 2;

function daysLabel(d) {
  if (d <= 0) return '💀 EAT TODAY OR TOSS';
  if (d === 1) return '⏰ 1 day left!';
  return `${d} days left`;
}

function renderMagnets(fresh = false) {
  const inv = state.inventory;
  $('#fridgeCount').textContent = inv.length;
  $('#magnets').innerHTML = inv.length ? inv.map((i, idx) => `
    <div class="magnet u-${i.urgency}${fresh ? ' fresh' : ''}" style="--r:${rot(idx + i.name.length).toFixed(2)}deg;--pin:${MAGNET_PINS[idx % 5]};animation-delay:${idx * 40}ms" title="${esc(i.notes || '')}">
      ${idx < 3 ? `<span class="rank">${idx + 1}</span>` : ''}
      <div class="m-name">${esc(i.name)}</div>
      <div class="m-qty">${esc(i.qty)}</div>
      <span class="m-days">${daysLabel(i.days_left)}</span>
    </div>`).join('') : '<p>The fridge is empty. Either you are a leftover legend or it is time to shop. 🛒</p>';
}

function renderGifts() {
  const t = state.today;
  $('#giftTags').innerHTML = state.gifts.map((g, idx) => {
    const left = g.return_by ? Math.round((Date.parse(g.return_by) - Date.parse(t)) / 86400000) : null;
    return `<div class="tag" style="--r:${rot(idx + 3).toFixed(2)}deg">
      <span class="stamp ${g.thanked ? 'done' : 'owed'}">${g.thanked ? 'THANKED ✓' : 'OWES THANKS'}</span>
      <div class="t-giver">${esc(g.giver)}</div>
      <div class="t-rel">${esc(g.relation || '')}</div>
      <div class="t-gift">🎁 ${esc(g.gift)}</div>
      <div class="t-meta">Received ${esc(g.received)}${g.store ? ` · ${esc(g.store)}` : ''}</div>
      ${left !== null ? `<span class="countdown ${left <= 7 ? 'hot' : ''}">${left >= 0 ? `↩︎ return by ${esc(g.return_by)} (${left}d)` : 'return window closed'}</span>` : ''}
      <div class="t-actions">
        ${g.thanked ? '' : `<button class="btn" data-draft="${esc(g.giver)}">✍️ Draft thank-you</button>`}
        <button class="btn ${g.thanked ? 'ghost' : 'alt'}" data-thank="${g.id}" data-val="${g.thanked ? 0 : 1}">${g.thanked ? 'Undo' : '✓ Sent'}</button>
      </div>
    </div>`;
  }).join('');
  $('#nudges').innerHTML = state.reminders.length
    ? state.reminders.map(r => `<li class="t-${r.type}">${esc(r.message)}</li>`).join('')
    : '<li>You are all caught up. Grandma would be proud. 👵✨</li>';
}

function renderMemory() {
  const m = state.memory || {};
  const list = a => (a || []).length ? `<ul>${a.map(x => `<li>${esc(typeof x === 'string' ? x : `${x.date}: ${x.meal}${x.rating ? ` (${x.rating})` : ''}`)}</li>`).join('')}</ul>` : '<p class="hint">nothing yet</p>';
  $('#memory').innerHTML = `<h4>Household preferences</h4>${list(m.preferences)}<h4>Family notes</h4>${list(m.family_notes)}<h4>Meals we've made</h4>${list((m.past_meals || []).slice(-5))}
  <p class="hint" style="margin-top:10px">Stored as <code>memory/agent-memory.json</code> in Box. It gets better all week.</p>`;
}

function renderAll(fresh) { renderMagnets(fresh); renderGifts(); renderMemory(); }

function logLines(trace) {
  const log = $('#log');
  if (log.querySelector('.log-empty')) log.innerHTML = '';
  const elfNames = ['Jingles', 'Sprocket', 'Tinsel', 'Pudding', 'Figgy', 'Nutmeg', 'Crumpet', 'Gumdrop'];
  trace.forEach((t, i) => {
    const li = document.createElement('li');
    li.style.animationDelay = `${i * 70}ms`;
    if (t.tool === 'think' || t.tool === 'groq') {
      li.className = 'think';
      li.innerHTML = `🧠 <span class="tool">${esc(t.note)}</span><span class="ms">${t.ms}ms</span>`;
    } else {
      li.className = t.ok === false ? 'err' : '';
      const elf = elfNames[(t.tool.length + i) % elfNames.length];
      li.innerHTML = `🧝 Elf ${elf} ran <span class="tool">${esc(t.tool)}</span><span class="ms">${t.ms}ms</span><span class="res">${esc(t.args || '')}</span><span class="res">→ ${esc(t.result || '')}</span>`;
    }
    log.prepend(li);
  });
}

function renderReceipts(receipts) {
  if (!receipts?.length) return;
  $('#receipts').innerHTML = receipts.slice(0, 8).map(r => `<a class="receipt" href="${esc(r.url)}" target="_blank" rel="noopener">✅ <span>Saved to your Box: <b>${esc(r.path)}</b></span></a>`).join('');
  loadTree();
}

async function loadTree() {
  try {
    const { tree } = await api('/api/box/tree');
    const icon = n => n.endsWith('.json') ? '🧾' : n.endsWith('.md') ? '📝' : /\.(jpe?g|png|webp|gif)$/i.test(n) ? '🖼️' : '📄';
    $('#boxTree').innerHTML = `<div>📦 <b>Leftover Legacy/</b></div>` + tree.map(f => f.type === 'folder'
      ? `<details ${['recipes', 'thank-you-notes', 'fridge', 'gifts'].includes(f.name) ? 'open' : ''}><summary>📁 ${esc(f.name)}/ <small>(${f.children.length})</small></summary>${f.children.slice(0, 12).map(c => `<div class="f"><a href="${esc(c.url)}" target="_blank" rel="noopener">${icon(c.name)} ${esc(c.name)}</a><small>${c.modified_at ? new Date(c.modified_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</small></div>`).join('')}</details>`
      : `<div class="f"><a href="${esc(f.url)}" target="_blank" rel="noopener">${icon(f.name)} ${esc(f.name)}</a></div>`).join('');
  } catch (e) { $('#boxTree').innerHTML = `<span class="hint">Box is napping: ${esc(e.message)}</span>`; }
}

function renderResults(out) {
  const a = out.artifacts || {};
  $('#replyBox').classList.remove('hidden');
  $('#replyText').innerHTML = md(out.reply);
  const uf = $('#useFirst');
  if (a.use_first?.length) {
    uf.classList.remove('hidden');
    uf.innerHTML = `<h3>🚨 Use this first</h3><ol>${a.use_first.map(x => `<li>${esc(x)}</li>`).join('')}</ol>`;
  } else uf.classList.add('hidden');
  $('#recipes').innerHTML = (a.recipes || []).map((r, i) => `
    <article class="recipe" style="--r:${(i % 2 ? 1.2 : -1.2)}deg;animation-delay:${i * 120}ms">
      ${r.minutes ? `<span class="r-time">⏱ ${r.minutes} min</span>` : ''}
      <h3 class="r-pun">${esc(r.pun_title || r.title)}</h3>
      <div class="r-title">${esc(r.title)}</div>
      ${r.why ? `<p class="r-why">${esc(r.why)}</p>` : ''}
      <h4>RESCUES</h4><div class="tags">${(r.uses || []).map(u => `<span>${esc(u)}</span>`).join('')}</div>
      ${(r.missing || []).length ? `<h4>GRAB</h4><div class="tags missing">${r.missing.map(u => `<span>${esc(u)}</span>`).join('')}</div>` : ''}
      <h4>STEPS</h4><ol>${(r.steps || []).map(s => `<li>${esc(s)}</li>`).join('')}</ol>
      ${r.box ? `<a class="saved" href="${esc(r.box.url)}" target="_blank" rel="noopener">📦 Saved to your Box · ${esc(r.box.path)}</a>` : ''}
    </article>`).join('');
  const sh = $('#shopping');
  if (a.shopping_list) {
    sh.classList.remove('hidden');
    sh.innerHTML = `<h3>🛒 Shopping list</h3><p style="font-size:12px;margin:0 0 8px">only what the leftovers can't cover</p>${a.shopping_list.length ? a.shopping_list.map(s => `<label><input type="checkbox"><span>${esc(s.item)}${s.for ? ` <small>· ${esc(s.for)}</small>` : ''}</span></label>`).join('') : '<p>Nothing! Your fridge has it all. 🎉</p>'}${a.shopping_box ? `<a class="saved" href="${esc(a.shopping_box.url)}" target="_blank" rel="noopener">📦 Saved to your Box · ${esc(a.shopping_box.path)}</a>` : ''}`;
  } else sh.classList.add('hidden');
  $('#drafts').innerHTML = (a.drafts || []).map(d => `
    <div class="note-card">
      <div class="n-to">THANK-YOU DRAFT → ${esc(d.giver).toUpperCase()} · ${esc(d.format)}</div>
      <div class="n-body">${esc(d.note)}</div>
      <div class="n-actions">
        <button class="btn" data-copy="${esc(d.note)}">📋 Copy</button>
        ${d.gift_id ? `<button class="btn alt" data-thank="${d.gift_id}" data-val="1">✓ Mark as sent</button>` : ''}
        ${d.box ? `<a class="saved" href="${esc(d.box.url)}" target="_blank" rel="noopener">📦 Saved to your Box · ${esc(d.box.path)}</a>` : ''}
      </div>
    </div>`).join('');
  if (a.reminders && mode === 'gifts') renderGifts();
}

function setMode(m) {
  mode = m;
  document.querySelectorAll('.mode-btn').forEach(b => { const on = b.dataset.mode === m; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); });
  $('#panel-fridge').classList.toggle('hidden', m !== 'fridge');
  $('#panel-gifts').classList.toggle('hidden', m !== 'gifts');
  $('#msg').placeholder = PLACEHOLDER[m];
  $('#chips').innerHTML = CHIPS[m].map(c => `<button type="button" class="chip">${esc(c)}</button>`).join('');
  history = [];
}

async function send(text) {
  if (busy) return;
  const message = (text ?? $('#msg').value).trim();
  if (!message && !photo) { toast('Tell me something first! 🎅'); return; }
  busy = true; $('#sendBtn').disabled = true;
  const th = $('#thinking'); th.classList.remove('hidden');
  let k = 0; const lines = THINKING[mode]; $('#thinkingText').textContent = lines[0];
  const iv = setInterval(() => { $('#thinkingText').textContent = lines[++k % lines.length]; }, 1800);
  try {
    const out = await api('/api/agent', { mode, message, history, image: photo ? { dataUrl: photo } : undefined });
    history.push({ role: 'user', content: message || '(photo)' }, { role: 'assistant', content: out.reply });
    state = out.state; renderAll(!!out.artifacts?.inventory_changed);
    renderResults(out); logLines(out.trace); renderReceipts(out.receipts);
    $('#msg').value = ''; clearPhoto();
    if (out.receipts?.length) { confetti(); toast(`🎉 Saved ${out.receipts.length} file${out.receipts.length > 1 ? 's' : ''} to your Box`); }
    $('#replyBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) { toast(`🙀 ${e.message}`, 4500); }
  finally { clearInterval(iv); th.classList.add('hidden'); busy = false; $('#sendBtn').disabled = false; }
}

function clearPhoto() { photo = null; $('#photo').value = ''; $('#photoPreview').classList.add('hidden'); }
function readPhoto(file) {
  const img = new Image(); const url = URL.createObjectURL(file);
  img.onload = () => {
    const max = 1024, s = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    photo = c.toDataURL('image/jpeg', 0.82);
    $('#photoPreview img').src = photo; $('#photoPreview').classList.remove('hidden');
    URL.revokeObjectURL(url);
  };
  img.src = url;
}

// ---------- snow ----------
function snow() {
  const c = $('#snow'), ctx = c.getContext('2d');
  let W, H, flakes;
  const resize = () => { W = c.width = innerWidth; H = c.height = innerHeight; flakes = Array.from({ length: Math.min(140, Math.floor(W / 9)) }, () => ({ x: Math.random() * W, y: Math.random() * H, r: Math.random() * 3 + 1, s: Math.random() * .8 + .3, d: Math.random() * 2 * Math.PI })); };
  resize(); addEventListener('resize', resize);
  (function tick() {
    ctx.clearRect(0, 0, W, H); ctx.fillStyle = 'rgba(255,255,255,.85)';
    for (const f of flakes) { f.y += f.s; f.d += .01; f.x += Math.sin(f.d) * .5; if (f.y > H) { f.y = -5; f.x = Math.random() * W; } ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 7); ctx.fill(); }
    requestAnimationFrame(tick);
  })();
}

// ---------- confetti ----------
function confetti() {
  const c = $('#confetti'), ctx = c.getContext('2d');
  c.width = innerWidth; c.height = innerHeight;
  const colors = ['#c8102e', '#ffcc33', '#0f5c3f', '#ff5fa2', '#8fe3ff', '#ffffff'];
  const shapes = ['🎄', '⭐', '🎁', '❄️', '🍗'];
  const ps = Array.from({ length: 160 }, (_, i) => ({ x: innerWidth / 2, y: innerHeight * .35, vx: (Math.random() - .5) * 18, vy: Math.random() * -16 - 4, w: Math.random() * 8 + 6, h: Math.random() * 6 + 4, a: Math.random() * 6, va: (Math.random() - .5) * .4, col: colors[i % colors.length], emoji: i % 12 === 0 ? shapes[i % shapes.length] : null }));
  let t = 0;
  (function tick() {
    ctx.clearRect(0, 0, c.width, c.height);
    for (const p of ps) { p.vy += .45; p.vx *= .99; p.x += p.vx; p.y += p.vy; p.a += p.va; ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a);
      if (p.emoji) { ctx.font = '22px serif'; ctx.fillText(p.emoji, -11, 8); } else { ctx.fillStyle = p.col; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); } ctx.restore(); }
    if (++t < 150) requestAnimationFrame(tick); else ctx.clearRect(0, 0, c.width, c.height);
  })();
}

// ---------- events ----------
document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.classList.contains('mode-btn')) setMode(b.dataset.mode);
  else if (b.classList.contains('chip')) { $('#msg').value = b.textContent; send(b.textContent); }
  else if (b.dataset.draft) { setMode('gifts'); send(`Draft a thank-you card for ${b.dataset.draft}`); }
  else if (b.dataset.thank) {
    try { const out = await api('/api/gifts/thanked', { id: b.dataset.thank, thanked: b.dataset.val === '1' }); state = out.state; renderGifts(); renderReceipts(out.receipts); if (b.dataset.val === '1') { confetti(); toast('💌 Marked as sent. Gratitude: delivered.'); } } catch (err) { toast(err.message); }
  } else if (b.dataset.copy) { navigator.clipboard?.writeText(b.dataset.copy); toast('📋 Copied! Now add a doodle of a reindeer.'); }
});
$('#composer').addEventListener('submit', e => { e.preventDefault(); send(); });
$('#msg').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
$('#photo').addEventListener('change', e => { const f = e.target.files?.[0]; if (f) readPhoto(f); });
$('#photoClear').addEventListener('click', clearPhoto);
$('#refreshBox').addEventListener('click', loadTree);
$('#resetBtn').addEventListener('click', async () => {
  if (!confirm('Reset the demo fridge, gift log and memory? (Old recipes and notes stay in Box.)')) return;
  try { const out = await api('/api/reset', {}); state = out.state; renderAll(true); renderReceipts(out.receipts); ['#recipes', '#drafts'].forEach(s => $(s).innerHTML = ''); ['#replyBox', '#useFirst', '#shopping'].forEach(s => $(s).classList.add('hidden')); confetti(); toast('♻️ Fresh leftovers, fresh start!'); } catch (e) { toast(e.message); }
});
let tacky = 11;
$('#tackyBtn').addEventListener('click', () => {
  tacky = tacky >= 13 ? 10 : tacky + 1; $('#tackyLvl').textContent = tacky;
  document.body.classList.toggle('tacky-max', tacky >= 12); document.body.classList.toggle('calm', tacky === 10);
  confetti(); toast(tacky >= 12 ? '🚨 MAXIMUM TACK ENGAGED 🚨' : tacky === 10 ? '😌 Calm mode (still a little tacky)' : '🔔 Tackiness restored to factory 11');
});

// ---------- boot ----------
setMode('fridge');
snow();
(async () => {
  try { state = await api('/api/state'); renderAll(true); } catch (e) { toast(`Fridge door stuck: ${e.message}`); }
  loadTree();
})();
