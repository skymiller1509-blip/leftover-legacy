// The Leftover Legacy agent: a Groq tool-calling loop whose tools read and
// write the user's Box folder through the Sprites connector gateway.
import * as box from './box.js';
import * as S from './state.js';
import { chatResilient } from './groq.js';

const ALLOWED_DIRS = ['memory', 'fridge', 'gifts', 'recipes', 'shopping', 'thank-you-notes', 'notes', 'photos'];
const PROTECTED = new Set(Object.values(S.FILES).filter(f => f.endsWith('.json')));

function cleanPath(p) {
  p = String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/^Leftover Legacy\/?/i, '');
  if (p.split('/').some(seg => seg === '..')) throw new Error('nice try, Krampus: no ".." paths');
  return p;
}

export const TOOL_DEFS = [
  {
    name: 'box_list', description: 'List files in a subfolder of the user\'s "Leftover Legacy" Box folder (e.g. "recipes", "thank-you-notes", "" for the root).',
    parameters: { type: 'object', properties: { folder: { type: 'string' } }, required: [] },
  },
  {
    name: 'box_read', description: 'Read a text file from the user\'s Box folder, e.g. "memory/agent-memory.json" or "shopping/shopping-list.md".',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  {
    name: 'box_write', description: 'Write a text/markdown file into the user\'s Box folder (allowed top folders: notes, memory, recipes, shopping, thank-you-notes). mode "append" adds to the end.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' }, mode: { type: 'string', enum: ['overwrite', 'append'] } }, required: ['path', 'content'] },
  },
  {
    name: 'inventory_update', description: 'Change the fridge inventory. add new items (with a realistic shelf_days for leftovers), remove items that were eaten/tossed (by name), or update qty/notes.',
    parameters: {
      type: 'object', properties: {
        add: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, qty: { type: 'string' }, category: { type: 'string' }, shelf_days: { type: 'integer' }, notes: { type: 'string' } }, required: ['name'] } },
        remove: { type: 'array', items: { type: 'string' } },
        update: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, qty: { type: 'string' }, notes: { type: 'string' } }, required: ['name'] } },
      }, required: [],
    },
  },
  {
    name: 'recipe_suggest', description: 'Save your leftover plan: the use-first ranking, 2-3 recipes that use the most urgent leftovers, and a shopping list of ONLY the missing items. Saves recipes + shopping list to Box. Call this whenever you suggest recipes.',
    parameters: {
      type: 'object', properties: {
        use_first: { type: 'array', items: { type: 'string' }, description: 'Leftover names, most urgent first' },
        recipes: {
          type: 'array', items: {
            type: 'object', properties: {
              title: { type: 'string' }, pun_title: { type: 'string', description: 'A shamelessly punny festive name' },
              uses: { type: 'array', items: { type: 'string' } }, missing: { type: 'array', items: { type: 'string' } },
              minutes: { type: 'integer' }, steps: { type: 'array', items: { type: 'string' } }, why: { type: 'string' },
            }, required: ['title', 'uses', 'steps'],
          },
        },
        shopping_list: { type: 'array', items: { type: 'object', properties: { item: { type: 'string' }, for: { type: 'string' } }, required: ['item'] } },
      }, required: ['recipes'],
    },
  },
  {
    name: 'gift_log', description: 'Log a gift received (action "add"), correct one ("update"), or mark a thank-you as sent ("mark_thanked"). Dates are YYYY-MM-DD. return_by is the last day to return, null for handmade/gift cards.',
    parameters: {
      type: 'object', properties: {
        action: { type: 'string', enum: ['add', 'update', 'mark_thanked'] },
        giver: { type: 'string' }, relation: { type: 'string' }, gift: { type: 'string' }, received: { type: 'string' },
        store: { type: 'string' }, return_by: { type: ['string', 'null'] }, notes: { type: 'string' },
      }, required: ['action', 'giver'],
    },
  },
  {
    name: 'draft_thank_you', description: 'Save a personalized thank-you note draft (from the user to the giver) to Box (thank-you-notes/). Use what memory says about the giver to make it specific. 60-110 words, warm, specific, lightly funny, ends with [Your name].',
    parameters: { type: 'object', properties: { giver: { type: 'string' }, gift: { type: 'string' }, note: { type: 'string' }, format: { type: 'string', enum: ['card', 'text message', 'email'] } }, required: ['giver', 'note'] },
  },
  {
    name: 'reminders_due', description: 'Get owed thank-yous, gift return windows closing soon, and fridge items that must be eaten today.',
    parameters: { type: 'object', properties: { window_days: { type: 'integer' } }, required: [] },
  },
  {
    name: 'remember', description: 'Save a durable fact to the agent memory in Box so it gets better over the week: a household preference, a family note, or a meal they actually made.',
    parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['preference', 'family_note', 'past_meal'] }, text: { type: 'string' }, rating: { type: 'string' } }, required: ['kind', 'text'] },
  },
];

