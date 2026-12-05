#!/usr/bin/env node
// MCP server for 2Dev Studio: lets an AI agent run the project's own JavaScript as tools over stdio
// (JSON-RPC 2.0, one message per line). No dependencies.   Start:  node mcp/server.js [--root <folder>]
//
// What it cannot do: the Studio app keeps its keys in the browser, so nothing here can read them. Connector
// tools therefore answer with the mock data (js/mock-data.js) and say so; they never call a real service.
// File tools only read inside --root (default: the folder the server was started in).
import { readFile, stat, realpath } from 'node:fs/promises';
import { resolve, sep, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { formatFor, PLATFORMS } from '../js/platform-format.js';
import { md } from '../js/markdown.js';
import { highlight } from '../js/highlight.js';
import { diffLines, diffStats } from '../js/diff.js';
import { readAttachments } from '../js/attachments.js';
import { formatOf, previewHtml } from '../js/preview.js';
import { checkUrl, API_POLICY, ASSET_POLICY } from '../js/http-guard.js';
import { ConnectorManager, DRIVERS } from '../js/connectors.js';
import { mockProvider, MOCKS } from '../js/mock-data.js';
import { emailsText } from '../js/email.js';
import { modelInfo, estimateCost, settingsFor } from '../js/models.js';

export const SERVER = { name: '2dev-studio', version: '1.0.0' };
const PROTOCOL = '2024-11-05', MAX_FILE = 20 * 1024 * 1024;
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const schema = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });

// Reads one file under the root as the app would read an attachment.
async function loadFile(root, path) {
  const base = await realpath(root), full = await realpath(resolve(base, String(path))).catch(() => { throw new Error(`No such file: ${path}`); });
  if (full !== base && !full.startsWith(base + sep)) throw new Error(`${path} is outside the folder this server may read`);
  const info = await stat(full);
  if (!info.isFile()) throw new Error(`${path} is not a file`);
  if (info.size > MAX_FILE) throw new Error(`${path} is larger than 20 MB`);
  const bytes = await readFile(full), blob = new Blob([bytes]);
  const { items, problems } = await readAttachments([{ name: basename(full), type: '', size: blob.size, slice: (a, b) => blob.slice(a, b), arrayBuffer: () => blob.arrayBuffer() }]);
  if (!items.length) throw new Error(problems[0] || `Could not read ${path}`);
  return { file: items[0], problems };
}
const mockManager = () => new ConnectorManager({ vault: { get: () => undefined, all: () => ({}), set() {}, delete() {} }, fetch: async () => { throw new Error('live calls are disabled'); }, mock: mockProvider() });

