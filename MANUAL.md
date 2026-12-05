# 2Dev Studio: Feature Manual

Live: https://2dev-uk.github.io/Studio/ · Zero build: serve the folder statically (`python3 -m http.server`).

Status legend: ✅ works (implemented and covered by a test or a browser check) · 🧪 implemented, not verified against the live provider · 🚧 in progress / not built.

## 1. Chat workspace (`index.html`, `js/studio.js`)

| Feature | Status | Notes |
|---|---|---|
| Rich-text composer (bold, italic, code, lists), Ctrl/⌘+Enter to send | ✅ | Converts to Markdown before sending |
| Paste images, attach files to one message (📎) (`js/attachments.js`) | ✅ | Text, code, images (PNG, JPEG, GIF, WebP), Word `.docx` and Excel `.xlsx`/`.xls` (converted to text/CSV on the device, `js/sheets.js`). The format is read from the file's bytes, not its name; unsupported, empty or oversized (20 MB) files are refused with a reason. 📎 is for one message; **Context files** are sent with every message |
| Attachment previews (`js/preview.js`) | ✅ | Click a file's name before sending, or open it under the sent message: spreadsheets and CSV as tables, PDF in a frame, JSON, OpenAPI summary, Markdown, text, code (JavaScript, CSS…), images, SVG, HTML and web archives (`.mht`/`.mhtml`) in a script-less sandbox that cannot load remote content, Google Docs/Word as text. YouTube links get a click-to-play player (nothing loads from YouTube until pressed) |
| Add a context file from a web address | ✅ guardrails tested; 🧪 live | **Web address…** under Context files. https to a public host only, no credentials, 20 MB cap, allow-listed content types (`js/http-guard.js`). Most sites block reads from other pages (CORS) |
| Mock data (`js/mock-data.js`) | ✅ | Switch in **Connections**, "Try it with mock data", or `?mock` in the address. Every connector and capability answers with sample data; saved keys are not used and connector requests never leave the device |
| Format a reply for another platform (`js/platform-format.js`) | ✅ rules tested; 🧪 limits | **Format for…** under a reply rewrites its Markdown with the rules of GitHub (as written), Jira (wiki markup), WhatsApp, Messenger or Instagram (plain text), shows the result to copy, splits chat messages that are too long and flags posts over the limit. Length limits are the published ones at the time of writing |
| Image mark-up (`js/markup.js`) | ✅ | Click an attached image's name → **✎ Mark up**, or click a pasted picture in the composer: pen, highlighter, arrow, box, ellipse, text, six colours, undo. Works by pointer or keyboard (arrow keys move a crosshair, Enter starts and finishes a shape). Saved as PNG in place of the original; animated GIFs become a still |
| Version diff in the file editor (`js/diff.js`) | ✅ | **Diff** on a document at version 2 or later shows what changed from the previous version: added lines green with `+`, removed lines red with `−`, and the changed words inside rewritten lines |
| PDF attachments | 🧪 | Sent to the model as-is; needs a model that reads PDFs (Gemini, Claude, OpenAI) |
| Markdown rendering of replies (sanitised, `js/markdown.js`) | ✅ | Headings, quotes, code, nested lists, tables, links (http/https/mailto only). Remote images are not loaded |
| Conversation kept across reloads (`js/chat-store.js`) | ✅ | Stored in IndexedDB on this device, with its context files. **Clear** asks first |
| Add context files from GitHub, Google Drive, OneDrive (`js/file-browser.js`) | ✅ tree UI and requests tested; 🧪 live | One selectable file tree for all three: tick files or whole folders, see the size and token estimate, then **Add** (up to 60 per add). GitHub: filter your repositories or type `owner/name` for any public one; the whole tree loads at once. Drive and OneDrive: folders load when opened. Files that cannot be read as text are greyed out |
| Pin a reply as a single "live box" that receives every revision; ◀ Back / ▶ step through versions, `{ }` JSON shows them all, ✎ edit, ↩ restore | ✅ | Older versions are never lost. "📌 New box" starts an empty one |
| Reset conversation to any point | ✅ | Reset also restores the file context of that point |
| Quick prompt chips under the composer | ✅ | One click sends the prompt |
| Copy / export message as Markdown | ✅ | |
| Stop a running request | ✅ | The send button turns into ■ Stop |
| Telemetry panel (HTTP status, latency, payload size, tokens, raw JSON) | ✅ | |
| Voice dictation (🎤) | 🧪 | Browser Web Speech API only (Chrome/Edge/Safari) |
| Streaming replies | 🚧 | Replies arrive whole |

