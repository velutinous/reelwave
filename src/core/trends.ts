// Acceleration engine for creator-confirmed Reel-trend observations.
// Input: cumulative use counts at timestamps. Output: pace per window, stage, confidence, and plain-language factors.
// Rules: no pace from missing intervals, counter resets or tiny baselines; stale or thin evidence never alerts.

import { HOUR } from './time.ts';

export type Point = { at: number; uses: number };

export type EngineParams = {
  now: number;
  staleAfterMs?: number; // default 12h
  minLatestUses?: number; // default 20 new uses in the latest window
  minBaselinePerHour?: number; // default 5 uses/hour before a multiple is shown
  gapFactor?: number; // a gap longer than gapFactor * median interval breaks the chain (default 1.5)
};

export type Window = { startAt: number; endAt: number; hours: number; gained: number; perHour: number };

export type Stage = 'emerging' | 'rising' | 'peaking' | 'cooling';

export type Verdict = {
  status: 'unmeasured' | 'insufficient' | 'stale' | 'measured';
  stage: Stage | null;
  reasons: string[];
  latest: Window | null;
  previous: Window | null;
  multiple: number | null; // only when the baseline is large enough to compare
  windowCount: number;
  latestObservedAt: number | null;
  confidence: 'low' | 'medium' | 'high' | 'none';
  recheckAt: number | null;
};

const MIN_TIMED_POINTS = 3;

export function evaluateTrend(input: Point[], p: EngineParams): Verdict {
  const staleAfter = p.staleAfterMs ?? 12 * HOUR;
  const minLatest = p.minLatestUses ?? 20;
  const minBaseline = p.minBaselinePerHour ?? 5;
  const gapFactor = p.gapFactor ?? 1.5;

  const base: Omit<Verdict, 'status' | 'stage' | 'reasons' | 'confidence' | 'recheckAt'> = {
    latest: null, previous: null, multiple: null, windowCount: 0, latestObservedAt: null,
  };
  const pts = dedupePoints(input);
  if (pts.length === 0) {
    return { ...base, status: 'unmeasured', stage: null, confidence: 'none', recheckAt: null, reasons: ['No numeric history yet: a new feed entry is listed, not measured.'] };
  }
  const last = pts[pts.length - 1]!;
  base.latestObservedAt = last.at;
  if (pts.length === 1) {
    return { ...base, status: 'unmeasured', stage: null, confidence: 'none', recheckAt: null, reasons: ['Only one observation: pace needs at least two readings.'] };
  }
  if (p.now - last.at > staleAfter) {
    return { ...base, status: 'stale', stage: null, confidence: 'none', recheckAt: null, reasons: [`Latest observation is older than ${Math.round(staleAfter / HOUR)}h, so no alert is made.`] };
  }

  // Build windows between consecutive readings, marking resets.
  const dts = [];
  for (let i = 1; i < pts.length; i++) dts.push(pts[i]!.at - pts[i - 1]!.at);
  const median = medianOf(dts);
  const chain: Window[] = [];
  const reasons: string[] = [];
  let broken = false;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const dt = b.at - a.at;
    if (dt > gapFactor * median) {
      chain.length = 0; // missing interval: do not compare across it
      reasons.push('A missing interval in the readings broke the comparison.');
      broken = true;
      continue;
    }
    if (b.uses < a.uses) {
      chain.length = 0; // counter reset
      reasons.push('A counter reset was detected; the readings before it are not compared.');
      broken = true;
      continue;
    }
    const hours = dt / HOUR;
    chain.push({ startAt: a.at, endAt: b.at, hours, gained: b.uses - a.uses, perHour: (b.uses - a.uses) / hours });
  }

  if (pts.length < MIN_TIMED_POINTS || chain.length < 2) {
    return { ...base, status: 'insufficient', stage: null, confidence: 'low', recheckAt: null, windowCount: chain.length,
      reasons: [...reasons, 'Need three readings at comparable intervals before acceleration is shown.'] };
  }

  const latest = chain[chain.length - 1]!;
  const previous = chain[chain.length - 2]!;
  const comparable = Math.abs(latest.hours - previous.hours) / Math.max(latest.hours, previous.hours) <= 0.25;
  if (!comparable) {
    return { ...base, status: 'insufficient', stage: null, confidence: 'low', recheckAt: null, windowCount: chain.length, latest, previous,
      reasons: [...reasons, 'The last two intervals differ too much to compare.'] };
  }

  const out = { ...base, latest, previous, windowCount: chain.length, latestObservedAt: last.at };
  const enoughNew = latest.gained >= minLatest;
  const baselineOk = previous.perHour >= minBaseline;
  if (!enoughNew) {
    return { ...out, status: 'insufficient', stage: null, confidence: 'low', recheckAt: null,
      reasons: [...reasons, `Only ${latest.gained} new uses in the latest window; ${minLatest} are needed.`] };
  }
  if (!baselineOk) {
    return { ...out, status: 'insufficient', stage: null, confidence: 'low', recheckAt: null,
      reasons: [...reasons, `The earlier pace (${round1(previous.perHour)}/h) is too small to compare as a multiple.`] };
  }

  const multiple = latest.perHour / previous.perHour;
  out.multiple = round2(multiple);
  let stage: Stage | null = null;
  if (multiple >= 2) stage = 'rising';
  else if (multiple >= 1.25) stage = 'emerging';
  else if (multiple < 0.5) stage = 'cooling';
  else if (chain.length >= 3) {
    const first = chain[0]!;
    const peak = Math.max(...chain.map((w) => w.perHour));
    const flat = Math.abs(multiple - 1) <= 0.1;
    if (flat && peak >= 2 * first.perHour && peak > 0) stage = 'peaking';
  }

  const confidence: Verdict['confidence'] =
    chain.length >= 3 && latest.gained >= 50 && p.now - last.at <= 6 * HOUR ? 'high'
      : p.now - last.at <= staleAfter ? 'medium' : 'low';

  const recheckAt = last.at + 2 * HOUR;
  if (!stage) {
    return { ...out, status: 'measured', stage: null, confidence, recheckAt,
      reasons: [...reasons, `Pace is steady at about ${round1(latest.perHour)} uses/hour; no acceleration.`] };
  }
  return { ...out, status: 'measured', stage, confidence, recheckAt, reasons };
}

