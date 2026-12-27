// The agent's world: fridge inventory, gift log and light memory.
// Box is the source of truth; a local copy is kept only as a warm cache so a
// waking Sprite can answer instantly.
import fs from 'node:fs';
import path from 'node:path';
import * as box from './box.js';

const DATA_DIR = process.env.LL_DATA_DIR || path.join(process.env.HOME || '/tmp', '.leftover-legacy');
const CACHE = path.join(DATA_DIR, 'state-cache.json');

export const FILES = {
  inventory: 'fridge/inventory.json',
  gifts: 'gifts/gift-log.json',
  memory: 'memory/agent-memory.json',
  shopping: 'shopping/shopping-list.md',
};

export function today() { return new Date().toISOString().slice(0, 10); }
export function daysAgo(n) { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); }
export function daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }
export function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'item'; }
let idc = 0;
export function newId(prefix) { return `${prefix}_${Date.now().toString(36)}${(idc++).toString(36)}`; }

export function seedState() {
  const inv = [
    ['Leftover roast turkey', '~1.5 lb, sliced', 'protein', 2, 4, 'Dark + white meat'],
    ['Stuffing', 'half a casserole dish', 'side', 2, 3, 'Sage + sausage'],
    ['Turkey gravy', '1 cup', 'sauce', 2, 3, ''],
    ['Eggnog', 'a third of a carton', 'drink', 4, 5, 'Opened Dec 23'],
    ['Mashed potatoes', '2 cups', 'side', 2, 4, 'Extra buttery'],
    ['Cranberry sauce', '1 can-shaped log', 'sauce', 2, 10, 'Still has the can ridges'],
    ['Half an onion', '1/2 yellow onion, wrapped', 'veg', 3, 7, ''],
    ['Green bean casserole', 'a few scoops', 'side', 2, 5, 'Crispy onions went soggy'],
    ['Brie', 'half a wheel', 'dairy', 3, 7, ''],
    ['Dinner rolls', '5 rolls', 'bread', 2, 4, 'Slightly sad'],
    ['Eggs', '3 eggs', 'dairy', 10, 21, ''],
    ['Brussels sprouts', 'a handful, raw', 'veg', 4, 6, ''],
  ].map(([name, qty, category, ago, shelf, notes]) => ({ id: newId('inv'), name, qty, category, added: daysAgo(ago), shelf_days: shelf, notes }));

  const gifts = [
    { giver: 'Aunt Carol', relation: 'aunt', gift: 'Hand-knit reindeer sweater with a light-up nose', received: '2026-12-25', store: 'handmade', return_by: null, thanked: false, notes: 'Has three cats (Mittens, Biscuit and Sir Purrcival) and does the Sunday crossword in pen. Signs her own cards "XOXO, Carol". The sweater nose has 3 blink speeds.' },
    { giver: 'Cousin Dev', relation: 'cousin', gift: 'Bluetooth karaoke microphone', received: '2026-12-25', store: 'Best Buy', return_by: '2027-01-15', thanked: false, notes: 'We sang Mariah Carey at midnight. Dev is vegetarian.' },
    { giver: 'Grandma June', relation: 'grandma', gift: '$50 gift card + a card with a crisp $5 bill', received: '2026-12-24', store: 'Target gift card', return_by: null, thanked: true, notes: 'Thanked her by phone on Christmas Eve. Prefers handwritten notes.' },
    { giver: 'Uncle Ray', relation: 'uncle', gift: '12-pack of novelty taco socks', received: '2026-12-25', store: 'Target', return_by: '2027-01-24', thanked: false, notes: 'Tells the same fishing story every year. Big Packers fan.' },
    { giver: 'Priya', relation: 'best friend', gift: 'Air fryer (the fancy one with a window)', received: '2026-12-26', store: 'Amazon', return_by: '2027-01-31', thanked: false, notes: 'Already sent her a photo of air-fried stuffing bites.' },
  ].map(g => ({ id: newId('gift'), ...g }));

  const memory = {
    preferences: [
      'Household skips mushrooms.',
      'Likes a little heat: hot sauce goes on everything.',
      'Weeknight dinners should take 25 minutes or less.',
    ],
    family_notes: [
      'Aunt Carol has three cats and does the Sunday crossword in pen.',
      'Cousin Dev is vegetarian.',
      'Grandma June prefers handwritten notes.',
    ],
    past_meals: [
      { date: daysAgo(1), meal: 'Turkey-cranberry sliders on dinner rolls', rating: 'loved it' },
    ],
    tone: 'warm, a little goofy, never cheesy-fake',
  };
  return { inventory: inv, gifts, memory, recipes: [], drafts: [], shopping: [], updated: new Date().toISOString() };
}

