# 2Dev Studio: Feature Manual

Live: https://2dev-uk.github.io/Studio/ · Zero build: serve the folder statically (`python3 -m http.server`).

Status legend: ✅ works (implemented and covered by a test or a browser check) · 🧪 implemented, not verified against the live provider · 🚧 in progress / not built.

## 1. Chat workspace (`index.html`, `js/studio.js`)

| Feature | Status | Notes |
|---|---|---|
| Rich-text composer (bold, italic, code, lists), Ctrl/⌘+Enter to send | ✅ | Converts to Markdown before sending |
| Paste images, attach text/image files as context (📎) | ✅ | Attached files travel with the message |
| Markdown rendering of replies (sanitised) | ✅ | |
| Pin a reply as a single "live box" that receives every revision; ◀ Back / ▶ step through versions, `{ }` JSON shows them all, ✎ edit, ↩ restore | ✅ | Older versions are never lost. "📌 New box" starts an empty one |
| Reset conversation to any point | ✅ | Reset also restores the file context of that point |
| AI suggestion chips under the composer | ✅ | One click sends the suggestion |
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
- Anything not connected / switched off / not granted is **greyed out** (actions, model loading, chat) with a tooltip saying why. The gate is enforced in the manager, so a disabled feature cannot reach the network even if called from code.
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

## 2b. Model picker (`js/models.js`)

- ✅ 🪄 button and model chip in the composer open a picker: tick one model, or several to send the same prompt to each and compare answers side by side ("Use as context" chooses which answer later turns see).
- ✅ Each model shows indicative price per 1M tokens, context window, max output, vision/reasoning flags, plus an estimated input cost for the next message. Prices are a built-in guide and may be stale; unlisted models show "not listed".
- ✅ Temperature and max output tokens settings (blank = model default).
- ✅ Only text-chat models are offered: TTS, image, live/audio, embedding and Gemma models are filtered from live lists and rejected when added by ID.
- 🧪 Multi-model sending multiplies cost by the number of models.

## 3. Key storage (`js/securevault.js`)

- ✅ Saved to `localStorage`, mirrored to IndexedDB (restored if localStorage is cleared), and the browser is asked for persistent storage so it will not evict them. No expiry.
- ✅ Session-only keys never touch durable storage.
- ✅ A key saved by prototype 05 is migrated automatically.
- ✅ Keys are AES-GCM encrypted at rest. Default **device key**: a non-extractable key held by the browser, no prompt. Protects against copied/backed-up storage, not against scripts running on this origin (XSS).
- ✅ Optional **passphrase** (PBKDF2-SHA256, 600k iterations): key kept only in memory, vault locked on load and after 15 min idle. While locked every connector reads as not connected (features greyed out, no API calls). Change or remove the passphrase from the Key vault card.
- ✅ Existing plaintext vaults are migrated and the old copy removed. Forgotten passphrase or lost device key: erase and re-enter keys.
- 🚧 Export/import backup, external secret-store connectors.
- ⚠️ Prefer least-privilege keys; the legacy `js/vault.js` is no longer used by the app.
- ✅ Each vendor shows its logo (Simple Icons CDN, monogram fallback offline) and each category an icon.

## 4. Connected actions

Chips under **Connected actions** run a permitted read capability and attach the JSON result to the next message as a context file. 🧪 (live) ✅ (greyed-out logic). "Create issue from last reply" (GitHub) is a write action and needs its permission switched on.

## 5. Context strip & pinned box

- ✅ A strip at the top shows word count and a context barometer (pinned + turns vs the chosen 32k/128k/1M window, estimated at ~4 chars/token). Oldest turns drop from requests first; the latest turn and the pinned box always stay.
- ✅ The old separate Canvas is merged into the chat as the pinned box (versions, edit, restore). Edits you make while the model is replying are kept as a version, never overwritten.
- 🚧 Cloud-backed canvas storage (Drive/OneDrive with real ETag/If-Match) lives in `legacy.html` only.

## 6. Legacy Studio & prototypes

- `legacy.html`: previous Lineage Studio (local/Drive/OneDrive/simulator storage, `2DevEnvelope v1`, task driver). ✅ unchanged, tests pass.
- Prototypes: [one](https://2dev-uk.github.io/Studio/prototype/one.html) · [two](https://2dev-uk.github.io/Studio/prototype/two.html) · [three](https://2dev-uk.github.io/Studio/prototype/three.html) · [four](https://2dev-uk.github.io/Studio/prototype/four.html) · [five](https://2dev-uk.github.io/Studio/prototype/five.html)

## 7. Development

- `npm test` runs the Node tests (38 passing): storage/lineage/model/chat plus `tests/connectors.test.js` (permission gating, scope handling, custom APIs, vault persistence, SigV4 vector) and `tests/securevault.test.js` (encryption, lock/unlock, migration).
- Tailwind and fonts load from CDNs; the app needs internet for those and for provider calls.