function dedupePoints(input: Point[]): Point[] {
  const sorted = [...input].filter((p) => Number.isFinite(p.at) && Number.isFinite(p.uses) && p.uses >= 0)
    .sort((a, b) => a.at - b.at);
  const out: Point[] = [];
  for (const p of sorted) {
    const prev = out[out.length - 1];
    if (prev && prev.at === p.at) out[out.length - 1] = p; // same timestamp: keep the later reading
    else out.push(p);
  }
  return out;
}

function medianOf(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export const round1 = (n: number) => Math.round(n * 10) / 10;
export const round2 = (n: number) => Math.round(n * 100) / 100;

export type ScoreInput = {
  nicheMatch: 0 | 0.4 | 1;
  multiple: number;
  hoursSinceLatest: number;
  historyFit: number | null; // 0..1 from the creator's own posts, null when unmeasured
};

export type ScoreFactor = { name: string; text: string };

/** Ranking score 0-100 with factors explained in plain language. Saturation is not measured yet and is said so. */
export function scoreOpportunity(s: ScoreInput): { score: number; factors: ScoreFactor[] } {
  const momentum = Math.max(0, Math.min(1, Math.log2(Math.max(s.multiple, 1)) / 2)); // 4x maps to 1
  const recency = Math.exp(-s.hoursSinceLatest / 12);
  const history = s.historyFit ?? 0.5;
  const weights = s.historyFit === null ? { n: 0.4, m: 0.35, r: 0.25, h: 0 } : { n: 0.35, m: 0.3, r: 0.2, h: 0.15 };
  const raw = weights.n * s.nicheMatch + weights.m * momentum + weights.r * recency + weights.h * history;
  const score = Math.round(Math.max(0, Math.min(1, raw)) * 100);
  const factors: ScoreFactor[] = [
    { name: 'Niche match', text: s.nicheMatch === 1 ? 'Matches your niche directly.' : s.nicheMatch === 0.4 ? 'Matches one of your watch terms.' : 'Weak niche match.' },
    { name: 'Momentum', text: `Pace is ${round1(s.multiple)}× the earlier comparable window.` },
    { name: 'Recency', text: `Latest reading is ${round1(s.hoursSinceLatest)}h old.` },
    { name: 'Your history', text: s.historyFit === null ? 'Not measured yet: tag a few of your Reels to compare formats.' : `Your posts in this format perform ${s.historyFit >= 0.5 ? 'above' : 'below'} your average.` },
    { name: 'Saturation', text: 'Not measured yet: no creator-count data for this format.' },
  ];
  return { score, factors };
}
