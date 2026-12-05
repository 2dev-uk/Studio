import test from 'node:test';
import assert from 'node:assert/strict';
import { fitSize, arrowHead, drawShape, drawAll, describeShapes, TOOLS } from '../js/markup.js';

// Records every canvas call and property set, in order.
const fakeCtx = () => { const log = []; return new Proxy({ log }, { get: (t, k) => (k === 'log' ? log : (...a) => log.push([k, ...a.map((v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v))])), set: (t, k, v) => { log.push([`${String(k)}=`, v]); return true; } }); };
const calls = (shape) => { const c = fakeCtx(); drawShape(c, shape); return c.log; };
const names = (log) => log.map((c) => c[0]).filter((n) => !n.endsWith('='));

test('fitSize shrinks large pictures in proportion and never enlarges', () => {
  assert.deepEqual(fitSize(4096, 2048), { width: 2048, height: 1024 });
  assert.deepEqual(fitSize(300, 200), { width: 300, height: 200 });
  assert.deepEqual(fitSize(10000, 1), { width: 2048, height: 1 });
});

test('arrowHead puts both barbs behind the tip, either side of the line', () => {
  const [[ax, ay], [bx, by]] = arrowHead(0, 0, 100, 0, 10);
  assert.ok(Math.abs(ax - 91.34) < 0.01 && Math.abs(bx - 91.34) < 0.01);
  assert.ok(Math.abs(ay - 5) < 0.01 && Math.abs(by + 5) < 0.01);
});

test('each tool draws what it says', () => {
  assert.deepEqual(names(calls({ tool: 'pen', color: '#f00', size: 4, pts: [[1, 2], [3, 4], [5, 6]] })), ['save', 'beginPath', 'moveTo', 'lineTo', 'lineTo', 'stroke', 'restore']);
  const hl = calls({ tool: 'highlight', color: '#ff0', size: 4, pts: [[1, 2]] });
  assert.ok(hl.some((c) => c[0] === 'globalAlpha=' && c[1] === 0.35) && hl.some((c) => c[0] === 'lineWidth=' && c[1] === 20));
  assert.deepEqual(names(hl), ['save', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'restore'], 'a single tap still leaves a mark');
  assert.deepEqual(calls({ tool: 'rect', color: '#f00', size: 2, x0: 50, y0: 60, x1: 10, y1: 20 }).find((c) => c[0] === 'strokeRect'), ['strokeRect', 10, 20, 40, 40]);
  assert.deepEqual(calls({ tool: 'ellipse', color: '#f00', size: 2, x0: 0, y0: 0, x1: 40, y1: 20 }).find((c) => c[0] === 'ellipse').slice(0, 5), ['ellipse', 20, 10, 20, 10]);
  assert.deepEqual(names(calls({ tool: 'arrow', color: '#f00', size: 2, x0: 0, y0: 0, x1: 50, y1: 0 })).filter((n) => n === 'stroke').length, 2);
  const text = calls({ tool: 'text', color: '#ffffff', size: 3, x: 5, y: 7, text: 'one\ntwo' });
  assert.deepEqual(text.filter((c) => c[0] === 'fillText'), [['fillText', 'one', 5, 7], ['fillText', 'two', 5, 28]]);
  assert.ok(text.some((c) => c[0] === 'strokeStyle=' && c[1] === '#111827'), 'white text gets a dark outline');
  for (const t of TOOLS) assert.ok(t.id && t.label);
});

test('drawAll paints the picture, then the shapes in order; describeShapes puts them in words', () => {
  const c = fakeCtx(), img = {}, shapes = [{ tool: 'rect', color: '#f00', size: 2, x0: 0, y0: 0, x1: 5, y1: 5 }, { tool: 'text', color: '#f00', size: 2, x: 0, y: 0, text: 'Fix this' }];
  drawAll(c, img, shapes, 100, 50);
  assert.deepEqual(c.log.slice(0, 2), [['clearRect', 0, 0, 100, 50], ['drawImage', img, 0, 0, 100, 50]]);
  assert.ok(names(c.log).indexOf('strokeRect') < names(c.log).indexOf('fillText'));
  assert.equal(describeShapes(shapes), '2 annotations: box, text “Fix this”');
  assert.equal(describeShapes([]), 'No annotations yet');
});
