# 🎄 Leftover Legacy

**A gloriously tacky holiday sidekick agent that rescues your leftovers, remembers every thank-you you owe, and keeps its whole memory in your Box.**
It runs on a [Fly.io Sprite](https://docs.fly.io/sprites/) and reaches Box through the **Sprites Box connector**, so the Sprite never holds a Box token.

🔗 **Live demo:** https://leftover-legacy-canu5.sprites.app
🎬 **Demo video (90 s):** https://youtu.be/1DkIZNZ0bAM
🏁 Built for [Fly.io Hack-mas 2026](https://fly.io/hackmas)

![Leftover Legacy: fridge mode](docs/screenshot-fridge.png)

---

## What it does

One agent, two modes, one ugly sweater.

### 🍗 Fridge mode: leftovers → dinner
- Tell it what's in the fridge, or **snap a photo**. A Groq vision model lists what it sees, and the agent updates the inventory.
- Every leftover becomes a **fridge magnet** with a days-left countdown. The ones about to expire get the "EAT TODAY" treatment.
- Ask "what should I cook?" and you get a **use-this-first ranking**, 2-3 **recipes with shameless pun names** that rescue the most urgent leftovers (and respect your household rules, such as "no mushrooms"), plus a **shopping list of only what's missing**.
- Recipes and the shopping list are written to Box as Markdown.

### 🎁 Gifts & gratitude: who gave what → thank-you notes
- Log gifts in plain words ("my neighbor gave me shortbread") or **photograph the gift tag or receipt**.
- **Personalized thank-you drafts** (card, text or email) that use what the agent remembers about the giver: Aunt Carol's three cats, Uncle Ray's fishing story.
- **Nice-List Nudges:** "you still owe Aunt Carol a thank-you", return windows about to close, and fridge items that need eating today.
- One-tap "✓ Sent" keeps the ledger honest.

### 🧠 Light memory that gets better all week
Household preferences, family notes and meals you actually made live in `memory/agent-memory.json` **in Box**. They go into every prompt, and the agent adds to them with its `remember` tool.

### 🛠️ Elf Workshop Log
Every tool call the agent makes (`inventory_update`, `recipe_suggest`, `draft_thank_you`, `box_write`, …) streams into a chalkboard panel with timings. Every file it saves shows up as a **"✅ Saved to your Box"** receipt plus a live tree of the Box folder.

### 🔔 Tackiness: 11
Knit-sweater header, blinking string lights, animated tinsel, falling snow, a glowing FROSTY-MATIC 3000™ fridge door, sticker cards, confetti on every save, and a Tackiness dial that goes to 13. Tacky on purpose, but still readable, accessible (it respects `prefers-reduced-motion`) and mobile-friendly.

| Gifts & gratitude | Mobile |
|---|---|
| ![Gifts mode](docs/screenshot-gifts.png) | ![Mobile](docs/screenshot-mobile.png) |

---

## Architecture

```mermaid
flowchart LR
  U["🌐 Browser<br/>(vanilla JS, no build)"] -- HTTPS --> URL["leftover-legacy-*.sprites.app<br/>public Sprite URL<br/>(wakes the Sprite on request)"]
  subgraph SPRITE["🎈 Fly.io Sprite: leftover-legacy (sleeps when idle)"]
    SVC["Sprite service 'http' :8080<br/>Node 26, zero dependencies<br/>server.js"]
    AG["Agent loop (lib/agent.js)<br/>tools: box_list · box_read · box_write<br/>inventory_update · recipe_suggest<br/>gift_log · draft_thank_you<br/>reminders_due · remember"]
    KEY[("~/.config/leftover-legacy/groq_key<br/>chmod 600, outside the repo")]
    SVC --> AG
    AG -. reads .-> KEY
  end
  URL --> SVC
  AG -- "chat + tool calls<br/>openai/gpt-oss-120b<br/>(falls back to gpt-oss-20b / qwen3.8-27b)" --> GROQ["⚡ Groq API"]
  SVC -- "photos → qwen/qwen3.8-27b vision" --> GROQ
  AG -- "http://sprite.internal/v1/gateway/box/…<br/>(no token on the Sprite)" --> GW["🔌 Sprites connector gateway<br/>injects Box OAuth credential"]
  GW --> BOX["📦 Box: /Leftover Legacy<br/>fridge/inventory.json · gifts/gift-log.json<br/>memory/agent-memory.json · recipes/*.md<br/>shopping/shopping-list.md · thank-you-notes/*.md · photos/*"]
```

**Box is the source of truth.** On a cold start the Sprite reloads the inventory, gift log and memory from Box. A small local cache only makes a warm wake answer instantly.

### Box layout written by the agent
```
Leftover Legacy/
├── fridge/inventory.json          # every leftover + shelf life
├── gifts/gift-log.json            # who gave what, return windows, thanked?
├── memory/agent-memory.json       # preferences, family notes, past meals
├── recipes/2026-12-27-gravy-train-to-flavor-town.md
├── shopping/shopping-list.md
├── thank-you-notes/2026-12-27-to-aunt-carol.md
└── photos/2026-12-27T10-30-03-757Z-fridge.jpg
```

---

## Run it on your own Sprite

You need a Sprites (Sprites 2) organization, an org token, a Box connector authorized for your Sprites, and a Groq API key.

1. **Connect Box.** In the Fly.io dashboard → Sprites → Connectors, add **Box** and allow it for your Sprite. Copy the connector's gateway URL (`http://sprite.internal/v1/gateway/box/<id>`).
2. **Deploy:**
   ```bash
   export SPRITES_TOKEN=...            # org token
   SPRITE=leftover-legacy ./scripts/deploy.sh
   ```
   The script creates the Sprite if needed, uploads the app with the filesystem API, and registers the `http` service on port 8080 (`node server.js`).
3. **Point at your Box connector:** add `"BOX_GATEWAY":"http://sprite.internal/v1/gateway/box/<id>"` to the service `env` in `scripts/deploy.sh` (the default is the author's connector).
4. **Give it a Groq key** without putting it in the repo. Either:
   - open a shell (`ssh leftover-legacy--default--<org>@sprites.dev`) and run
     `mkdir -p ~/.config/leftover-legacy && (umask 077; cat > ~/.config/leftover-legacy/groq_key)`, then paste the key, or
   - use the one-shot setup endpoint described below.
5. **Make it public** (optional):
   ```bash
   curl -X PUT https://api.sprites.dev/v1/sprites/leftover-legacy \
     -H "Authorization: Bearer $SPRITES_TOKEN" -H "Sprites-Api-Version: 2026-12-01" \
     -H "Content-Type: application/json" -d '{"url_settings":{"auth":"public"}}'
   ```
6. Optional: cap spend with `{"spend_limit":{"amount_cents":100}}` on the same endpoint.

Check it with `GET /api/selftest`. It reports whether the Groq key is installed and the models are reachable, and whether the Box connector answers. It never returns the key.

### How the Groq key got onto the Sprite (no key in code, logs or git)
Groq has no Sprites connector, so the key must live on the Sprite. To keep it out of the repo, the logs and the operator's terminal:
1. A random one-time `setup_token` file was written on the Sprite (`~/.config/leftover-legacy/setup_token`, mode 600).
2. The operator's key-injecting HTTP proxy was bound to the Sprite's hostname, so it adds the header `x-setup-groq-key: <key>` on the wire. Nobody ever typed or saw the key.
3. One `POST /__setup/groq` carrying the setup token made the app write the header value to `~/.config/leftover-legacy/groq_key` (mode 600) and **delete the setup token**. From then on the endpoint answers `410 Gone`.
4. Error messages redact anything shaped like `gsk_…`, and no endpoint returns the key.

### Configuration
| env | default |
|---|---|
| `PORT` | `8080` |
| `BOX_GATEWAY` | the author's Box connector gateway URL |
| `BOX_ROOT_FOLDER` | `Leftover Legacy` |
| `GROQ_TEXT_MODEL` | `openai/gpt-oss-120b` |
| `GROQ_FALLBACK_MODELS` | `openai/gpt-oss-20b,qwen/qwen3.8-27b` (used when the free-tier tokens-per-minute limit is hit) |
| `GROQ_VISION_MODELS` | `qwen/qwen3.8-27b,meta-llama/llama-4-scout-17b-16e-instruct` |
| `GROQ_KEY_FILE` | `~/.config/leftover-legacy/groq_key` |

### API
| route | what |
|---|---|
| `GET /api/state` | ranked inventory, gift log, memory, reminders |
| `POST /api/agent` | `{mode: "fridge"\|"gifts", message, history?, image?: {dataUrl}}` → reply, tool trace, Box receipts, artifacts |
| `POST /api/gifts/thanked` | `{id, thanked}` |
| `POST /api/reset` | restore the demo fridge, gift log and memory (old recipes and notes stay in Box) |
| `GET /api/box/tree` | live view of the Box folder |
| `GET /api/selftest` | key installed? models reachable? Box connector OK? |

---

## Hack-mas compliance ✅
- **Personal agent:** a tool-calling LLM agent (Groq `openai/gpt-oss-120b`) with 9 tools, memory, and photo understanding.
- **Runs on a Fly.io Sprite:** the whole app is a single Sprite (`leftover-legacy`) running a Sprite **service** with a public `*.sprites.app` URL that wakes the Sprite on request and lets it sleep when idle. No Fly Machines.
- **Uses a Sprites connector:** **Box**. Every read and write goes through `http://sprite.internal/v1/gateway/box/…`, where the gateway injects the OAuth credential. There is no Box token anywhere on the Sprite or in this repo.
- **Built during Hack-mas:** written from scratch on Dec 27, 2026.

## Tech notes
- **Zero npm dependencies:** Node's built-in `http`, `fetch`, `FormData` and `Blob`. Box uploads use multipart with `attributes` before `file`; existing files get a new Box version instead of a duplicate.
- **Groq free-tier friendly:** on a 429 the agent hops to another model with its own token bucket, then waits once for the time Groq suggests.
- **A small per-IP rate limit** protects the demo's Groq key and Sprite credit.
- **Front-end:** vanilla HTML, CSS and JS. Fonts: Bungee Shade, Bungee, Titan One, Mountains of Christmas, DM Sans, Space Mono and Caveat (Google Fonts).

## License
MIT
