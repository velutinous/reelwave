import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTrend, scoreOpportunity } from '../src/core/trends.ts';
import { HOUR } from '../src/core/time.ts';

const T = Date.UTC(2026, 4, 10, 12, 0);
const pts = (uses: number[], stepH = 2, start = T - (uses.length - 1) * stepH * HOUR) =>
  uses.map((u, i) => ({ at: start + i * stepH * HOUR, uses: u }));

test('acceptance fixture: 100, 120, 190 at 2h gives 10 then 35 uses/hour and a 3.5x rising pace', () => {
  const v = evaluateTrend(pts([100, 120, 190]), { now: T });
  assert.equal(v.status, 'measured');
  assert.equal(v.stage, 'rising');
  assert.equal(v.previous!.perHour, 10);
  assert.equal(v.latest!.perHour, 35);
  assert.equal(v.multiple, 3.5);
  assert.equal(v.latest!.gained, 70);
});

test('a single reading is unmeasured, never an alert', () => {
  const v = evaluateTrend(pts([500]), { now: T });
  assert.equal(v.status, 'unmeasured');
  assert.equal(v.stage, null);
});

test('stale latest reading suppresses any stage', () => {
  const v = evaluateTrend(pts([100, 120, 190]), { now: T + 30 * HOUR });
  assert.equal(v.status, 'stale');
  assert.equal(v.stage, null);
});

test('counter reset breaks the comparison instead of producing negative pace', () => {
  const v = evaluateTrend(pts([100, 120, 40, 90]), { now: T });
  assert.notEqual(v.stage, 'rising');
  assert.ok(v.reasons.some((r) => r.includes('counter reset')));
});

test('missing interval breaks the comparison', () => {
  const p = [{ at: T - 10 * HOUR, uses: 100 }, { at: T - 8 * HOUR, uses: 120 }, { at: T - 6 * HOUR, uses: 130 }, { at: T - 2 * HOUR, uses: 300 }];
  const v = evaluateTrend(p, { now: T });
  assert.ok(v.reasons.some((r) => r.includes('missing interval')));
  assert.equal(v.stage, null);
});

test('tiny baseline: no multiple is shown when the earlier pace is below 5 uses/hour', () => {
  const v = evaluateTrend(pts([50, 52, 55]), { now: T });
  assert.equal(v.multiple, null);
  assert.equal(v.stage, null);
  assert.equal(v.status, 'insufficient');
});

test('small sample: fewer than 20 new uses in the latest window is insufficient', () => {
  const v = evaluateTrend(pts([100, 105, 115]), { now: T });
  assert.equal(v.stage, null);
  assert.equal(v.status, 'insufficient');
});

test('cooling is shown when pace falls below half the earlier pace', () => {
  const v = evaluateTrend(pts([200, 280, 300]), { now: T });
  assert.equal(v.stage, 'cooling');
});

test('steady pace is measured with no stage', () => {
  const v = evaluateTrend(pts([100, 140, 180, 220]), { now: T });
  assert.equal(v.stage, null);
  assert.equal(v.status, 'measured');
});

test('duplicate timestamps keep the later reading and unsorted input is handled', () => {
  const p = [{ at: T, uses: 190 }, { at: T - 4 * HOUR, uses: 100 }, { at: T - 2 * HOUR, uses: 120 }, { at: T - 2 * HOUR, uses: 120 }];
  const v = evaluateTrend(p, { now: T });
  assert.equal(v.multiple, 3.5);
});

test('scoring explains factors and never invents saturation', () => {
  const s = scoreOpportunity({ nicheMatch: 1, multiple: 3.5, hoursSinceLatest: 0, historyFit: null });
  assert.ok(s.score > 50 && s.score <= 100);
  assert.ok(s.factors.some((f) => f.name === 'Saturation' && f.text.startsWith('Not measured')));
  assert.ok(s.factors.some((f) => f.name === 'Your history' && f.text.startsWith('Not measured')));
});
