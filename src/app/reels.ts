// Reel metrics: CSV import with preview (row errors) and explicit apply, manual Reel entry, safe export.
import type { Db } from '../db/database.ts';
import { randomUUID } from 'node:crypto';
import { validateReelCsv, type ImportPreview } from '../core/csv.ts';
import { insertReel, reelsFor } from './store.ts';

export function previewImport(db: Db, userId: string, text: string, now: number): { importId: string; preview: ImportPreview } {
  const preview = validateReelCsv(text, now);
  const importId = randomUUID();
  db.prepare(`INSERT INTO csv_imports (id, user_id, rows_json, errors_json, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)`)
    .run(importId, userId, JSON.stringify(preview.rows), JSON.stringify(preview.errors), now);
  return { importId, preview };
}

export function applyImport(db: Db, userId: string, importId: string, now: number): { inserted: number; updated: number } | null {
  const row = db.prepare(`SELECT rows_json FROM csv_imports WHERE id = ? AND user_id = ? AND status = 'pending'`).get(importId, userId) as { rows_json: string } | undefined;
  if (!row) return null;
  const rows = JSON.parse(row.rows_json) as Array<{ permalink: string; publishedAt: number; format: string; views: number | null; reach: number | null; shares: number | null; saves: number | null; follows: number | null; watchSeconds: number | null }>;
  let inserted = 0;
  let updated = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const r of rows) {
      const res = insertReel(db, userId, { ...r, source: 'csv', now });
      if (res === 'inserted') inserted++; else updated++;
    }
    db.prepare(`UPDATE csv_imports SET status = 'applied' WHERE id = ? AND user_id = ?`).run(importId, userId);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { inserted, updated };
}

export function addManualReel(db: Db, userId: string, input: { permalink: string; format: string; publishedAt: number; views: number | null; reach: number | null; follows: number | null; saves: number | null; shares: number | null; watchSeconds: number | null; now: number }): 'inserted' | 'updated' {
  return insertReel(db, userId, { ...input, source: 'manual' });
}

export function exportReelsCsv(db: Db, userId: string): string {
  const header = 'permalink,published_at,format,views,reach,shares,saves,follows,watch_seconds';
  const esc = (v: string | number | null) => {
    if (v === null) return '';
    const s = String(v);
    // Neutralise spreadsheet formula injection for text fields.
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = reelsFor(db, userId).map((r) => [r.permalink, new Date(r.published_at).toISOString().slice(0, 10), r.format, r.views, r.reach, r.shares, r.saves, r.follows, r.watch_seconds].map(esc).join(','));
  return [header, ...lines].join('\n') + '\n';
}
