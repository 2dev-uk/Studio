// Vendor logos (Simple Icons CDN, falling back to a coloured monogram when offline or unavailable)
// and category icons (inline SVG, always available).
export const VENDORS = {
  gemini: { slug: 'googlegemini', color: '4285F4', mono: 'G' },
  openai: { slug: 'openai', color: '10A37F', mono: 'O' },
  anthropic: { slug: 'anthropic', color: 'D97757', mono: 'A' },
  google: { slug: 'google', color: '4285F4', mono: 'G' },
  microsoft: { slug: 'microsoft', color: '00A4EF', mono: 'M' },
  aws: { slug: 'amazonaws', color: 'FF9900', mono: 'aws' },
  gcp: { slug: 'googlecloud', color: '4285F4', mono: 'GC' },
  github: { slug: 'github', color: 'FFFFFF', mono: 'GH' },
  githubmodels: { slug: 'github', color: 'FFFFFF', mono: 'GH' },
  meta: { slug: 'meta', color: '0866FF', mono: 'M' },
  custom: { color: '94A3B8', mono: '{}' },
};

const svg = (d) => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const CATEGORY_ICONS = {
  ai: svg('<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.7 1.8L21.5 17.5l-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7z"/>'),
  office: svg('<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 012-2h2a2 2 0 012 2v2M3 13h18"/>'),
  cloud: svg('<path d="M7 18a4 4 0 01-.5-7.97A5.5 5.5 0 0117 9a4.5 4.5 0 01.5 9z"/>'),
  dev: svg('<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M14 5l-4 14"/>'),
  custom: svg('<path d="M9 2v6M15 2v6M7 8h10v4a5 5 0 01-10 0zM12 17v5"/>'),
};

// Monogram sits underneath; the <img> hides itself if it cannot load.
export function vendorLogo(type, size = 22) {
  const v = VENDORS[type] || VENDORS.custom, c = `#${v.color}`;
  const mono = `<span style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font:700 ${v.mono.length > 1 ? 8 : 11}px ui-monospace,monospace;color:${c}">${v.mono}</span>`;
  const img = v.slug ? `<img src="https://cdn.simpleicons.org/${v.slug}/${v.color}" alt="" loading="lazy" referrerpolicy="no-referrer" style="position:absolute;inset:3px;width:calc(100% - 6px);height:calc(100% - 6px);background:#1e293b" onerror="this.remove()">` : '';
  return `<span class="relative inline-block shrink-0 rounded-md bg-slate-800/80 border border-slate-700" style="width:${size}px;height:${size}px" title="${type}">${mono}${img}</span>`;
}
