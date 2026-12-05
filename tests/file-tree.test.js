import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTree, dirCounts } from '../js/file-tree.js';

const FILES = [{ path: 'src/b.js', size: 2 }, { path: 'README.md', size: 1 }, { path: 'src/lib/a.js', size: 3 }, { path: 'src/logo.png', size: 9, off: true }, { path: 'docs/x.md', size: 4 }];

test('buildTree nests paths with folders first, names sorted, and keeps unloaded folders', () => {
  const t = buildTree(FILES, ['archive/old']);
  assert.deepEqual(t.dirs.map(d => d.path), ['archive', 'docs', 'src']);
  assert.deepEqual(t.dirs[0].dirs.map(d => d.path), ['archive/old']);
  assert.deepEqual(t.files.map(f => f.path), ['README.md']);
  const src = t.dirs[2];
  assert.deepEqual(src.dirs.map(d => d.path), ['src/lib']);
  assert.deepEqual(src.files.map(f => f.name), ['b.js', 'logo.png']);
});

test('dirCounts counts tickable files at every depth and skips unreadable ones', () => {
  const c = dirCounts(FILES, new Set(['src/lib/a.js']));
  assert.deepEqual(c.get('src'), { total: 2, picked: 1 });
  assert.deepEqual(c.get('src/lib'), { total: 1, picked: 1 });
  assert.deepEqual(c.get('docs'), { total: 1, picked: 0 });
});
