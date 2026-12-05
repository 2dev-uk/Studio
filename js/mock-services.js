// In-memory stand-ins for the services the direct drivers call: Google Tasks, Microsoft To Do, the Drive and
// OneDrive note stores, the Telegram Bot API and the HTTP chat bridge. Each returns { fetch, ... } and the fetch
// goes straight into the driver's constructor, so the real driver code runs against sample data with no network.
import { mockFetch } from './mock-data.js';
import { parse, serialize } from './lineage-engine.js';

const res = (body, status = 200) => ({ __res: true, body, status, headers: {} });
const notFound = () => res({ error: { message: 'Not found' } }, 404);
const now = () => new Date().toISOString();

export function mockGoogleTasksApi(tasks = [
  { id: 'tk1', title: 'Review preview build', notes: 'Check spreadsheets and PDFs', status: 'needsAction', due: '2026-12-08T00:00:00.000Z' },
  { id: 'tk2', title: 'Update the manual', status: 'needsAction' },
]) {
  let n = tasks.length;
  return { tasks, fetch: mockFetch([
    ['GET', /\/tasks\/v1\/lists\/@default\/tasks\?/, () => ({ items: tasks.filter((t) => t.status !== 'completed') })],
    ['POST', /\/tasks\/v1\/lists\/@default\/tasks$/, ({ body }) => { const t = { id: `tk${++n}`, status: 'needsAction', ...body }; tasks.push(t); return t; }],
    ['PATCH', /\/tasks\/v1\/lists\/@default\/tasks\/([^/?]+)$/, ({ match, body }) => { const t = tasks.find((x) => x.id === decodeURIComponent(match[1])); return t ? Object.assign(t, body) : notFound(); }],
  ]) };
}

export function mockToDoApi(tasks = [
  { id: 'td1', title: 'Send quarterly numbers', status: 'notStarted', body: { content: 'Use the shared sheet', contentType: 'text' }, dueDateTime: { dateTime: '2026-12-09T00:00:00', timeZone: 'UTC' } },
  { id: 'td2', title: 'Book retro room', status: 'notStarted', body: { content: '', contentType: 'text' } },
]) {
  let n = tasks.length;
  return { tasks, fetch: mockFetch([
    ['GET', /\/me\/todo\/lists$/, () => ({ value: [{ id: 'list1', displayName: 'Tasks', wellknownListName: 'defaultList' }] })],
    ['GET', /\/me\/todo\/lists\/list1\/tasks\?/, () => ({ value: tasks.filter((t) => t.status !== 'completed') })],
    ['POST', /\/me\/todo\/lists\/list1\/tasks$/, ({ body }) => { const t = { id: `td${++n}`, status: 'notStarted', ...body }; tasks.push(t); return t; }],
    ['PATCH', /\/me\/todo\/lists\/list1\/tasks\/([^/?]+)$/, ({ match, body }) => { const t = tasks.find((x) => x.id === decodeURIComponent(match[1])); return t ? Object.assign(t, body) : notFound(); }],
  ]) };
}

// Text of an edit made "somewhere else", for conflict scenarios.
const editedElsewhere = (text) => { const env = parse(text); env.bodyMarkdown += '\n\n_(edited elsewhere)_'; return serialize(env); };

// Google Drive files API as GoogleDriveDriver uses it: numeric versions, revisions with keepForever.
export function mockDriveApi() {
  const files = new Map(); let n = 0;
  const multipart = ({ headers, body }) => {
    const b = /boundary=(.+)$/.exec(headers['Content-Type'])[1], [, meta, text] = String(body).split(`--${b}`).map((p) => p.replace(/^\r\n[^]*?\r\n\r\n/, '').replace(/\r\n$/, ''));
    return { meta: JSON.parse(meta), text };
  };
  const write = (f, text) => { f.version++; f.revisions.push({ id: `r${f.version}`, modifiedTime: now(), keepForever: false, text }); return { id: f.id, version: String(f.version) }; };
  const file = (id) => files.get(id);
  return {
    files, remoteEdit: (id) => write(file(id), editedElsewhere(file(id).revisions.at(-1).text)),
    fetch: mockFetch([
      ['GET', /\/drive\/v3\/files\/([\w-]+)\/revisions\/(\w+)\?alt=media/, ({ match }) => file(match[1])?.revisions.find((r) => r.id === match[2])?.text ?? notFound()],
      ['PATCH', /\/drive\/v3\/files\/([\w-]+)\/revisions\/(\w+)$/, ({ match, body }) => { const r = file(match[1])?.revisions.find((x) => x.id === match[2]); return r ? Object.assign(r, body) && { id: r.id, keepForever: r.keepForever } : notFound(); }],
      ['GET', /\/drive\/v3\/files\/([\w-]+)\/revisions\?/, ({ match }) => (file(match[1]) ? { revisions: file(match[1]).revisions.map(({ text, ...r }) => r) } : notFound())],
      ['GET', /\/drive\/v3\/files\/([\w-]+)\?alt=media/, ({ match }) => file(match[1])?.revisions.at(-1).text ?? notFound()],
      ['GET', /\/drive\/v3\/files\/([\w-]+)\?fields=version/, ({ match }) => (file(match[1]) ? { version: String(file(match[1]).version) } : notFound())],
      ['GET', /\/drive\/v3\/files\?/, () => ({ files: [...files.values()].map((f) => ({ id: f.id, name: f.name, version: String(f.version) })) })],
      ['POST', /\/upload\/drive\/v3\/files\?/, (req) => { const { meta, text } = multipart(req), f = { id: `gd${++n}`, name: meta.name, version: 0, revisions: [] }; files.set(f.id, f); return write(f, text); }],
      ['PATCH', /\/upload\/drive\/v3\/files\/([\w-]+)\?/, (req) => (file(req.match[1]) ? write(file(req.match[1]), multipart(req).text) : notFound())],
    ]),
  };
}

