// Follower-conversion metrics. Denominators are always shown; missing values stay null, never zero.

export type ReelMetrics = {
  id: string;
  format: string;
  views: number | null;
  reach: number | null;
  shares: number | null;
  saves: number | null;
  follows: number | null;
};

export function per1k(numerator: number | null, denominator: number | null): number | null {
  if (numerator === null || denominator === null || denominator <= 0) return null;
  return Math.round((numerator / denominator) * 1000 * 10) / 10;
}

export type Follower = { at: number; followers: number };

const DAY = 86_400_000;

/** Change over the last `days` versus the preceding comparable period. Null when history is missing. */
export function followerGrowth(series: Follower[], now: number, days: number): { change: number | null; previous: number | null; from: number | null; to: number | null } {
  const at = (t: number): number | null => {
    let best: Follower | null = null;
    for (const f of series) if (f.at <= t && (!best || f.at > best.at)) best = f;
    if (!best || now - best.at > days * DAY * 2) return null;
    return best.followers;
  };
  const latest = at(now);
  const mid = at(now - days * DAY);
  const start = at(now - 2 * days * DAY);
  if (latest === null || mid === null) return { change: null, previous: null, from: null, to: null };
  return { change: latest - mid, previous: start === null ? null : mid - start, from: mid, to: latest };
}

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export type Insight =
  | { kind: 'breakout'; reelId: string; text: string }
  | { kind: 'weak_conversion'; reelId: string; text: string }
  | { kind: 'format_winner'; text: string }
  | { kind: 'small_sample'; text: string };

/** Compare each Reel with the median of same-format posts. Small accounts get a testing prompt instead. */
export function insights(reels: ReelMetrics[]): Insight[] {
  if (reels.length < 5) {
    return [{ kind: 'small_sample', text: `You have ${reels.length} measured Reels. Comparisons start at 5; until then, test one format at a time and log each result.` }];
  }
  const out: Insight[] = [];
  const medViews = median(reels.flatMap((r) => (r.views === null ? [] : [r.views]))) ?? 0;
  const byFormat = new Map<string, number[]>();
  for (const r of reels) {
    const c = per1k(r.follows, r.reach);
    if (c !== null) byFormat.set(r.format, [...(byFormat.get(r.format) ?? []), c]);
  }
  for (const r of reels) {
    const conv = per1k(r.follows, r.reach);
    if (r.views !== null && medViews > 0 && r.views >= 2 * medViews) {
      if (conv !== null && conv < (median(reels.flatMap((x) => { const c = per1k(x.follows, x.reach); return c === null ? [] : [c]; })) ?? 0)) {
        out.push({ kind: 'weak_conversion', reelId: r.id, text: `High views (${r.views}, about ${Math.round(r.views / medViews)}× the median) but ${conv} follows per 1,000 reached, below your median.` });
      } else {
        out.push({ kind: 'breakout', reelId: r.id, text: `Breakout: ${r.views} views, twice your median of ${Math.round(medViews)}.` });
      }
    }
  }
  let best: { f: string; m: number } | null = null;
  for (const [f, xs] of byFormat) {
    if (xs.length < 2) continue;
    const m = median(xs)!;
    if (!best || m > best.m) best = { f, m };
  }
  if (best) out.push({ kind: 'format_winner', text: `"${best.f}" converts best: a median of ${best.m} follows per 1,000 reached.` });
  return out;
}

export function nextExperiment(reels: ReelMetrics[]): string {
  const formats = new Map<string, number>();
  for (const r of reels) formats.set(r.format, (formats.get(r.format) ?? 0) + 1);
  if (reels.length < 5) return 'Post the same format twice this week and log the follows per 1,000 reached for each.';
  const top = insights(reels).find((i) => i.kind === 'format_winner');
  if (top) return `Test: make one more "${top.text.split('"')[1]}" Reel this week, and change only the hook. Compare follows per 1,000 reached after 72 hours.`;
  return 'Test one hook change on your most-viewed format and compare follows per 1,000 reached.';
}
