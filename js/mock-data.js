// Mock data for every connector driver, for tests and for the app's "Mock data" switch.
// MOCKS[type] = { credentials, args: { capability: sample arguments }, routes: [[METHOD, /url pattern/, handler]] }.
// A handler receives { url: URL, body, headers } and returns the response body (object or text), or res(...) to
// set a status or headers. mockProvider() plugs into ConnectorManager.setMock(); nothing here touches the network.
const GDOC = 'application/vnd.google-apps.document', GSHEET = 'application/vnd.google-apps.spreadsheet', GFOLDER = 'application/vnd.google-apps.folder';
const res = (body, { status = 200, headers = {} } = {}) => ({ __res: true, body, status, headers });

/* ---------- Sample content: one file per format the chat can preview ---------- */
export const SAMPLE_FILES = {
  'README.md': '# Demo app\n\nServed by **mock data**: no request left this device.\n\n- Browse the tree and tick files\n- Add them as context\n\n| File | Purpose |\n| --- | --- |\n| `src/app.js` | Entry point |\n| `data/sales.csv` | Sample figures |\n\nVideo walkthrough: https://www.youtube.com/watch?v=dQw4w9WgXcQ\n',
  'src/app.js': '// Entry point\nexport function greet(name = \'world\') {\n  return `Hello, ${name}!`;\n}\n\nconsole.log(greet());\n',
  'src/styles.css': '/* Theme */\n:root { --accent: #38bdf8; }\nbody { font-family: system-ui, sans-serif; color: #0f172a; }\n.button { background: var(--accent); border-radius: 8px; padding: 4px 12px; }\n',
  'data/sales.csv': 'Region,Q1,Q2,Notes\nNorth,120,135,\n"South, coastal",98,110,"Includes ""island"" stores"\nWest,143,150,Record quarter\n',
  'api/openapi.json': JSON.stringify({ openapi: '3.0.3', info: { title: 'Demo API', version: '1.0.0', description: 'Sample specification.' }, servers: [{ url: 'https://api.mock.example/v1' }], paths: { '/items': { get: { summary: 'List items' }, post: { summary: 'Create an item' } }, '/items/{id}': { get: { summary: 'Get one item' }, delete: { summary: 'Delete an item' } } } }, null, 2),
  'config.json': JSON.stringify({ name: 'demo-app', version: '1.2.0', features: { preview: true, mock: true }, ports: [8080, 8443] }, null, 2),
  'public/index.html': '<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Demo page</title><style>body{font-family:system-ui;margin:2rem}h1{color:#0284c7}</style></head>\n<body><h1>Demo page</h1><p>Rendered in a sandbox: scripts and remote content stay off.</p></body>\n</html>\n',
  'public/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><rect width="64" height="64" rx="12" fill="#0ea5e9"/><text x="32" y="41" font-size="24" font-family="monospace" text-anchor="middle" fill="#fff">2D</text></svg>\n',
  'notes.txt': 'Release checklist\n\n1. Run the tests\n2. Update the manual\n3. Tag the release\n',
};
const DOC_TEXT = 'Project brief\n\nGoal: ship the preview feature.\n\nOwners: Ada (design), Grace (build).\n';
const SHEET_CSV = 'Item,Budget,Spent\nDesign,5000,4200\nBuild,12000,9100\nLaunch,3000,0\n';

/* ---------- AI: the reply says plainly that it is sample data ---------- */
const tokens = (s) => Math.ceil(String(s).length / 4);
// turns: [{ user: boolean, texts: [string], files: number }]
function aiReply(model, turns) {
  const last = [...turns].reverse().find((t) => t.user) || { texts: [], files: 0 };
  const said = (last.texts.filter((t) => !/^File: /.test(t)).pop() || '').slice(0, 280);
  const attached = last.files + last.texts.filter((t) => /^File: /.test(t)).length;
  const text = `**Mock reply** from \`${model}\`. Mock data is on, so nothing was sent to a provider.\n\n${said ? `You said: “${said}”` : 'No text was sent.'}${attached ? `\n\nAttachments received: ${attached}` : ''}`;
  return { text, in: turns.reduce((n, t) => n + t.texts.reduce((a, x) => a + tokens(x), 0) + t.files * 800, 0), out: tokens(text) };
}
const partsOf = (content) => (Array.isArray(content) ? content : [{ type: 'text', text: String(content ?? '') }]);