// name -> { description, inputSchema, run(args, ctx) -> text | object }
export const TOOLS = {
  studio_list_platforms: {
    description: 'List the platforms a reply can be formatted for (GitHub, Jira, WhatsApp, Messenger, Instagram) with each one\'s formatting rules and length limit.',
    inputSchema: schema({}),
    run: () => Object.entries(PLATFORMS).map(([id, p]) => ({ id, label: p.label, rules: p.summary, limit: p.limit, unit: p.unit })),
  },
  studio_format_for_platform: {
    description: 'Rewrite Markdown using a platform\'s own formatting rules. Returns the message(s) to post and notes about limits or things the platform cannot show.',
    inputSchema: schema({ platform: str('Platform id', { enum: Object.keys(PLATFORMS) }), markdown: str('The Markdown text to convert') }),
    run: ({ platform, markdown }) => formatFor(platform, markdown),
  },
  studio_render_markdown: {
    description: 'Render Markdown to the sanitised HTML the Studio chat shows (everything escaped; only http(s) and mailto links).',
    inputSchema: schema({ markdown: str('Markdown text') }),
    run: ({ markdown }) => md(markdown),
  },
  studio_highlight_code: {
    description: 'Syntax-colour source code as escaped HTML spans, as the Studio code view does.',
    inputSchema: schema({ code: str('Source code'), language: str('Language name or file extension, e.g. js, css, html, md, py') }, ['code']),
    run: ({ code, language }) => highlight(code, language || ''),
  },
  studio_diff: {
    description: 'Compare two versions of a text line by line. Returns counts and a listing where "+" lines were added and "-" lines removed.',
    inputSchema: schema({ before: str('Earlier version'), after: str('Later version') }),
    run: ({ before, after }) => { const ops = diffLines(before, after); return { ...diffStats(ops), diff: ops.map((o) => `${o.op} ${o.text}`).join('\n') }; },
  },
  studio_read_file: {
    description: 'Read a local file the way Studio reads an attachment: the format is taken from the file\'s bytes; Word (.docx) becomes text and Excel (.xlsx, .xls) becomes CSV. Images and PDFs are reported, not returned.',
    inputSchema: schema({ path: str('Path of the file, relative to the server\'s root folder') }),
    run: async ({ path }, { root }) => {
      const { file, problems } = await loadFile(root, path), kind = formatOf(file).label;
      return file.text === undefined ? { name: file.name, kind, mime: file.mime, base64Chars: file.data.length, problems } : { name: file.name, kind, text: file.text, problems };
    },
  },
  studio_preview_file: {
    description: 'Build the HTML preview Studio shows for a file: tables for spreadsheets and CSV, an outline for OpenAPI, highlighted code, sandboxed HTML, and so on.',
    inputSchema: schema({ path: str('Path of the file, relative to the server\'s root folder') }),
    run: async ({ path }, { root }) => { const { file } = await loadFile(root, path); return { name: file.name, kind: formatOf(file).label, html: previewHtml(file) }; },
  },
  studio_check_url: {
    description: 'Check a web address against Studio\'s HTTP guardrails. "api" is the policy for calling a configured service; "asset" is the stricter policy for downloading a file.',
    inputSchema: schema({ url: str('The address to check'), policy: str('Which policy to apply', { enum: ['api', 'asset'] }) }, ['url']),
    run: ({ url, policy }) => { try { return { allowed: true, url: checkUrl(url, policy === 'asset' ? ASSET_POLICY : API_POLICY).href }; } catch (err) { return { allowed: false, code: err.code, reason: err.message }; } },
  },
  studio_model_info: {
    description: 'Look up what Studio knows about an AI model (prices per million tokens, context size, maximum output, vision) and clamp chat settings to what it accepts. Optionally estimate the cost of a request.',
    inputSchema: schema({ provider: str('Provider', { enum: ['gemini', 'openai', 'anthropic'] }), model: str('Model id'), temperature: { type: 'number' }, maxTokens: { type: 'number' }, tokensIn: { type: 'number' }, tokensOut: { type: 'number' } }, ['provider', 'model']),
    run: ({ provider, model, temperature, maxTokens, tokensIn, tokensOut }) => {
      const info = modelInfo(provider, model);
      return { known: !!info, info, settings: settingsFor(provider, model, { temperature, maxTokens }), costUsd: tokensIn == null && tokensOut == null ? undefined : estimateCost(info, tokensIn, tokensOut) };
    },
  },
  studio_list_connectors: {
    description: 'List every Studio connector (AI models, Google, Microsoft, AWS, Google Cloud, GitHub, Meta, custom APIs) with its capabilities and sample arguments.',
    inputSchema: schema({}),
    run: () => DRIVERS.map((d) => ({ id: d.type, label: d.label, category: d.category, capabilities: d.capabilities.map((c) => ({ id: c.id, label: c.label, writes: !!c.write, sampleArgs: MOCKS[d.type].args[c.id] })) })),
  },
  studio_call_connector: {
    description: 'Run one capability of a Studio connector through the real driver code. MOCK DATA ONLY: the answer is sample data and no real service is contacted, because the user\'s keys stay in their browser.',
    inputSchema: schema({ connector: str('Connector id from studio_list_connectors'), capability: str('Capability id'), args: { type: 'object', description: 'Arguments for the capability; omit to use the sample arguments' } }, ['connector', 'capability']),
    run: async ({ connector, capability, args }) => {
      const data = await mockManager().call(connector, capability, args ?? MOCKS[connector]?.args[capability]);
      const { raw, ...rest } = data && typeof data === 'object' && !Array.isArray(data) ? data : { value: data };
      const mail = capability === 'gmail.list' || capability === 'mail.list' ? { asText: emailsText(data) } : {};
      return { mock: true, note: 'Sample data from js/mock-data.js. No real service was contacted.', result: 'value' in rest && Object.keys(rest).length === 1 ? rest.value : rest, ...mail };
    },
  },
};

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
function checkArgs(tool, args) {
  const { properties, required } = tool.inputSchema;
  for (const k of required) if (args[k] === undefined) return `Missing argument "${k}"`;
  for (const [k, v] of Object.entries(args)) {
    const p = properties[k];
    if (!p) return `Unknown argument "${k}"`;
    if (p.type === 'object' ? !v || typeof v !== 'object' || Array.isArray(v) : typeof v !== p.type) return `Argument "${k}" must be a ${p.type}`;
    if (p.enum && !p.enum.includes(v)) return `Argument "${k}" must be one of: ${p.enum.join(', ')}`;
  }
  return null;
}

// One JSON-RPC message in -> the reply (or null for a notification).
export async function handle(msg, ctx = { root: process.cwd() }) {
  const id = msg?.id;
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(id ?? null, -32600, 'Not a JSON-RPC 2.0 request');
  if (id === undefined) return null; // notifications (e.g. notifications/initialized) need no answer
  if (msg.method === 'initialize') return ok(id, { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: SERVER, instructions: 'Tools run 2Dev Studio\'s own code. Connector tools return mock data only.' });
  if (msg.method === 'ping') return ok(id, {});
  if (msg.method === 'tools/list') return ok(id, { tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema })) });
  if (msg.method === 'tools/call') {
    const tool = TOOLS[msg.params?.name], args = msg.params?.arguments ?? {};
    if (!tool) return fail(id, -32602, `Unknown tool "${msg.params?.name}"`);
    const bad = typeof args !== 'object' || Array.isArray(args) ? 'Arguments must be an object' : checkArgs(tool, args);
    if (bad) return fail(id, -32602, bad);
    try {
      const out = await tool.run(args, ctx);
      return ok(id, { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }] });
    } catch (err) { return ok(id, { content: [{ type: 'text', text: err?.message || String(err) }], isError: true }); }
  }
  return fail(id, -32601, `Unknown method "${msg.method}"`);
}

// Line-delimited JSON over stdin/stdout. Requests are answered in order.
export function serve({ input = process.stdin, output = process.stdout, root = process.cwd() } = {}) {
  let buf = '', queue = Promise.resolve();
  const send = (m) => { if (m) output.write(JSON.stringify(m) + '\n'); };
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    buf += chunk;
    for (let nl; (nl = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { queue = queue.then(() => send(fail(null, -32700, 'Message is not valid JSON'))); continue; }
      queue = queue.then(() => handle(msg, { root })).then(send, (err) => send(fail(msg?.id ?? null, -32603, err?.message || 'Internal error')));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--root');
  serve({ root: i > 0 && process.argv[i + 1] ? resolve(process.argv[i + 1]) : process.cwd() });
}