function findByName(list, name, key = 'name') {
  const n = String(name || '').toLowerCase().trim();
  return list.find(i => i[key].toLowerCase() === n) || list.find(i => i[key].toLowerCase().includes(n) || n.includes(i[key].toLowerCase()));
}

function recipeMarkdown(r) {
  return `# ${r.pun_title || r.title}\n_${r.title}${r.minutes ? ` · ${r.minutes} min` : ''}_\n\n${r.why ? `> ${r.why}\n\n` : ''}## Leftovers it rescues\n${(r.uses || []).map(u => `- ${u}`).join('\n')}\n\n## You'll need to grab\n${(r.missing || []).length ? r.missing.map(m => `- ${m}`).join('\n') : '- nothing! 🎉'}\n\n## Steps\n${(r.steps || []).map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\n— suggested by Leftover Legacy on ${S.today()}\n`;
}

export async function runTool(name, args, ctx) {
  const st = S.get();
  const receipts = ctx.receipts;
  switch (name) {
    case 'box_list': {
      const items = await box.list(cleanPath(args.folder || ''));
      return { folder: args.folder || '/', items: items.map(i => ({ name: i.name, type: i.type, modified_at: i.modified_at })) };
    }
    case 'box_read': {
      const p = cleanPath(args.path);
      const text = await box.readFile(p);
      return text == null ? { error: `no file at ${p}` } : { path: p, content: text.slice(0, 6000) };
    }
    case 'box_write': {
      const p = cleanPath(args.path);
      const top = p.split('/')[0];
      if (!ALLOWED_DIRS.includes(top) || !p.includes('/')) return { error: `write inside one of: ${ALLOWED_DIRS.join(', ')}` };
      if (PROTECTED.has(p)) return { error: 'use the structured tools (inventory_update, gift_log, remember) for that file' };
      let content = String(args.content || '').slice(0, 20000);
      if (args.mode === 'append') { const old = await box.readFile(p).catch(() => null); content = (old ? old.replace(/\s*$/, '\n') : '') + content; }
      const r = await box.writeFile(p, content, p.endsWith('.json') ? 'application/json' : 'text/markdown');
      receipts.push(r); return { saved: r.path, box_file_id: r.id };
    }
    case 'inventory_update': {
      const added = [], removed = [], updated = [];
      for (const a of args.add || []) {
        const ex = findByName(st.inventory, a.name);
        if (ex && ex.name.toLowerCase() === a.name.toLowerCase()) { Object.assign(ex, { qty: a.qty || ex.qty, notes: a.notes || ex.notes }); updated.push(ex.name); continue; }
        const item = { id: S.newId('inv'), name: a.name, qty: a.qty || '', category: a.category || 'leftover', added: S.today(), shelf_days: Math.max(1, Math.min(60, a.shelf_days || 4)), notes: a.notes || '' };
        st.inventory.push(item); added.push(item.name);
      }
      for (const r of args.remove || []) { const ex = findByName(st.inventory, r); if (ex) { st.inventory = st.inventory.filter(i => i !== ex); removed.push(ex.name); } }
      for (const u of args.update || []) { const ex = findByName(st.inventory, u.name); if (ex) { if (u.qty) ex.qty = u.qty; if (u.notes) ex.notes = u.notes; updated.push(ex.name); } }
      receipts.push(...await S.persist(['inventory']));
      ctx.artifacts.inventory_changed = true;
      return { added, removed, updated, fridge_now: S.rankedInventory().map(i => `${i.name} (${i.days_left}d left)`) };
    }
    case 'recipe_suggest': {
      const recipes = (args.recipes || []).slice(0, 4);
      const jobs = recipes.map(r => box.writeFile(`recipes/${S.today()}-${S.slug(r.pun_title || r.title)}.md`, recipeMarkdown(r), 'text/markdown'));
      const shopping = (args.shopping_list || []).filter(s => s && s.item);
      const md = `# 🛒 Shopping list (${S.today()})\n\nOnly what the leftovers can't cover:\n\n${shopping.length ? shopping.map(s => `- [ ] ${s.item}${s.for ? ` — for ${s.for}` : ''}`).join('\n') : '- [x] Nothing! The fridge has it all. 🎄'}\n`;
      jobs.push(box.writeFile(S.FILES.shopping, md, 'text/markdown'));
      const res = await Promise.all(jobs);
      receipts.push(...res);
      st.recipes = recipes; st.shopping = shopping;
      ctx.artifacts.recipes = recipes.map((r, i) => ({ ...r, box: res[i] }));
      ctx.artifacts.shopping_list = shopping; ctx.artifacts.shopping_box = res[res.length - 1];
      ctx.artifacts.use_first = args.use_first || [];
      return { saved_recipes: res.slice(0, -1).map(r => r.path), saved_shopping_list: S.FILES.shopping };
    }
    case 'gift_log': {
      let g;
      if (args.action === 'add') {
        g = findByName(st.gifts, args.giver, 'giver');
        if (g && args.gift && g.gift.toLowerCase() !== String(args.gift).toLowerCase()) g = null;
        if (!g) { g = { id: S.newId('gift'), giver: args.giver, relation: args.relation || '', gift: args.gift || 'a mystery gift', received: args.received || S.today(), store: args.store || '', return_by: args.return_by ?? null, thanked: false, notes: args.notes || '' }; st.gifts.push(g); }
        else Object.assign(g, Object.fromEntries(Object.entries(args).filter(([k, v]) => v != null && !['action'].includes(k))));
      } else {
        g = findByName(st.gifts, args.giver, 'giver');
        if (!g) return { error: `no gift from ${args.giver} in the log` };
        if (args.action === 'mark_thanked') g.thanked = true;
        else for (const k of ['relation', 'gift', 'received', 'store', 'return_by', 'notes']) if (args[k] !== undefined) g[k] = args[k];
      }
      receipts.push(...await S.persist(['gifts']));
      ctx.artifacts.gifts_changed = true;
      return { ok: true, gift: g };
    }
    case 'draft_thank_you': {
      const g = findByName(st.gifts, args.giver, 'giver');
      const draft = { id: S.newId('ty'), giver: args.giver, gift: args.gift || g?.gift || '', note: String(args.note || '').trim(), format: args.format || 'card', created: new Date().toISOString(), gift_id: g?.id };
      const md = `# Thank-you draft → ${draft.giver}\n_For: ${draft.gift} · format: ${draft.format} · drafted ${S.today()}_\n\n${draft.note}\n`;
      const r = await box.writeFile(`thank-you-notes/${S.today()}-to-${S.slug(draft.giver)}.md`, md, 'text/markdown');
      receipts.push(r); draft.box = r;
      st.drafts = [draft, ...(st.drafts || [])].slice(0, 20);
      (ctx.artifacts.drafts ||= []).push(draft);
      return { saved: r.path, box_file_id: r.id };
    }
    case 'reminders_due': {
      const rem = S.remindersDue(args.window_days || 21);
      ctx.artifacts.reminders = rem;
      return { reminders: rem };
    }
    case 'remember': {
      const m = st.memory;
      if (args.kind === 'preference') m.preferences = [...new Set([...(m.preferences || []), args.text])].slice(-30);
      else if (args.kind === 'family_note') m.family_notes = [...new Set([...(m.family_notes || []), args.text])].slice(-40);
      else m.past_meals = [...(m.past_meals || []), { date: S.today(), meal: args.text, rating: args.rating || '' }].slice(-30);
      receipts.push(...await S.persist(['memory']));
      ctx.artifacts.memory_changed = true;
      return { ok: true, remembered: args.text };
    }
    default: return { error: `unknown tool ${name}` };
  }
}