const gemini = {
  credentials: { apiKey: 'mock-gemini-key' },
  args: {
    chat: { contents: [{ role: 'user', parts: [{ text: 'Hello' }] }], model: 'gemini-2.5-flash' },
    models: {},
    transcribe: { base64: 'AAAA', mime: 'audio/webm' },
  },
  routes: [
    ['GET', /\/v1beta\/models\?/, () => ({ models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
    ] })],
    ['POST', /\/v1beta\/models\/([^/:]+):generateContent$/, ({ body, match }) => {
      const parts = (c) => c.parts || [];
      if (body.contents.some((c) => parts(c).some((p) => p.inline_data))) return { candidates: [{ content: { parts: [{ text: 'This is a mock transcript of the recording.' }] } }] };
      const r = aiReply(decodeURIComponent(match[1]), body.contents.map((c) => ({ user: c.role !== 'model', texts: parts(c).filter((p) => p.text).map((p) => p.text), files: parts(c).filter((p) => p.inlineData).length })));
      return { candidates: [{ content: { role: 'model', parts: [{ text: r.text }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: r.in, candidatesTokenCount: r.out } };
    }],
  ],
};

const openai = {
  credentials: { apiKey: 'mock-openai-key', baseUrl: 'https://api.openai.com/v1' },
  args: { chat: { contents: [{ role: 'user', parts: [{ text: 'Hello' }] }], model: 'gpt-4.1-mini' }, models: {} },
  routes: [
    ['GET', /\/models$/, () => ({ object: 'list', data: [{ id: 'gpt-4.1-mini' }, { id: 'gpt-4.1' }, { id: 'text-embedding-3-small' }] })],
    ['POST', /\/chat\/completions$/, ({ body }) => {
      const r = aiReply(body.model, body.messages.filter((m) => m.role !== 'system').map((m) => ({ user: m.role === 'user', texts: partsOf(m.content).filter((p) => p.type === 'text').map((p) => p.text), files: partsOf(m.content).filter((p) => p.type !== 'text').length })));
      return { id: 'chatcmpl-mock', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: r.text }, finish_reason: 'stop' }], usage: { prompt_tokens: r.in, completion_tokens: r.out } };
    }],
  ],
};

const anthropic = {
  credentials: { apiKey: 'mock-anthropic-key' },
  args: { chat: { contents: [{ role: 'user', parts: [{ text: 'Hello' }] }], model: 'claude-sonnet-4-5' }, models: {} },
  routes: [
    ['GET', /\/v1\/models\?/, () => ({ data: [{ id: 'claude-sonnet-4-5' }, { id: 'claude-haiku-4-5' }] })],
    ['POST', /\/v1\/messages$/, ({ body }) => {
      const r = aiReply(body.model, body.messages.map((m) => ({ user: m.role === 'user', texts: partsOf(m.content).filter((p) => p.type === 'text').map((p) => p.text), files: partsOf(m.content).filter((p) => p.type !== 'text').length })));
      return { id: 'msg_mock', model: body.model, content: [{ type: 'text', text: r.text }], stop_reason: 'end_turn', usage: { input_tokens: r.in, output_tokens: r.out } };
    }],
  ],
};

// Backups saved while mock data is on are held here, in memory, so "save" then "load" can be tried end to end.
const mockBackups = { google: null, microsoft: null };
const SAMPLE_BACKUP = { name: '2dev-backup-2026-12-01-09-00-00.ldjson', text: '{"format":"2dev-backup","v":2,"note":"sample"}\n{"data":"AAAA"}\n' };

