// Image mark-up: draw on a picture (pen, highlighter, arrow, box, ellipse, text) and save the result as a PNG.
// Shapes are kept as data and replayed onto the canvas, so undo is just dropping the last one.
// Works with a pointer or the keyboard: arrow keys move a crosshair, Enter starts and finishes a shape.
export const TOOLS = [
  { id: 'pen', label: 'Pen' }, { id: 'highlight', label: 'Highlighter' }, { id: 'arrow', label: 'Arrow' },
  { id: 'rect', label: 'Box' }, { id: 'ellipse', label: 'Ellipse' }, { id: 'text', label: 'Text' },
];
export const COLORS = [['#ef4444', 'Red'], ['#f59e0b', 'Amber'], ['#22c55e', 'Green'], ['#3b82f6', 'Blue'], ['#111827', 'Black'], ['#ffffff', 'White']];
const MAX_SIDE = 2048;

// Largest size within `max` on the long side that keeps the picture's proportions; never enlarges.
export function fitSize(w, h, max = MAX_SIDE) {
  const k = Math.min(1, max / Math.max(w, h, 1));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}
// The two barb ends of an arrow head at (x1, y1) for a line coming from (x0, y0).
export function arrowHead(x0, y0, x1, y1, size) {
  const a = Math.atan2(y1 - y0, x1 - x0);
  return [-1, 1].map((side) => [x1 - size * Math.cos(a + side * Math.PI / 6), y1 - size * Math.sin(a + side * Math.PI / 6)]);
}

export function drawShape(ctx, s) {
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = s.color; ctx.lineWidth = s.size; ctx.lineCap = ctx.lineJoin = 'round';
  if (s.tool === 'pen' || s.tool === 'highlight') {
    if (s.tool === 'highlight') { ctx.globalAlpha = 0.35; ctx.lineWidth = s.size * 5; }
    ctx.beginPath();
    s.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    if (s.pts.length === 1) ctx.lineTo(s.pts[0][0] + 0.01, s.pts[0][1]); // a tap leaves a dot
    ctx.stroke();
  } else if (s.tool === 'arrow') {
    const head = arrowHead(s.x0, s.y0, s.x1, s.y1, s.size * 4);
    ctx.beginPath(); ctx.moveTo(s.x0, s.y0); ctx.lineTo(s.x1, s.y1); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(head[0][0], head[0][1]); ctx.lineTo(s.x1, s.y1); ctx.lineTo(head[1][0], head[1][1]); ctx.stroke();
  } else if (s.tool === 'rect') ctx.strokeRect(Math.min(s.x0, s.x1), Math.min(s.y0, s.y1), Math.abs(s.x1 - s.x0), Math.abs(s.y1 - s.y0));
  else if (s.tool === 'ellipse') {
    ctx.beginPath(); ctx.ellipse((s.x0 + s.x1) / 2, (s.y0 + s.y1) / 2, Math.abs(s.x1 - s.x0) / 2, Math.abs(s.y1 - s.y0) / 2, 0, 0, 2 * Math.PI); ctx.stroke();
  } else if (s.tool === 'text') {
    ctx.font = `600 ${s.size * 6}px system-ui, sans-serif`; ctx.textBaseline = 'top';
    // An outline in the opposite shade keeps the words readable on any background.
    ctx.lineWidth = Math.max(2, s.size); ctx.strokeStyle = s.color === '#ffffff' ? '#111827' : '#ffffff';
    s.text.split('\n').forEach((line, i) => { const y = s.y + i * s.size * 7; ctx.strokeText(line, s.x, y); ctx.fillText(line, s.x, y); });
  }
  ctx.restore();
}
export function drawAll(ctx, image, shapes, width, height) {
  ctx.clearRect(0, 0, width, height);
  if (image) ctx.drawImage(image, 0, 0, width, height);
  shapes.forEach((s) => drawShape(ctx, s));
}
// In words, for the status line and screen readers.
export function describeShapes(shapes) {
  if (!shapes.length) return 'No annotations yet';
  const label = (s) => (s.tool === 'text' ? `text “${s.text.slice(0, 40)}”` : TOOLS.find((t) => t.id === s.tool).label.toLowerCase());
  return `${shapes.length} annotation${shapes.length === 1 ? '' : 's'}: ${shapes.map(label).join(', ')}`;
}