// Microsoft Graph drive items as OneDriveGraphDriver uses them: quoted eTags, If-Match, version history.
export function mockOneDriveApi() {
  const items = new Map(); let n = 0;
  const etag = (f) => `"{mock-${f.id}},${f.versions.length}"`;
  const write = (f, text) => { f.versions.push({ id: `${f.versions.length + 1}.0`, lastModifiedDateTime: now(), text }); return { id: f.id, name: f.name, eTag: etag(f) }; };
  const item = (id) => items.get(id);
  return {
    items, remoteEdit: (id) => write(item(id), editedElsewhere(item(id).versions.at(-1).text)),
    fetch: mockFetch([
      ['GET', /\/me\/drive\/root:\/2DevHarness:\/children/, () => (items.size ? { value: [...items.values()].map((f) => ({ id: f.id, name: f.name, eTag: etag(f) })) } : notFound())],
      ['PUT', /\/me\/drive\/root:\/2DevHarness\/([^:]+):\/content$/, ({ match, body }) => { const f = { id: `od${++n}`, name: decodeURIComponent(match[1]), versions: [] }; items.set(f.id, f); return res(write(f, String(body)), 201); }],
      ['GET', /\/me\/drive\/items\/(\w+)\/versions\/([\d.]+)\/content$/, ({ match }) => item(match[1])?.versions.find((v) => v.id === match[2])?.text ?? notFound()],
      ['POST', /\/me\/drive\/items\/(\w+)\/versions\/([\d.]+)\/restoreVersion$/, ({ match }) => { const v = item(match[1])?.versions.find((x) => x.id === match[2]); if (!v) return notFound(); write(item(match[1]), v.text); return res('', 204); }],
      ['GET', /\/me\/drive\/items\/(\w+)\/versions$/, ({ match }) => (item(match[1]) ? { value: [...item(match[1]).versions].reverse().map(({ text, ...v }) => v) } : notFound())],
      ['GET', /\/me\/drive\/items\/(\w+)\/content$/, ({ match }) => item(match[1])?.versions.at(-1).text ?? notFound()],
      ['PUT', /\/me\/drive\/items\/(\w+)\/content$/, ({ match, body, headers }) => {
        const f = item(match[1]); if (!f) return notFound();
        if (headers['If-Match'] && headers['If-Match'] !== etag(f)) return res({ error: { code: 'resourceModified', message: 'ETag does not match' } }, 412);
        return write(f, String(body));
      }],
      ['GET', /\/me\/drive\/items\/(\w+)\?/, ({ match }) => (item(match[1]) ? { eTag: etag(item(match[1])) } : notFound())],
    ]),
  };
}

// Telegram Bot API. push() queues a customer message; an empty getUpdates waits briefly, like a long poll.
export function mockTelegramApi({ idleMs = 20 } = {}) {
  const updates = [], sent = []; let id = 100;
  return {
    sent, push: (text, from = 'Customer', chatId = 555) => { updates.push({ update_id: ++id, message: { message_id: id, chat: { id: chatId }, from: { first_name: from }, text } }); },
    fetch: mockFetch([
      ['GET', /\/bot[^/]+\/getUpdates\?/, async ({ url }) => {
        const fresh = updates.filter((u) => u.update_id >= Number(url.searchParams.get('offset')));
        if (!fresh.length) await new Promise((r) => setTimeout(r, idleMs));
        return { ok: true, result: fresh };
      }],
      ['POST', /\/bot[^/]+\/sendMessage$/, ({ body }) => { sent.push(body); return { ok: true, result: { message_id: ++id, chat: { id: body.chat_id }, text: body.text } }; }],
    ]),
  };
}

// The generic relay HttpPollConnector talks to: GET poll drains waiting messages, POST send records a reply.
export function mockBridgeApi() {
  const inbound = [], sent = [];
  return {
    sent, pollUrl: 'https://bridge.mock.example/poll', sendUrl: 'https://bridge.mock.example/send',
    push: (text, from = 'Customer', threadId = 'thread-1') => { inbound.push({ threadId, from, text }); },
    fetch: mockFetch([
      ['GET', /bridge\.mock\.example\/poll$/, () => inbound.splice(0)],
      ['POST', /bridge\.mock\.example\/send$/, ({ body }) => { sent.push(body); return { ok: true }; }],
    ]),
  };
}