/* ---------- Google Workspace ---------- */
const DRIVE = [
  { id: 'doc1', name: 'Project brief', mimeType: GDOC, modifiedTime: '2026-11-28T10:15:00Z', parent: 'root', text: DOC_TEXT },
  { id: 'sheet1', name: 'Budget 2026', mimeType: GSHEET, modifiedTime: '2026-11-27T16:40:00Z', parent: 'root', text: SHEET_CSV },
  { id: 'md1', name: 'README.md', mimeType: 'text/markdown', modifiedTime: '2026-11-26T09:00:00Z', size: '412', parent: 'root', text: SAMPLE_FILES['README.md'] },
  { id: 'fold1', name: 'Designs', mimeType: GFOLDER, modifiedTime: '2026-11-20T08:00:00Z', parent: 'root' },
  { id: 'json1', name: 'config.json', mimeType: 'application/json', modifiedTime: '2026-11-19T12:30:00Z', size: '118', parent: 'fold1', text: SAMPLE_FILES['config.json'] },
  { id: 'img1', name: 'logo.png', mimeType: 'image/png', modifiedTime: '2026-11-18T12:30:00Z', size: '20480', parent: 'fold1' },
];
const driveMeta = ({ parent, text, ...f }) => f;
const TOKEN_INFO = ['GET', /oauth2\.googleapis\.com\/tokeninfo/, () => ({ email: 'mock.user@example.com', expires_in: '3599', scope: ['drive.readonly', 'tasks.readonly', 'gmail.readonly', 'calendar.readonly', 'cloud-platform'].map((s) => `https://www.googleapis.com/auth/${s}`).join(' ') })];
const GMAIL = [
  { id: 'm1', threadId: 't1', internalDate: '1796032800000', snippet: 'The preview build is ready for review &amp; sign-off.', from: 'Ada Lovelace <ada@example.com>', subject: 'Preview build ready' },
  { id: 'm2', threadId: 't2', internalDate: '1795946400000', snippet: 'Your invoice for November is attached.', from: 'Billing <billing@example.com>', subject: 'Invoice 2026-11' },
  { id: 'm3', threadId: 't3', internalDate: '1795860000000', snippet: 'Can we move stand-up to 10:00 tomorrow?', from: 'Grace Hopper <grace@example.com>', subject: 'Re: Stand-up time' },
];
const google = {
  credentials: { accessToken: 'mock-google-token', clientId: 'mock-client.apps.googleusercontent.com' },
  args: {
    'drive.list': {}, 'drive.read': { id: 'doc1', name: 'Project brief', mimeType: GDOC }, 'drive.sync': {}, 'docs.recent': {}, 'sheets.recent': {},
    'tasks.list': {}, 'gmail.list': {}, 'calendar.list': {}, 'backup.save': { ...SAMPLE_BACKUP }, 'backup.load': {},
  },
  routes: [
    TOKEN_INFO,
    ['POST', /\/upload\/drive\/v3\/files\?uploadType=multipart/, ({ body }) => {
      const [, meta, text] = /\r\n\r\n(\{.*?\})\r\n--[^\r]+\r\n[^\r]+\r\n\r\n([\s\S]*)\r\n--/.exec(String(body)) || [];
      mockBackups.google = { id: 'bk1', name: JSON.parse(meta).name, modifiedTime: new Date().toISOString(), text };
      return { id: 'bk1', name: mockBackups.google.name };
    }],
    ['GET', /\/drive\/v3\/files\?q=name%20contains/, () => ({ files: mockBackups.google ? [(({ text, ...f }) => f)(mockBackups.google)] : [] })],
    ['GET', /\/drive\/v3\/files\/bk1\?alt=media/, () => mockBackups.google?.text ?? res({ error: { message: 'File not found' } }, { status: 404 })],
    ['GET', /\/drive\/v3\/files\/([\w-]+)\/export\?/, ({ match }) => DRIVE.find((f) => f.id === match[1])?.text ?? res({ error: { message: 'File not found' } }, { status: 404 })],
    ['GET', /\/drive\/v3\/files\/([\w-]+)\?alt=media/, ({ match }) => DRIVE.find((f) => f.id === match[1])?.text ?? res({ error: { message: 'File not found' } }, { status: 404 })],
    ['GET', /\/drive\/v3\/files\?/, ({ url }) => {
      const q = url.searchParams.get('q') || '', parent = /'([\w-]+)' in parents/.exec(q)?.[1], mime = /mimeType='([^']+)'/.exec(q)?.[1];
      let files = DRIVE;
      if (parent) files = files.filter((f) => f.parent === parent);
      if (mime) files = files.filter((f) => f.mimeType === mime);
      if (/mimeType != /.test(q)) files = files.filter((f) => f.mimeType !== GFOLDER);
      return { files: files.map(driveMeta) };
    }],
    ['GET', /tasks\.googleapis\.com\/tasks\/v1\/lists\/@default\/tasks/, () => ({ items: [
      { id: 'tk1', title: 'Review preview build', notes: 'Check spreadsheets and PDFs', status: 'needsAction', due: '2026-12-08T00:00:00.000Z' },
      { id: 'tk2', title: 'Update the manual', status: 'needsAction' },
    ] })],
    ['GET', /gmail\/v1\/users\/me\/messages\?/, () => ({ messages: GMAIL.map(({ id, threadId }) => ({ id, threadId })), resultSizeEstimate: GMAIL.length })],
    ['GET', /gmail\/v1\/users\/me\/messages\/([\w-]+)\?/, ({ match }) => {
      const m = GMAIL.find((x) => x.id === match[1]); if (!m) return res({ error: { message: 'Message not found' } }, { status: 404 });
      return { id: m.id, threadId: m.threadId, internalDate: m.internalDate, snippet: m.snippet, payload: { headers: [{ name: 'From', value: m.from }, { name: 'Subject', value: m.subject }] } };
    }],
    ['GET', /calendar\/v3\/calendars\/primary\/events/, () => ({ items: [
      { id: 'ev1', summary: 'Sprint review', start: { dateTime: '2026-12-07T14:00:00Z' }, end: { dateTime: '2026-12-07T15:00:00Z' } },
      { id: 'ev2', summary: 'Release day', start: { date: '2026-12-10' }, end: { date: '2026-12-11' } },
    ] })],
  ],
};

