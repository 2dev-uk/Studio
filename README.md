# 2Dev Lineage Studio

Local-first, vendor-agnostic Markdown workspace with explicit context budgeting, CAS-guarded cloud writes and `2DevEnvelope v1` provenance. Zero build: serve the folder statically.

- Root app (`index.html`) is the 2Dev Lineage Harness: Local / Google Drive / OneDrive storage with CAS, `2DevEnvelope v1`, tasks and cloud simulator.
- Connector chat composer (`chat.html`, formerly the root app) is the former prototype 05 rebuilt on connector drivers (`js/connectors.js`): AI (Gemini, OpenAI-compatible, Anthropic), Microsoft 365, Google Workspace, AWS, Google Cloud, GitHub, Meta and any number of custom API-key APIs.
- Connections panel: each connector has a master switch and per-capability permissions (writes are opt-in), and shows the scopes the key itself reports. Anything not permitted is greyed out and never calls the API.
- BYOK keys persist in `localStorage` with an IndexedDB backup and a persistent-storage request, so they survive restarts; untick "Remember on this device" for session-only.
- Live: https://2dev-uk.github.io/Studio/
- Older prototypes: `prototype/` (linked from Settings → Prototypes).
  - [One](https://2dev-uk.github.io/Studio/prototype/one.html)
  - [Two](https://2dev-uk.github.io/Studio/prototype/two.html)
  - [Three](https://2dev-uk.github.io/Studio/prototype/three.html)
  - [Four](https://2dev-uk.github.io/Studio/prototype/four.html)
  - [Five](https://2dev-uk.github.io/Studio/prototype/five.html)