## 2. Connections & permissions (`js/connectors.js`)

Open **Connections** (top right). Each integration is a *driver* with credential fields and a list of capabilities.

- **Master switch** per connector: off means no API call is ever attempted.
- **Per-permission switches**: read capabilities start on after you connect; **write capabilities start off**.
- **Save & verify** calls the provider and shows who the key belongs to and, where the provider reports them, the key's own scopes. A permission the key lacks is marked "✗ key lacks <scope>" (naming the scope to add) and locked. Permissions added by an app update are on by default for reads and off for writes; no re-save needed.
- Anything not connected / switched off / not granted is **greyed out** (actions, model loading, chat) with a tooltip saying why. The gate is enforced in the manager, so a disabled feature cannot reach the network even if called from code.
- **Custom APIs**: add as many header-authenticated REST APIs as you like (base URL, key, header name/prefix); GET is on, POST is opt-in.
- **Sign in with Google** (Google Workspace card): enter your OAuth Client ID and press it to fetch a token. It requests **read-only** scopes for the permissions switched on (Drive, Tasks, Gmail, Calendar); switch one off first to leave it out. 🧪
  - The Client ID must list this site's origin (e.g. `https://2dev-uk.github.io`) under *Authorised JavaScript origins*, the Drive/Tasks/Gmail/Calendar APIs must be enabled in that Google Cloud project, and while the consent screen is in *Testing* your account must be a test user.
- **Microsoft**: a fresh Graph Explorer token only has `User.Read`. Use *Modify permissions* to consent to `Files.Read`, `Mail.Read` and `Calendars.Read`, then copy the token.
- **GitHub**: reads work on public repositories with any token. Private repositories need the classic `repo` scope or a fine-grained token with Contents/Issues access; creating issues needs `repo`/`public_repo` or fine-grained *Issues: Read and write*.
- Google and Microsoft tokens expire after about an hour; a 401 is reported as "token expired" with what to do.
- "Forget key" removes the key; "Remember on this device" unticked keeps it in the tab only.

| Connector | Capabilities | Status |
|---|---|---|
| Google Gemini | chat, list models, transcribe | ✅ gating/persistence tested; 🧪 live calls |
| OpenAI-compatible (OpenAI, OpenRouter, Groq, Ollama…) | chat, list models | 🧪 |
| Anthropic Claude | chat, list models | 🧪 |
| Microsoft 365 (Graph token) | OneDrive files, Outlook mail, Calendar (read) | 🧪 scope check and file download path ✅ tested |
| Google Workspace (OAuth token) | Drive files, Gmail list, Calendar (read); scope check via tokeninfo | 🧪 |
| AWS (IAM key, SigV4) | STS identity, S3 list buckets | 🧪 signing ✅ (AWS test vector); AWS endpoints often lack browser CORS, so calls may fail without a proxy |
| Google Cloud (access token) | project details, Storage buckets | 🧪 |
| GitHub (PAT) | profile, repos, browse/read files, assigned issues, **create issue** (write) | 🧪 only issue creation is scope-locked (classic tokens) |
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
- ✅ Optional **4-digit PIN** instead of a passphrase: locks the same way, and **10 wrong PINs in a row erase every saved key** (the count survives reloads; a correct PIN resets it). The PIN is combined with a random secret sealed by the device key, so a copy of the stored data cannot be guessed elsewhere. ⚠️ Weaker than a passphrase: the counter stops guessing through the app, not code already running on this origin.
- ✅ **Backup & restore** (`js/backup.js`, in **Connections**): everything goes into one LDJSON file (one record per line: preferences, each connector with its keys and permissions, and, if ticked, the conversation and its context files) which is then encrypted whole with a passphrase you choose (PBKDF2-SHA256 600k → AES-GCM) before it leaves the page. **Save**: download the file, or hold it in Google Drive or OneDrive. **Restore**: from a file, or the latest one in Drive / OneDrive; the same passphrase decrypts it, you confirm, and the app reloads. Connectors with the same name are replaced, others kept. ⚠️ The passphrase cannot be recovered. Saving to the cloud is a write permission, off until you switch on “save an encrypted backup” for that connector (Google also needs a fresh sign-in for the `drive.file` scope). 🧪 Cloud save/load is tested against mock services, not live accounts; size limits used: 5 MB to Drive, 50 MB to OneDrive.
- ✅ Existing plaintext vaults are migrated and the old copy removed. Forgotten passphrase or lost device key: erase and re-enter keys.
- 🚧 Export/import backup, external secret-store connectors.
- ⚠️ Prefer least-privilege keys; the legacy `js/vault.js` is no longer used by the app.
- ✅ Each vendor shows its logo (Simple Icons CDN, monogram fallback offline) and each category an icon.