/* ---------- Microsoft 365 ---------- */
const jwt = (claims) => `mock.${btoa(JSON.stringify(claims))}.sig`;
const ONEDRIVE = [
  { id: 'OD1', name: 'Reports', folder: { childCount: 2 }, parent: null },
  { id: 'OD2', name: 'notes.txt', size: 71, lastModifiedDateTime: '2026-11-28T09:12:00Z', parent: null, text: SAMPLE_FILES['notes.txt'] },
  { id: 'OD3', name: 'sales.csv', size: 140, lastModifiedDateTime: '2026-11-25T11:00:00Z', parent: 'OD1', text: SAMPLE_FILES['data/sales.csv'] },
  { id: 'OD4', name: 'summary.md', size: 412, lastModifiedDateTime: '2026-11-24T11:00:00Z', parent: 'OD1', text: SAMPLE_FILES['README.md'] },
];
const odMeta = ({ parent, text, ...f }) => f;
const microsoft = {
  credentials: { accessToken: jwt({ scp: 'User.Read Files.Read Mail.Read Calendars.Read', upn: 'mock.user@example.com' }) },
  args: { 'files.list': {}, 'files.children': { id: 'OD1' }, 'files.read': { id: 'OD2', name: 'notes.txt' }, 'mail.list': {}, 'calendar.list': {}, 'backup.save': { ...SAMPLE_BACKUP }, 'backup.load': {} },
  routes: [
    ['GET', /graph\.microsoft\.com\/v1\.0\/me$/, () => ({ displayName: 'Mock User', userPrincipalName: 'mock.user@example.com' })],
    ['PUT', /\/me\/drive\/root:\/2DevStudio\/([^:]+):\/content$/, ({ match, body }) => {
      mockBackups.microsoft = { id: 'ODBK', name: decodeURIComponent(match[1]), lastModifiedDateTime: new Date().toISOString(), text: String(body) };
      return res({ id: 'ODBK', name: mockBackups.microsoft.name }, { status: 201 });
    }],
    ['GET', /\/me\/drive\/root:\/2DevStudio:\/children/, () => (mockBackups.microsoft ? { value: [{ id: 'ODBK', name: mockBackups.microsoft.name, lastModifiedDateTime: mockBackups.microsoft.lastModifiedDateTime, '@microsoft.graph.downloadUrl': 'https://download.mock.example/ODBK' }] } : res({ error: { code: 'itemNotFound', message: 'Not found' } }, { status: 404 }))],
    ['GET', /\/me\/drive\/root\/children/, () => ({ value: ONEDRIVE.filter((f) => !f.parent).map(odMeta) })],
    ['GET', /\/me\/drive\/items\/([\w!-]+)\/children/, ({ match }) => ({ value: ONEDRIVE.filter((f) => f.parent === match[1]).map(odMeta) })],
    ['GET', /\/me\/drive\/items\/([\w!-]+)\?/, ({ match }) => {
      const f = ONEDRIVE.find((x) => x.id === match[1]); if (!f) return res({ error: { message: 'Item not found' } }, { status: 404 });
      return { id: f.id, name: f.name, ...(f.text ? { '@microsoft.graph.downloadUrl': `https://download.mock.example/${f.id}` } : {}) };
    }],
    ['GET', /download\.mock\.example\/([\w!-]+)$/, ({ match }) => (match[1] === 'ODBK' ? mockBackups.microsoft?.text : ONEDRIVE.find((f) => f.id === match[1])?.text) ?? res('Not found', { status: 404 })],
    ['GET', /\/me\/messages/, () => ({ value: [
      { id: 'AAMk1', subject: 'Quarterly numbers', from: { emailAddress: { name: 'Katherine Johnson', address: 'katherine@example.com' } }, receivedDateTime: '2026-12-01T08:30:00Z', bodyPreview: 'Figures for Q4 are in the shared sheet.' },
      { id: 'AAMk2', subject: 'Welcome to the team', from: { emailAddress: { name: 'People Ops', address: 'people@example.com' } }, receivedDateTime: '2026-11-30T15:05:00Z', bodyPreview: 'Here is everything you need for your first week.' },
    ] })],
    ['GET', /\/me\/events/, () => ({ value: [
      { subject: 'Design sync', start: { dateTime: '2026-12-07T10:00:00', timeZone: 'UTC' }, end: { dateTime: '2026-12-07T10:30:00', timeZone: 'UTC' } },
      { subject: 'Retro', start: { dateTime: '2026-12-09T16:00:00', timeZone: 'UTC' }, end: { dateTime: '2026-12-09T17:00:00', timeZone: 'UTC' } },
    ] })],
  ],
};