// open(src, name) -> Promise<{ data: base64, mime: 'image/png' } | null (cancelled)>.
export function initMarkup({ dlg, canvas, tools, status, save, cancel, ask }) {
  const ctx = canvas.getContext('2d');
  let image = null, shapes = [], draft = null, tool = 'arrow', color = COLORS[0][0], cursor = null, done = null, drawing = false;
  const size = () => Math.max(2, Math.round(Math.max(canvas.width, canvas.height) / 250));

  tools.innerHTML = TOOLS.map((t) => `<button type="button" class="act" data-tool="${t.id}" aria-pressed="false">${t.label}</button>`).join('')
    + `<span class="mx-1 text-slate-600" aria-hidden="true">|</span>${COLORS.map(([c, n]) => `<button type="button" class="act" data-color="${c}" aria-pressed="false" aria-label="${n}" title="${n}"><span class="inline-block w-3 h-3 rounded-full align-middle border border-slate-500" style="background:${c}"></span></button>`).join('')}`
    + '<span class="mx-1 text-slate-600" aria-hidden="true">|</span><button type="button" class="act" data-do="undo">↶ Undo</button><button type="button" class="act" data-do="clear">Clear all</button>';
  const sync = () => {
    tools.querySelectorAll('[data-tool]').forEach((b) => { const on = b.dataset.tool === tool; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    tools.querySelectorAll('[data-color]').forEach((b) => { const on = b.dataset.color === color; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    tools.querySelector('[data-do="undo"]').disabled = tools.querySelector('[data-do="clear"]').disabled = !shapes.length;
  };
  const paint = () => {
    drawAll(ctx, image, draft ? [...shapes, draft] : shapes, canvas.width, canvas.height);
    if (cursor) { ctx.save(); ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = Math.max(1, size() / 2); ctx.beginPath(); ctx.moveTo(cursor[0] - 12, cursor[1]); ctx.lineTo(cursor[0] + 12, cursor[1]); ctx.moveTo(cursor[0], cursor[1] - 12); ctx.lineTo(cursor[0], cursor[1] + 12); ctx.stroke(); ctx.restore(); }
  };
  const changed = () => { status.textContent = describeShapes(shapes); canvas.setAttribute('aria-label', `Picture being marked up. ${describeShapes(shapes)}. Arrow keys move the crosshair, Enter starts and finishes a shape.`); sync(); paint(); };
  const at = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height]; };
  const start = ([x, y]) => { draft = tool === 'pen' || tool === 'highlight' ? { tool, color, size: size(), pts: [[x, y]] } : { tool, color, size: size(), x0: x, y0: y, x1: x, y1: y }; };
  const move = ([x, y]) => { if (!draft) return; if (draft.pts) draft.pts.push([x, y]); else { draft.x1 = x; draft.y1 = y; } paint(); };
  const finish = () => { if (!draft) return; const moved = draft.pts || Math.hypot(draft.x1 - draft.x0, draft.y1 - draft.y0) > 3; if (moved) shapes.push(draft); draft = null; changed(); };
  async function addText([x, y]) {
    const text = (await ask('Text to add to the picture'))?.trim();
    if (text) { shapes.push({ tool: 'text', color, size: size(), x, y, text }); changed(); }
    canvas.focus();
  }

  tools.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.tool) tool = b.dataset.tool; else if (b.dataset.color) color = b.dataset.color;
    else if (b.dataset.do === 'undo') shapes.pop(); else if (b.dataset.do === 'clear') shapes = [];
    draft = null; changed();
  });
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button) return; e.preventDefault(); cursor = null;
    if (tool === 'text') { addText(at(e)); return; }
    drawing = true; canvas.setPointerCapture?.(e.pointerId); start(at(e)); paint();
  });
  canvas.addEventListener('pointermove', (e) => { if (drawing) move(at(e)); });
  const up = () => { if (drawing) { drawing = false; finish(); } };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 50 : 10, d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (d) {
      e.preventDefault(); cursor ||= [canvas.width / 2, canvas.height / 2];
      cursor = [Math.min(canvas.width, Math.max(0, cursor[0] + d[0] * size() / 2)), Math.min(canvas.height, Math.max(0, cursor[1] + d[1] * size() / 2))];
      if (draft) move(cursor); else paint();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault(); cursor ||= [canvas.width / 2, canvas.height / 2];
      if (tool === 'text') addText(cursor); else if (draft) finish(); else { start(cursor); paint(); }
    } else if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); shapes.pop(); draft = null; changed(); }
  });
  const close = (result) => { const d = done; done = null; image = null; if (dlg.open) dlg.close(); d?.(result); };
  save.onclick = () => { cursor = null; draft = null; paint(); close({ data: canvas.toDataURL('image/png').split(',')[1], mime: 'image/png' }); };
  cancel.onclick = () => close(null);
  dlg.addEventListener('close', () => close(null)); // Escape

  return {
    open(src) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onerror = () => reject(new Error('this browser cannot display the picture'));
        img.onload = () => {
          Object.assign(canvas, fitSize(img.naturalWidth, img.naturalHeight));
          image = img; shapes = []; draft = null; cursor = null; done = resolve;
          changed(); dlg.showModal(); canvas.focus();
        };
        img.src = src;
      });
    },
  };
}
