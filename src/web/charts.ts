// Inline SVG charts with text summaries for screen readers. Attributes only (no style attributes, CSP-safe).
import { esc } from './html.ts';

export function sparkline(points: Array<{ at: number; uses: number }>, label: string): string {
  if (points.length < 2) return `<p class="muted small">Not enough readings to draw a line yet.</p>`;
  const w = 320, h = 120, pad = 18;
  const xs = points.map((p) => p.at);
  const ys = points.map((p) => p.uses);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const y0 = 0, y1 = Math.max(...ys) * 1.1 || 1;
  const X = (t: number) => pad + ((t - x0) / Math.max(1, x1 - x0)) * (w - pad * 2);
  const Y = (v: number) => h - pad - ((v - y0) / (y1 - y0)) * (h - pad * 2);
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.at).toFixed(1)},${Y(p.uses).toFixed(1)}`).join(' ');
  const dots = points.map((p) => `<circle cx="${X(p.at).toFixed(1)}" cy="${Y(p.uses).toFixed(1)}" r="4" fill="#c6f135"/>`).join('');
  const rows = points.map((p) => `<tr><td>${new Date(p.at).toISOString().slice(11, 16)} UTC</td><td class="num">${p.uses}</td></tr>`).join('');
  return `<figure>
<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}: ${points.map((p) => p.uses).join(', ')} uses">
<path d="${path}" fill="none" stroke="#c6f135" stroke-width="2"/>${dots}
</svg>
<details><summary class="small">Readings as a table</summary><table><caption class="sr-only">${esc(label)}</caption><thead><tr><th scope="col">Time</th><th scope="col">Cumulative uses</th></tr></thead><tbody>${rows}</tbody></table></details>
</figure>`;
}

export function barChart(items: Array<{ label: string; value: number | null }>, label: string): string {
  const known = items.filter((i) => i.value !== null) as Array<{ label: string; value: number }>;
  const max = Math.max(1, ...known.map((i) => Math.abs(i.value)));
  const w = 320, h = 150, base = 110;
  const bw = 60;
  const bars = items.map((it, i) => {
    const x = 20 + i * 100;
    if (it.value === null) return `<text x="${x}" y="${base - 6}">n/a</text><text x="${x}" y="${base + 18}">${esc(it.label)}</text>`;
    const bh = Math.round((Math.abs(it.value) / max) * 80);
    const y = it.value >= 0 ? base - bh : base;
    return `<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(bh, 2)}" rx="6" fill="${it.value >= 0 ? '#c6f135' : '#ef8a7a'}"/><text x="${x}" y="${base - bh - 6}">${it.value > 0 ? '+' : ''}${it.value}</text><text x="${x}" y="${base + 18}">${esc(it.label)}</text>`;
  }).join('');
  const table = items.map((i) => `<tr><th scope="row">${esc(i.label)}</th><td class="num">${i.value === null ? 'Not enough history' : (i.value > 0 ? '+' : '') + i.value}</td></tr>`).join('');
  return `<figure><svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}"><line x1="10" x2="310" y1="${base}" y2="${base}" stroke="#333940"/>${bars}</svg>
<details><summary class="small">Values as a table</summary><table><caption class="sr-only">${esc(label)}</caption><tbody>${table}</tbody></table></details></figure>`;
}