/* ---------- Cloud ---------- */
const aws = {
  credentials: { accessKeyId: 'MOCK-ACCESS-KEY-ID', secretAccessKey: 'mock-secret-access-key', sessionToken: '', region: 'us-east-1' },
  args: { identity: {}, 's3.buckets': {} },
  routes: [
    ['POST', /sts\.[\w-]+\.amazonaws\.com/, () => ({ GetCallerIdentityResponse: { GetCallerIdentityResult: { Account: '123456789012', Arn: 'arn:aws:iam::123456789012:user/mock-user', UserId: 'MOCK-USER-ID' } } })],
    ['GET', /s3\.[\w-]+\.amazonaws\.com/, () => '<?xml version="1.0" encoding="UTF-8"?><ListAllMyBucketsResult><Owner><ID>mock</ID></Owner><Buckets><Bucket><Name>mock-assets</Name><CreationDate>2026-01-12T09:00:00.000Z</CreationDate></Bucket><Bucket><Name>mock-backups</Name><CreationDate>2026-03-02T09:00:00.000Z</CreationDate></Bucket></Buckets></ListAllMyBucketsResult>'],
  ],
};
const gcp = {
  credentials: { accessToken: 'mock-gcp-token', projectId: 'mock-project' },
  args: { 'project.get': {}, 'storage.buckets': {} },
  routes: [
    TOKEN_INFO,
    ['GET', /cloudresourcemanager\.googleapis\.com\/v1\/projects\/([\w-]+)$/, ({ match }) => ({ projectId: match[1], name: 'Mock Project', projectNumber: '100000000001', lifecycleState: 'ACTIVE', createTime: '2026-01-05T10:00:00Z' })],
    ['GET', /storage\.googleapis\.com\/storage\/v1\/b\?/, () => ({ kind: 'storage#buckets', items: [{ name: 'mock-project-uploads', location: 'EU' }, { name: 'mock-project-logs', location: 'US' }] })],
  ],
};