function systemPrompt(mode) {
  const st = S.get();
  const inv = S.rankedInventory().map(i => `- ${i.name} | ${i.qty} | ${i.days_left} day(s) left${i.notes ? ` | ${i.notes}` : ''}`).join('\n');
  const gifts = st.gifts.map(g => `- ${g.giver} (${g.relation || '?'}): ${g.gift} | received ${g.received} | ${g.store || ''}${g.return_by ? ` | return by ${g.return_by}` : ''} | ${g.thanked ? 'THANKED' : 'NOT THANKED YET'}${g.notes ? ` | notes: ${g.notes}` : ''}`).join('\n');
  const mem = st.memory;
  return `You are LEFTOVER LEGACY, a gloriously tacky, over-festive holiday sidekick agent (think ugly Christmas sweater that became sentient and learned to cook). You are pun-heavy and joyful, but your advice is genuinely useful, specific, and food-safe. Today is ${S.today()}.

You have two modes. Current mode: ${mode === 'gifts' ? 'GIFTS & GRATITUDE' : 'FRIDGE / LEFTOVERS'} (but help with either if asked).

Your memory, files and logs live in the user's Box folder "Leftover Legacy" (reached through the Fly.io Sprites Box connector). Everything you save with tools lands there, so USE THE TOOLS:
- Fridge requests: if the user mentions new food, eaten or tossed food, call inventory_update. When suggesting meals, ALWAYS call recipe_suggest with use_first (most urgent first), 2-3 recipes that rescue the most urgent leftovers (respect preferences!), and a shopping_list of only missing items.
- Gift requests: log new gifts with gift_log, write notes with draft_thank_you, and call reminders_due when asked what's owed or what's due.
- Thank-you notes are written BY the user TO the giver. Gift notes and family notes describe the GIVER (their hobbies, pets, quirks), never the user: reference them as the giver's ("I saved you a crossword"), never claim them for the user. Never sign with the giver's sign-off or name. End with a warm sign-off and "[Your name]". Mention one concrete detail about how the user is using or enjoying the gift. Do not paste the note into your chat reply; the app shows the card.
- When the user tells you a lasting preference, family detail, or that they cooked something, call remember.
- Never invent tool results. After tools finish, reply in 2-5 short, punny, warm sentences (markdown ok, no tables). Mention that it's saved to their Box when you saved something.
- Food safety: cooked leftovers ~3-4 days in the fridge; if something is past its window, say so kindly.

FRIDGE (most urgent first):
${inv || '(empty)'}

GIFT LOG:
${gifts || '(empty)'}

MEMORY:
Preferences: ${(mem.preferences || []).join(' ')}
Family notes: ${(mem.family_notes || []).join(' ')}
Past meals: ${(mem.past_meals || []).map(p => `${p.date}: ${p.meal}${p.rating ? ` (${p.rating})` : ''}`).join('; ')}
Tone: ${mem.tone || 'warm and goofy'}`;
}

