// "Add from" browser: one selectable file tree for GitHub, Google Drive and OneDrive.
// GitHub: choose a repository, then the whole tree arrives in one call. Drive and OneDrive: folders load when opened.
import { buildTree, dirCounts, isBinaryPath } from './file-tree.js';

export const SOURCES = [
  { type: 'github', label: 'GitHub', cap: 'contents.read' },
  { type: 'google', label: 'Google Drive', cap: 'drive.read' },
  { type: 'microsoft', label: 'OneDrive', cap: 'files.read' },
];
const MAX_PICK = 60, REPO_NAME = /^[\w-][\w.-]*\/[\w.-]+$/;
const G_FOLDER = 'application/vnd.google-apps.folder';
const G_READABLE = /^application\/vnd\.google-apps\.(document|spreadsheet)$|^text\/|json$|markdown$/;
const fmtSize = (n) => n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;

// onAdd({ name, text, mimeType? }) receives each chosen file (mimeType for Google Drive); onDone() runs after a batch; onError(message) reports failures.
export function initFileBrowser({ mgr, box, esc, reasons, onAdd, onDone, onError }) {
  let br = null; // { type, repos, repo, ref, q, files, dirs: Map<path, { id, loaded }>, truncated, sel, open, adding }
  const label = () => SOURCES.find((s) => s.type === br.type).label;
  const call = (cap, args) => mgr.call(br.type, cap, args);
  const lazy = () => br.type !== 'github';
  const inTree = () => lazy() || !!br.repo;

  function freePath(parent, name) {
    const base = (parent ? parent + '/' : '') + String(name).replace(/\//g, '∕');
    let p = base;
    for (let n = 2; br.dirs.has(p) || br.files.some((f) => f.path === p); n++) p = `${base} (${n})`;
    return p;
  }
  // Loads one Drive / OneDrive folder ('' is the top level) into the tree.
  async function loadDir(path) {
    const mine = br, d = path ? br.dirs.get(path) : { id: undefined };
    const items = br.type === 'google' ? await call('drive.list', { parent: d.id || 'root' }) : await call('files.children', { id: d.id });
    if (br !== mine) return;
    for (const x of items) {
      const folder = br.type === 'google' ? x.mimeType === G_FOLDER : !!x.folder, p = freePath(path, x.name);
      if (folder) br.dirs.set(p, { id: x.id, loaded: false });
      else br.files.push({ path: p, size: x.size == null ? undefined : +x.size, id: x.id, name0: x.name, mimeType: x.mimeType, off: br.type === 'google' ? !G_READABLE.test(x.mimeType || '') : isBinaryPath(x.name) });
    }
    if (path) d.loaded = true;
  }
  const read = (f) => br.type === 'github' ? call('contents.read', { repo: br.repo, path: f.path })
    : call(br.type === 'google' ? 'drive.read' : 'files.read', { id: f.id, name: f.name0, mimeType: f.mimeType });

  const head = (title, extra = '') => `<div class="flex items-center gap-2 text-[11px] font-mono text-slate-400 mb-1"><span class="font-semibold text-slate-200 truncate">${esc(title)}</span>${extra}<button data-bx class="ml-auto underline shrink-0">Close</button></div>`;

  async function load() {
    box.classList.remove('hidden');
    box.innerHTML = '<div class="text-xs text-slate-400">Loading…</div>';
    const mine = br;
    try {
      Object.assign(br, { q: '', files: [], dirs: new Map(), sel: new Set(), open: new Set(), truncated: false });
      if (lazy()) await loadDir('');
      else if (br.repo) { const r = await call('contents.list', { repo: br.repo, ref: br.ref, recursive: true }); br.files = r.items.map((f) => ({ ...f, off: isBinaryPath(f.path) })); br.truncated = r.truncated; }
      else br.repos = await call('repos.list');
    } catch (err) {
      if (br === mine) box.innerHTML = head(label(), br.repo ? '<button data-bk class="underline shrink-0">← Repositories</button>' : '') + `<div class="text-xs text-rose-300">${esc(reasons[err.code] || err.message)}</div>`;
      return;
    }
    if (br !== mine) return; // closed or switched while loading
    const refresh = '<button data-brf class="underline shrink-0">↻ Refresh</button>';
    box.innerHTML = (inTree()
      ? head(br.repo ? `GitHub · ${br.repo}` : label(), (br.repo ? '<button data-bk class="underline shrink-0">← Repositories</button>' : '') + refresh)
        + `<input data-bq class="fld mb-1" placeholder="${lazy() ? 'Filter the files loaded so far…' : 'Filter files by path…'}" aria-label="Filter files" />`
      : head('GitHub · your repositories', refresh) + '<input data-bq class="fld mb-1" placeholder="Filter, or type owner/name to open any public repository" aria-label="Filter repositories" />')
      + '<div data-blist class="max-h-72 overflow-y-auto"></div>'
      + (inTree() ? `${br.truncated ? '<div class="text-[10px] text-amber-300 pt-1">This repository is very large: GitHub returned only part of the file list.</div>' : ''}
        <div class="flex flex-wrap items-center gap-2 pt-1.5 mt-1 border-t border-slate-800 text-[11px] font-mono text-slate-400"><span data-bcount></span><button data-bclear class="underline">Clear</button>
        <button data-badd class="ml-auto px-3 py-1 rounded-lg bg-sky-500 text-slate-950 font-semibold disabled:opacity-40">Add selected</button></div>` : '');
    list();
  }

  const fileRow = (f, text) => `<label class="flex items-center gap-1.5 text-xs py-0.5 ${f.off ? 'opacity-40' : 'cursor-pointer'}" title="${f.off ? 'Cannot be read as text' : esc(f.path)}"><input type="checkbox" data-tf="${esc(f.path)}" ${f.off ? 'disabled' : ''} /><span class="truncate">📄 ${esc(text)}</span><span class="ml-auto pl-2 text-[10px] font-mono text-slate-500 shrink-0">${fmtSize(f.size)}</span></label>`;
  const dirHtml = (n) => n.dirs.map((d) => {
    const pending = br.dirs.get(d.path)?.loaded === false;
    return `<details data-dir="${esc(d.path)}" ${br.open.has(d.path) ? 'open' : ''}><summary class="flex items-center gap-1.5 text-xs py-0.5 cursor-pointer"><input type="checkbox" data-td="${esc(d.path)}" aria-label="Select everything in ${esc(d.path)}" /><span class="truncate">📁 ${esc(d.name)}</span><span data-dc="${esc(d.path)}" class="ml-auto pl-2 text-[10px] font-mono text-slate-500 shrink-0"></span></summary>
      <div class="ml-4 border-l border-slate-800 pl-2">${pending ? '<div class="text-[11px] text-slate-500 py-0.5">Loading…</div>' : dirHtml(d) || '<div class="text-[11px] text-slate-500 py-0.5">Empty folder</div>'}</div></details>`;
  }).join('') + n.files.map((f) => fileRow(f, f.name)).join('');

  // Fills the area under the filter box: repositories, the folder tree, or (while filtering) a flat list of matches.
  function list() {
    const el = box.querySelector('[data-blist]'), typed = br.q.trim(), q = typed.toLowerCase();
    if (!el) return;
    if (!inTree()) {
      const rows = br.repos.map((x, n) => ({ x, n })).filter(({ x }) => !q || x.full_name.toLowerCase().includes(q))
        .map(({ x, n }) => `<button data-bi="${n}" class="text-left text-xs px-2 py-1 rounded hover:bg-slate-800 truncate" title="${esc(x.description || x.full_name)}">${x.private ? '🔒' : '📁'} ${esc(x.full_name)}</button>`);
      if (REPO_NAME.test(typed) && !br.repos.some((x) => x.full_name.toLowerCase() === q)) rows.push(`<button data-bopen="${esc(typed)}" class="text-left text-xs px-2 py-1 rounded hover:bg-slate-800 text-sky-300 truncate">↗ Open ${esc(typed)}</button>`);
      el.innerHTML = rows.length ? `<div class="flex flex-col">${rows.join('')}</div>` : '<div class="text-xs text-slate-500">No repository matches. Type owner/name to open a public one.</div>';
      return;
    }
    const keep = el.scrollTop;
    if (q) {
      const hits = br.files.filter((f) => f.path.toLowerCase().includes(q));
      el.innerHTML = hits.slice(0, 300).map((f) => fileRow(f, f.path)).join('') + (hits.length > 300 ? `<div class="text-[10px] text-slate-500 py-1">…and ${hits.length - 300} more: narrow the filter.</div>` : '') || '<div class="text-xs text-slate-500">No file matches.</div>';
    } else el.innerHTML = dirHtml(buildTree(br.files, [...br.dirs.keys()])) || '<div class="text-xs text-slate-500">Nothing here.</div>';
    el.scrollTop = keep;
    sync();
  }

  // Reflects the selection in every checkbox, folder counter and the footer without rebuilding the tree.
  function sync() {
    const counts = dirCounts(br.files, br.sel);
    box.querySelectorAll('[data-tf]').forEach((c) => { c.checked = br.sel.has(c.dataset.tf); });
    box.querySelectorAll('[data-td]').forEach((c) => {
      const n = counts.get(c.dataset.td) || { total: 0, picked: 0 };
      c.checked = n.total > 0 && n.picked === n.total; c.indeterminate = n.picked > 0 && n.picked < n.total; c.disabled = !n.total;
      c.title = n.total ? 'Select every readable file in this folder' : 'Open the folder first to load its files';
    });
    box.querySelectorAll('[data-dc]').forEach((s) => { const n = counts.get(s.dataset.dc); s.textContent = br.dirs.get(s.dataset.dc)?.loaded === false ? '…' : n?.picked ? `${n.picked}/${n.total}` : n ? String(n.total) : ''; });
    const picked = br.files.filter((f) => br.sel.has(f.path)), bytes = picked.reduce((n, f) => n + (f.size || 0), 0), over = picked.length > MAX_PICK;
    box.querySelector('[data-bcount]').textContent = picked.length ? `${picked.length} selected${bytes ? ` · ${fmtSize(bytes)} · ≈ ${Math.ceil(bytes / 4).toLocaleString()} tokens` : ''}${over ? ` · max ${MAX_PICK} per add` : ''}` : 'Tick files or folders to add them to the context';
    const add = box.querySelector('[data-badd]');
    if (!br.adding) { add.disabled = !picked.length || over; add.textContent = picked.length ? `Add ${picked.length} file${picked.length > 1 ? 's' : ''}` : 'Add selected'; }
  }

  async function addSelected() {
    const mine = br, picked = br.files.filter((f) => br.sel.has(f.path)), failed = [], btn = box.querySelector('[data-badd]');
    const prefix = br.repo ? br.repo.split('/')[1] + '/' : '';
    br.adding = true; btn.disabled = true;
    for (let i = 0; i < picked.length && br === mine; i++) {
      btn.textContent = `Adding ${i + 1}/${picked.length}…`;
      try {
        const r = await read(picked[i]);
        if (r.text == null) failed.push(picked[i].path);
        else { onAdd({ name: prefix + picked[i].path, text: r.text, mimeType: picked[i].mimeType }); mine.sel.delete(picked[i].path); }
      } catch (err) { failed.push(`${picked[i].path} (${err.message})`); if (err.code !== 'http') break; }
    }
    mine.adding = false;
    onDone();
    if (failed.length) onError(`Could not add ${failed.length} file${failed.length > 1 ? 's' : ''} from ${label()}: ${failed.slice(0, 5).join('; ')}${failed.length > 5 ? '…' : ''}`);
    if (br === mine) sync();
  }

  const openRepo = (repo, ref) => { br.repo = repo; br.ref = ref; load(); };
  box.addEventListener('click', (e) => {
    if (!br) return;
    const on = (sel) => e.target.closest(sel);
    if (on('[data-bx]')) { box.classList.add('hidden'); br = null; }
    else if (on('[data-bk]')) { br.repo = null; load(); }
    else if (on('[data-brf]')) load();
    else if (on('[data-bclear]')) { br.sel.clear(); sync(); }
    else if (on('[data-badd]')) addSelected();
    else if (on('[data-bopen]')) openRepo(on('[data-bopen]').dataset.bopen);
    else if (on('[data-bi]')) { const x = br.repos[+on('[data-bi]').dataset.bi]; openRepo(x.full_name, x.default_branch); }
  });
  box.addEventListener('input', (e) => { if (br && e.target.matches('[data-bq]')) { br.q = e.target.value; list(); } });
  box.addEventListener('change', (e) => {
    if (!br || !inTree()) return;
    const f = e.target.dataset.tf, d = e.target.dataset.td;
    if (f !== undefined) e.target.checked ? br.sel.add(f) : br.sel.delete(f);
    else if (d !== undefined) br.files.filter((x) => !x.off && x.path.startsWith(d + '/')).forEach((x) => e.target.checked ? br.sel.add(x.path) : br.sel.delete(x.path));
    else return;
    sync();
  });
  // Remembers which folders are open and loads a Drive / OneDrive folder the first time it is opened.
  box.addEventListener('toggle', async (e) => {
    const path = e.target.dataset?.dir; if (!br || path === undefined) return;
    if (!e.target.open) { br.open.delete(path); return; }
    br.open.add(path);
    const d = br.dirs.get(path), mine = br;
    if (!d || d.loaded !== false || d.loading) return;
    d.loading = true;
    try { await loadDir(path); } catch (err) { d.loaded = true; onError(`${label()}: ${reasons[err.code] || err.message}`); }
    d.loading = false;
    if (br === mine) list();
  }, true);

  return { open(type) { br = { type, repo: null }; load(); } };
}