/* ---------- Developer & social ---------- */
const REPO = 'mock-org/demo-app';
const github = {
  credentials: { token: 'mock-github-token' },
  args: {
    'user.read': {}, 'repos.list': {}, 'contents.list': { repo: REPO, recursive: true }, 'contents.read': { repo: REPO, path: 'README.md' },
    'issues.list': {}, 'issue.create': { repo: REPO, title: 'Mock issue', body: 'Created against mock data.' },
  },
  routes: [
    ['GET', /api\.github\.com\/user$/, () => res({ login: 'mock-user', name: 'Mock User', id: 1, public_repos: 2 }, { headers: { 'x-oauth-scopes': 'repo, read:user' } })],
    ['GET', /\/user\/repos/, () => [
      { full_name: REPO, private: false, description: 'Sample repository with one file of each previewable format', default_branch: 'main' },
      { full_name: 'mock-org/internal-tools', private: true, description: 'Private sample repository', default_branch: 'main' },
    ]],
    ['GET', /\/repos\/[\w.-]+\/[\w.-]+\/git\/trees\//, () => ({ sha: 'mocksha', truncated: false, tree: [
      { path: 'src', type: 'tree' }, ...Object.entries(SAMPLE_FILES).map(([path, text]) => ({ path, type: 'blob', size: text.length })), { path: 'public/photo.png', type: 'blob', size: 20480 },
    ] })],
    ['GET', /\/repos\/[\w.-]+\/[\w.-]+\/contents\/(.*)$/, ({ match, headers }) => {
      const path = decodeURIComponent(match[1]).replace(/\/$/, '');
      if (/raw/.test(headers.Accept || '')) return SAMPLE_FILES[path] ?? res({ message: 'Not Found' }, { status: 404 });
      const seen = new Set(), out = [];
      for (const [p, text] of Object.entries(SAMPLE_FILES)) {
        if (path && !p.startsWith(path + '/')) continue;
        const rest = p.slice(path ? path.length + 1 : 0), name = rest.split('/')[0], dir = rest.includes('/');
        if (!seen.has(name)) { seen.add(name); out.push({ name, path: (path ? path + '/' : '') + name, type: dir ? 'dir' : 'file', size: dir ? 0 : text.length }); }
      }
      return out;
    }],
    ['GET', /api\.github\.com\/issues/, () => [
      { number: 42, title: 'Spreadsheet preview cuts long cells', html_url: `https://github.com/${REPO}/issues/42`, repository: { full_name: REPO } },
      { number: 37, title: 'Add dark theme to HTML preview', html_url: `https://github.com/${REPO}/issues/37`, repository: { full_name: REPO } },
    ]],
    ['POST', /\/repos\/([\w.-]+\/[\w.-]+)\/issues$/, ({ match, body }) => res({ number: 43, title: body.title, body: body.body, state: 'open', html_url: `https://github.com/${match[1]}/issues/43` }, { status: 201 })],
  ],
};
const meta = {
  credentials: { accessToken: 'EAAmockmockmock' },
  args: { profile: {}, 'pages.list': {} },
  routes: [
    ['GET', /\/me\/permissions/, () => ({ data: [{ permission: 'public_profile', status: 'granted' }, { permission: 'pages_show_list', status: 'granted' }] })],
    ['GET', /\/me\/accounts/, () => ({ data: [{ id: '1001', name: 'Mock Bakery' }, { id: '1002', name: 'Mock Bike Shop' }] })],
    ['GET', /\/me\?/, () => ({ id: '10000000001', name: 'Mock User' })],
  ],
};
const custom = {
  credentials: { baseUrl: 'https://api.mock.example', apiKey: 'mock-custom-key', headerName: 'Authorization', headerPrefix: '' },
  args: { get: { path: '/items' }, post: { path: '/items', body: { name: 'Sample' } } },
  routes: [
    ['GET', /./, ({ url }) => ({ mock: true, path: url.pathname, items: [{ id: 1, name: 'First sample item' }, { id: 2, name: 'Second sample item' }] })],
    ['POST', /./, ({ url, body }) => res({ mock: true, path: url.pathname, created: { id: 3, ...(body && typeof body === 'object' ? body : {}) } }, { status: 201 })],
  ],
};

export const MOCKS = { gemini, openai, anthropic, microsoft, google, aws, gcp, github, meta, custom };

// fetch stand-in built from a route table. Unknown requests answer 404 so a missing mock is obvious.
export function mockFetch(routes, calls = []) {
  return async (input, opts = {}) => {
    const url = new URL(String(input)), method = String(opts.method || 'GET').toUpperCase();
    let body = opts.body; try { body = JSON.parse(opts.body); } catch { /* form data or none */ }
    calls.push({ method, url: url.href, headers: opts.headers || {}, body });
    let out = res({ error: { message: `No mock data for ${method} ${url.origin}${url.pathname}` } }, { status: 404 });
    for (const [m, re, handler] of routes) {
      const match = m === method && re.exec(url.href);
      if (match) { const v = await handler({ url, body, headers: opts.headers || {}, match }); out = v?.__res ? v : res(v); break; }
    }
    const text = typeof out.body === 'string' ? out.body : JSON.stringify(out.body), lower = Object.fromEntries(Object.entries(out.headers).map(([k, v]) => [k.toLowerCase(), v]));
    return {
      ok: out.status < 400, status: out.status, url: url.href, headers: { get: (k) => lower[String(k).toLowerCase()] ?? null },
      text: async () => text, json: async () => JSON.parse(text), arrayBuffer: async () => new TextEncoder().encode(text).buffer,
    };
  };
}

// For ConnectorManager.setMock(): sample credentials and a mock fetch per driver type. `calls` records every request.
export function mockProvider(mocks = MOCKS, calls = []) {
  const of = (type) => { if (!mocks[type]) throw new Error(`No mock data for connector type "${type}"`); return mocks[type]; };
  return { calls, credentials: (type) => ({ ...of(type).credentials }), fetch: (type) => mockFetch(of(type).routes, calls) };
}