let state = null;
let loading = null;

function saveCache() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(CACHE, JSON.stringify(state)); } catch { }
}

export async function load() {
  if (state) return state;
  if (loading) return loading;
  loading = (async () => {
    try { state = JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { state = null; }
    if (!state) {
      try {
        const [inv, gifts, mem] = await Promise.all([box.readFile(FILES.inventory), box.readFile(FILES.gifts), box.readFile(FILES.memory)]);
        if (inv && gifts && mem) {
          state = { ...seedState(), inventory: JSON.parse(inv), gifts: JSON.parse(gifts), memory: JSON.parse(mem) };
        }
      } catch (e) { console.error('Box load failed, seeding:', e.message); }
    }
    if (!state) { state = seedState(); await persist(['inventory', 'gifts', 'memory']).catch(e => console.error(e.message)); }
    saveCache();
    return state;
  })();
  try { return await loading; } finally { loading = null; }
}

export function get() { return state; }

/** Save the named parts to Box. Returns list of Box receipts. */
export async function persist(parts) {
  state.updated = new Date().toISOString();
  saveCache();
  const jobs = [];
  for (const p of parts) {
    if (p === 'inventory') jobs.push(box.writeFile(FILES.inventory, JSON.stringify(state.inventory, null, 2), 'application/json'));
    if (p === 'gifts') jobs.push(box.writeFile(FILES.gifts, JSON.stringify(state.gifts, null, 2), 'application/json'));
    if (p === 'memory') jobs.push(box.writeFile(FILES.memory, JSON.stringify(state.memory, null, 2), 'application/json'));
  }
  return Promise.all(jobs);
}

export async function reset() {
  state = seedState();
  const receipts = await persist(['inventory', 'gifts', 'memory']);
  receipts.push(await box.writeFile(FILES.shopping, '# Shopping list\n\n_(empty — the fridge elves are resting)_\n', 'text/markdown'));
  return receipts;
}

export function rankedInventory() {
  const t = today();
  return [...(state?.inventory || [])].map(i => {
    const age = Math.max(0, daysBetween(i.added, t));
    const days_left = (i.shelf_days ?? 5) - age;
    let urgency = 'chill';
    if (days_left <= 0) urgency = 'toss-or-today';
    else if (days_left <= 1) urgency = 'use-today';
    else if (days_left <= 3) urgency = 'use-soon';
    return { ...i, age_days: age, days_left, urgency };
  }).sort((a, b) => a.days_left - b.days_left);
}

export function remindersDue(windowDays = 21) {
  const t = today();
  const owed = state.gifts.filter(g => !g.thanked).map(g => ({
    type: 'thank_you_owed', giver: g.giver, gift: g.gift, gift_id: g.id,
    days_since: Math.max(0, daysBetween(g.received, t)),
    message: `You still owe ${g.giver} a thank-you for the ${g.gift.toLowerCase()}.`,
  }));
  const returns = state.gifts.filter(g => g.return_by).map(g => ({
    type: 'return_window', giver: g.giver, gift: g.gift, gift_id: g.id, store: g.store,
    return_by: g.return_by, days_left: daysBetween(t, g.return_by),
  })).filter(r => r.days_left >= 0 && r.days_left <= windowDays)
    .map(r => ({ ...r, message: `Return window for ${r.gift} (${r.store}) closes ${r.return_by}: ${r.days_left} day${r.days_left === 1 ? '' : 's'} left.` }));
  const fridge = rankedInventory().filter(i => i.days_left <= 1).map(i => ({
    type: 'fridge', item: i.name, days_left: i.days_left,
    message: i.days_left <= 0 ? `${i.name} is past its prime: eat it today or say goodbye.` : `${i.name} needs eating today.`,
  }));
  return [...owed, ...returns.sort((a, b) => a.days_left - b.days_left), ...fridge];
}
