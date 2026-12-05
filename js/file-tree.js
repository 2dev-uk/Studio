// Pure helpers for the selectable file tree (GitHub, Google Drive, OneDrive).
// A file is { path, size?, off? }: `off` marks one that cannot be read as text and so cannot be ticked.
const BINARY = /\.(png|jpe?g|gif|webp|ico|bmp|pdf|zip|gz|tgz|tar|7z|rar|jar|exe|dll|so|dylib|bin|woff2?|ttf|otf|eot|mp[34]|mov|avi|wav|ogg|wasm|class|pyc|docx?|xlsx?|pptx?)$/i;
export const isBinaryPath = (p) => BINARY.test(p);

// files + extra folder paths (folders that are empty or not loaded yet)
// -> nested { dirs: [{ name, path, dirs, files }], files: [{ name, ...file }] }, folders first, A-Z.
export function buildTree(files, dirs = []) {
  const root = { dirs: new Map(), files: [] };
  const walk = (parts) => {
    let n = root;
    parts.forEach((p, i) => {
      if (!n.dirs.has(p)) n.dirs.set(p, { name: p, path: parts.slice(0, i + 1).join('/'), dirs: new Map(), files: [] });
      n = n.dirs.get(p);
    });
    return n;
  };
  for (const d of dirs) walk(d.split('/'));
  for (const f of files) { const parts = f.path.split('/'); walk(parts.slice(0, -1)).files.push({ ...f, name: parts.at(-1) }); }
  const done = (n) => ({ ...n, dirs: [...n.dirs.values()].sort((a, b) => a.name.localeCompare(b.name)).map(done), files: n.files.sort((a, b) => a.name.localeCompare(b.name)) });
  return done(root);
}

// Per folder: how many tickable files it holds (at any depth) and how many of those are selected.
export function dirCounts(files, selected) {
  const out = new Map();
  for (const f of files) {
    if (f.off) continue;
    const parts = f.path.split('/');
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join('/'), c = out.get(d) || { total: 0, picked: 0 };
      c.total++; if (selected.has(f.path)) c.picked++;
      out.set(d, c);
    }
  }
  return out;
}