## 4. Connected actions

Chips under **Connected actions** run a permitted read capability and attach the JSON result to the next message as a context file. 🧪 (live) ✅ (greyed-out logic). "Create issue from last reply" (GitHub) is a write action and needs its permission switched on.

## 5. Context strip & pinned box

- ✅ A strip at the top shows word count and a context barometer (pinned + turns vs the chosen 32k/128k/1M window, estimated at ~4 chars/token). Oldest turns drop from requests first; the latest turn and the pinned box always stay.
- ✅ The old separate Canvas is merged into the chat as the pinned box (versions, edit, restore). Edits you make while the model is replying are kept as a version, never overwritten.
- 🚧 Cloud-backed canvas storage (Drive/OneDrive with real ETag/If-Match) lives in `index.html` only.

## 6. Legacy Studio & prototypes

- `index.html`: Lineage Studio (root app; the chat composer moved to `chat.html`) (local/Drive/OneDrive/simulator storage, `2DevEnvelope v1`, task driver). ✅ unchanged, tests pass.
- Prototypes: [one](https://2dev-uk.github.io/Studio/prototype/one.html) · [two](https://2dev-uk.github.io/Studio/prototype/two.html) · [three](https://2dev-uk.github.io/Studio/prototype/three.html) · [four](https://2dev-uk.github.io/Studio/prototype/four.html) · [five](https://2dev-uk.github.io/Studio/prototype/five.html)

## 7. Development

- `npm test` runs the Node tests (130 passing): storage/lineage/model/chat, Markdown rendering, `.docx` extraction, attachment intake, spreadsheets, previews, HTTP guardrails, settings backup, platform formatting, diff, mark-up drawing, the MCP server, plus
- **MCP server for AI agents** (`mcp/server.js`, no dependencies): `npm run mcp` (or `node mcp/server.js --root <folder>`) speaks the Model Context Protocol over stdio. Tools run this project's own code: format for a platform, render Markdown, highlight code, diff, read/preview a local file as an attachment (inside `--root` only), check a URL against the guardrails, model info and cost, list connectors and call any capability. ⚠️ Connector calls return **mock data only**: keys live in the browser and are never available to the server. Client config: `{ "mcpServers": { "2dev-studio": { "command": "node", "args": ["<repo>/mcp/server.js"] } } }`.
- Gemini chat (`GeminiDriver`): a reply with no text now says why (out of output tokens, safety block, refused request); thinking tokens are counted as output for cost; requests whose attachments exceed Gemini's 20 MB limit are refused before sending; temperature and max output tokens are clamped per model (`settingsFor` in `js/models.js`; Anthropic takes 0–1). `tests/connectors.test.js` (permission gating, scope handling, custom APIs, vault persistence, SigV4 vector) and `tests/securevault.test.js` (encryption, lock/unlock, PIN and erase, migration).
- Mocks: `js/mock-data.js` holds sample credentials and responses for every connector (`tests/mock-data.test.js` fails if a connector or capability has none); `js/mock-services.js` has in-memory Google Tasks, Microsoft To Do, Drive, OneDrive, Telegram and HTTP-bridge services for the direct drivers; `tests/helpers.js` has `mockFile`, format samples and spreadsheet fixtures.
- HTTP guardrails (`js/http-guard.js`): every outbound request is https (plain http only to this machine or the local network), sent without cookies or referrer, with method/header checks and a timeout. Gmail and Outlook lists are normalised with sanitised headers (`js/email.js`).
- Tailwind and fonts load from CDNs. `sw.js` caches the app files and those CDN files after the first online visit, so the page opens and stays styled offline; provider calls still need internet.
- Offline: an amber bar lists Google Drive files saved with the "Drive: save recent files for offline use" action; click one to add it to the context files. 🧪 (bar ✅, Drive sync needs a live token)
- Default models come from the first entry per provider in `SUGGESTED` (`js/models.js`); update that list when providers rename models.