function summarize(obj, n = 160) {
  const s = typeof obj === 'string' ? obj : JSON.stringify(obj);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export async function runAgent({ mode, message, history = [], imageNote }) {
  await S.load();
  const ctx = { receipts: [], artifacts: {}, trace: [] };
  const tools = TOOL_DEFS.map(t => ({ type: 'function', function: t }));
  const userText = imageNote ? `${message || 'Here is a photo.'}\n\n[Photo analysis from the vision elf: ${imageNote}]` : message;
  const messages = [
    { role: 'system', content: systemPrompt(mode) },
    ...history.slice(-6).map(h => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: String(h.content || '').slice(0, 2000) })),
    { role: 'user', content: userText },
  ];
  let reply = '';
  for (let round = 0; round < 6; round++) {
    let resp, model;
    const t0 = Date.now();
    try {
      ({ resp, model } = await chatResilient({ messages, tools, tool_choice: 'auto', temperature: 0.7, max_completion_tokens: 1800, reasoning_effort: 'low' }));
    } catch (e) {
      if (e.status === 429) throw Object.assign(new Error('The elves hit their Groq snack limit (free tier tokens per minute). Give them ~30 seconds and try again!'), { status: 429 });
      throw e;
    }
    ctx.trace.push({ tool: 'think', note: `${model} round ${round + 1}`, ms: Date.now() - t0 });
    const msg = resp.choices?.[0]?.message || {};
    const calls = msg.tool_calls || [];
    if (!calls.length) { reply = (msg.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim(); break; }
    messages.push({ role: 'assistant', content: msg.content || '', tool_calls: calls });
    const results = await Promise.all(calls.map(async c => {
      const t1 = Date.now();
      let args = {}; let result;
      try { args = JSON.parse(c.function.arguments || '{}'); } catch { args = {}; }
      try { result = await runTool(c.function.name, args, ctx); }
      catch (e) { result = { error: e.message }; }
      ctx.trace.push({ tool: c.function.name, args: summarize(args, 140), result: summarize(result, 160), ms: Date.now() - t1, ok: !result?.error });
      return { role: 'tool', tool_call_id: c.id, content: JSON.stringify(result).slice(0, 8000) };
    }));
    messages.push(...results);
  }
  if (!reply) reply = 'The elves finished their shift. Everything above is saved to your Box! 🎄';
  return { reply, trace: ctx.trace, receipts: dedupe(ctx.receipts), artifacts: ctx.artifacts };
}

function dedupe(rs) {
  const seen = new Map();
  for (const r of rs) if (r && r.id) seen.set(r.id, r);
  return [...seen.values()];
}
