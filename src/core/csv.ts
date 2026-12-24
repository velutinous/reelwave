// CSV parsing and validation for Reel metric imports. Untrusted input: size and row limits, no formula evaluation.

export const REEL_CSV_COLUMNS = ['permalink', 'published_at', 'format', 'views', 'reach', 'shares', 'saves', 'follows', 'watch_seconds'] as const;
export const MAX_CSV_BYTES = 1_000_000;
export const MAX_CSV_ROWS = 500;

export type ReelRow = {
  line: number;
  permalink: string;
  publishedAt: number;
  format: string;
  views: number | null;
  reach: number | null;
  shares: number | null;
  saves: number | null;
  follows: number | null;
  watchSeconds: number | null;
};

export type RowError = { line: number; message: string };
export type ImportPreview = { rows: ReelRow[]; errors: RowError[]; duplicates: number; totalLines: number };

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.length > 0)) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.length > 0)) rows.push(row);
  return rows;
}

const INSTAGRAM_URL = /^https:\/\/(www\.)?instagram\.com\/(reel|p)\/[A-Za-z0-9_-]{5,40}\/?$/;

export function normalizePermalink(raw: string): string | null {
  const trimmed = raw.trim().split('?')[0]!.replace(/\/+$/, '') + '/';
  if (!INSTAGRAM_URL.test(trimmed)) return null;
  return trimmed.replace('://www.', '://');
}

function optionalInt(v: string | undefined, name: string, errors: string[]): number | null {
  const t = (v ?? '').trim();
  if (t === '') return null;
  if (!/^\d{1,12}$/.test(t)) { errors.push(`${name} must be a whole number`); return null; }
  return Number(t);
}

export function validateReelCsv(text: string, now: number): ImportPreview {
  if (new TextEncoder().encode(text).length > MAX_CSV_BYTES) {
    return { rows: [], errors: [{ line: 0, message: 'File is larger than 1 MB' }], duplicates: 0, totalLines: 0 };
  }
  const table = parseCsv(text.replace(/^\uFEFF/, ''));
  if (table.length === 0) return { rows: [], errors: [{ line: 0, message: 'The file is empty' }], duplicates: 0, totalLines: 0 };
  const header = table[0]!.map((h) => h.trim().toLowerCase());
  const missing = REEL_CSV_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length) return { rows: [], errors: [{ line: 1, message: `Missing columns: ${missing.join(', ')}` }], duplicates: 0, totalLines: table.length - 1 };
  const idx = Object.fromEntries(REEL_CSV_COLUMNS.map((c) => [c, header.indexOf(c)])) as Record<(typeof REEL_CSV_COLUMNS)[number], number>;
  const body = table.slice(1);
  if (body.length > MAX_CSV_ROWS) return { rows: [], errors: [{ line: 0, message: `At most ${MAX_CSV_ROWS} rows per import` }], duplicates: 0, totalLines: body.length };

  const rows: ReelRow[] = [];
  const errors: RowError[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  body.forEach((cells, i) => {
    const line = i + 2;
    const get = (c: (typeof REEL_CSV_COLUMNS)[number]) => cells[idx[c]] ?? '';
    const rowErrors: string[] = [];
    const permalink = normalizePermalink(get('permalink'));
    if (!permalink) rowErrors.push('permalink must be an https instagram.com/reel/ or /p/ link');
    const dateText = get('published_at').trim();
    const publishedAt = Date.parse(dateText);
    if (!/^\d{4}-\d{2}-\d{2}/.test(dateText) || Number.isNaN(publishedAt)) rowErrors.push('published_at must be an ISO date like 2026-05-01');
    else if (publishedAt > now) rowErrors.push('published_at is in the future');
    const format = get('format').trim();
    if (!format || format.length > 60) rowErrors.push('format is required (max 60 characters)');
    const views = optionalInt(get('views'), 'views', rowErrors);
    const reach = optionalInt(get('reach'), 'reach', rowErrors);
    const shares = optionalInt(get('shares'), 'shares', rowErrors);
    const saves = optionalInt(get('saves'), 'saves', rowErrors);
    const follows = optionalInt(get('follows'), 'follows', rowErrors);
    const watchText = get('watch_seconds').trim();
    let watchSeconds: number | null = null;
    if (watchText !== '') {
      const w = Number(watchText);
      if (!Number.isFinite(w) || w < 0 || w > 3600) rowErrors.push('watch_seconds must be between 0 and 3600');
      else watchSeconds = w;
    }
    if (reach !== null && views !== null && reach > views) rowErrors.push('reach cannot be larger than views');
    if (rowErrors.length) { errors.push({ line, message: rowErrors.join('; ') }); return; }
    if (permalink && seen.has(permalink)) { duplicates++; return; }
    if (permalink) seen.add(permalink);
    rows.push({ line, permalink: permalink!, publishedAt, format, views, reach, shares, saves, follows, watchSeconds });
  });
  return { rows, errors, duplicates, totalLines: body.length };
}

export const REEL_CSV_TEMPLATE = [
  REEL_CSV_COLUMNS.join(','),
  'https://www.instagram.com/reel/EXAMPLE01/,2026-05-01,failed attempts then the send,1200,900,14,22,6,11.5',
  '',
].join('\n');
