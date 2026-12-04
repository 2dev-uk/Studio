# 2Dev Studio: Feature Manual

Live: https://2dev-uk.github.io/Studio/ · Zero build: serve the folder statically (`python3 -m http.server`).

Status legend: ✅ works (implemented and covered by a test or a browser check) · 🧪 implemented, not verified against the live provider · 🚧 in progress / not built.

## 1. Chat workspace (`index.html`, `js/studio.js`)

| Feature | Status | Notes |
|---|---|---|
| Rich-text composer (bold, italic, code, lists), Ctrl/⌘+Enter to send | ✅ | Converts to Markdown before sending |
| Paste images, attach text/image files as context (📎) | ✅ | Attached files travel with the message |
| Markdown rendering of replies (sanitised) | ✅ | |
| Pin a reply as a single "live box"; reset conversation to any point | ✅ | Reset also restores the file context of that point |
| Copy / export message as Markdown | ✅ | |
| Stop a running request | ✅ | |
| Telemetry panel (HTTP status, latency, payload size, tokens, raw JSON) | ✅ | |
| Voice dictation (🎤) | 🧪 | Browser Web Speech API only (Chrome/Edge/Safari) |
| Streaming replies | 🚧 | Replies arrive whole |

## 2. Connections & permissions (`js/connectors.js`)

Open **Connections** (top right). Each integration is a *driver* with credential fields and a list of capabilities.

- **Master switch** per connector: off means no API call is ever attempted.
- **Per-permission switches**: read capabilities start on after you connect; **write capabilities start off**.
- **Save & verify** calls the provider and shows who the key belongs to and, where the provider reports them, the key's own scopes. A permission the key lacks is marked "✗ key lacks scope" and locked.
- Anything not connected / switched off / not granted is **greyed out** (actions, model loading, chat, canvas writes) with a tooltip saying why. The gate is enforced in the manager, so a disabled feature cannot reach the network even if called from code.
- **Custom APIs**: add as many header-authenticated REST APIs as you like (base URL, key, header name/prefix); GET is on, POST is opt-in.
- "Forget key" removes the key; "Remember on this device" unticked keeps it in the tab only.

| Connector | Capabilities | Status |
|---|---|---|
| Google Gemini | chat, list models, transcribe | ✅ gating/persistence tested; 🧪 live calls |
| OpenAI-compatible (OpenAI, OpenRouter, Groq, Ollama…) | chat, list models | 🧪 |
| Anthropic Claude | chat, list models | 🧪 |
| Microsoft 365 (Graph token) | OneDrive files, Outlook mail, Calendar (read) | 🧪 |
| Google Workspace (OAuth token) | Drive files, Gmail list, Calendar (read); scope check via tokeninfo | 🧪 |
| AWS (IAM key, SigV4) | STS identity, S3 list buckets | 🧪 signing ✅ (AWS test vector); AWS endpoints often lack browser CORS, so calls may fail without a proxy |
| Google Cloud (access token) | project details, Storage buckets | 🧪 |
| GitHub (PAT) | profile, repos, assigned issues, **create issue** (write) | 🧪 scope detection for classic tokens |
| Meta Graph (token) | profile, managed pages; permission check | 🧪 |
| Custom API | GET, POST | ✅ request/header logic tested |
| OAuth sign-in flows (one-click Google/Microsoft/GitHub login) | 🚧 | Today you paste a token; tokens from OAuth playgrounds expire quickly |
| Chat-channel connectors (Telegram etc., `js/chat-connectors.js`) | 🚧 | Code exists, not yet wired into the new UI |

## 3. Key storage (`js/vault.js`)

- ✅ Saved to `localStorage`, mirrored to IndexedDB (restored if localStorage is cleared), and the browser is asked for persistent storage so it will not evict them. No expiry.
- ✅ Session-only keys never touch durable storage.
- ✅ A key saved by prototype 05 is migrated automatically.
- ⚠️ Keys are stored unencrypted in the browser profile; anyone with access to the profile or an XSS can read them. Use least-privilege keys.
- 🚧 Encrypted vault with passphrase, export/import backup.

## 4. Connected actions

Chips under **Connected actions** run a permitted read capability and attach the JSON result to the next message as a context file. 🧪 (live) ✅ (greyed-out logic). "Create issue from last reply" (GitHub) is a write action and needs its permission switched on.

## 5. Context window & canvas

- ✅ Gauge shows pinned + turns vs the chosen window (32k/128k/1M, estimated at ~4 chars/token); oldest turns are dropped from requests first, the latest turn and pinned reply always stay.
- ✅ **Canvas**: a working document included in every request. **AI write** edits it; if you type while the model is writing, a CAS-style conflict dialog lets you keep yours, append the AI version, or overwrite.
- 🚧 Cloud-backed canvas storage (Drive/OneDrive with real ETag/If-Match) lives in `legacy.html` only.

## 6. Legacy Studio & prototypes

- `legacy.html`: previous Lineage Studio (local/Drive/OneDrive/simulator storage, `2DevEnvelope v1`, task driver). ✅ unchanged, tests pass.
- Prototypes: [one](https://2dev-uk.github.io/Studio/prototype/one.html) · [two](https://2dev-uk.github.io/Studio/prototype/two.html) · [three](https://2dev-uk.github.io/Studio/prototype/three.html) · [four](https://2dev-uk.github.io/Studio/prototype/four.html) · [five](https://2dev-uk.github.io/Studio/prototype/five.html)

## 7. Development

- `npm test` runs the Node tests (29 passing): storage/lineage/model/chat plus `tests/connectors.test.js` (permission gating, scope handling, custom APIs, vault persistence, SigV4 vector).
- Tailwind and fonts load from CDNs; the app needs internet for those and for provider calls.
