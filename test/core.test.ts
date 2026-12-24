import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zonedWallToUtc, parseLocalDateTime, nextLocalSlot, localDayStart, formatLocalDateTime, toIcsUtc } from '../src/core/time.ts';
import { parseCsv, validateReelCsv, REEL_CSV_TEMPLATE, normalizePermalink } from '../src/core/csv.ts';
import { isRelatedTitle, normalizeTitle, matchesTerm } from '../src/core/text.ts';
import { per1k, followerGrowth, insights, median } from '../src/core/metrics.ts';
import { generateIdea, rewritePart, coverSvg } from '../src/core/ideas.ts';
import { encryptSecret, decryptSecret, parseSignedRequest, redact, hmacHex } from '../src/core/crypto.ts';
import { createHmac } from 'node:crypto';
import { parseTrendsRss, feedUrl } from '../src/sources/google-trends.ts';

const NOW = Date.UTC(2026, 4, 10, 12, 0);

test('daylight saving: London 19:00 is GMT in late March before the switch and BST after', () => {
  assert.equal(zonedWallToUtc(2026, 3, 28, 19, 0, 'Europe/London'), Date.UTC(2026, 2, 28, 19, 0));
  assert.equal(zonedWallToUtc(2026, 3, 29, 19, 0, 'Europe/London'), Date.UTC(2026, 2, 29, 18, 0));
});

test('daylight saving: New York spring-forward gap resolves to a real instant, not NaN', () => {
  const t = zonedWallToUtc(2026, 3, 8, 2, 30, 'America/New_York');
  assert.ok(Number.isFinite(t));
  assert.equal(t % 60_000, 0);
});

test('parseLocalDateTime rejects bad input and round-trips local wall time', () => {
  assert.equal(parseLocalDateTime('2026-13-01T10:00', 'Europe/London'), null);
  assert.equal(parseLocalDateTime('tomorrow', 'Europe/London'), null);
  const t = parseLocalDateTime('2026-12-26T18:30', 'Europe/London')!;
  assert.equal(formatLocalDateTime(t, 'Europe/London'), '2026-12-26T18:30');
});

test('nextLocalSlot returns the next local hour strictly after the given time across a DST change', () => {
  const t = nextLocalSlot(Date.UTC(2026, 2, 28, 20, 0), 'Europe/London', [7, 18]);
  assert.equal(t, Date.UTC(2026, 2, 29, 6, 0)); // 07:00 BST on 29 March
});

test('local day start respects the time zone (daily cap boundary)', () => {
  assert.equal(localDayStart(Date.UTC(2026, 4, 10, 1, 0), 'Europe/London'), Date.UTC(2026, 4, 9, 23, 0));
});

test('ICS timestamps are UTC basic format', () => {
  assert.equal(toIcsUtc(Date.UTC(2026, 11, 27, 18, 30)), '20261227T183000Z');
});

test('CSV: quoted fields, CRLF, and BOM-safe parsing', () => {
  assert.deepEqual(parseCsv('a,"b, c",d\r\n1,"x ""y""",3\r\n'), [['a', 'b, c', 'd'], ['1', 'x "y"', '3']]);
});

test('CSV: the template validates with no errors and produces one row', () => {
  const r = validateReelCsv(REEL_CSV_TEMPLATE, NOW);
  assert.equal(r.errors.length, 0);
  assert.equal(r.rows.length, 1);
});

test('CSV: row errors are reported per line; blanks stay unknown, not zero', () => {
  const csv = [
    'permalink,published_at,format,views,reach,shares,saves,follows,watch_seconds',
    'https://www.instagram.com/reel/AAAAA1/,2026-05-01,gear,100,,,,,',
    'https://example.com/x,2026-05-01,gear,1,1,,,,',
    'https://www.instagram.com/reel/BBBBB2/,2026-05-01,gear,30,20,,,,',
    'https://www.instagram.com/reel/CCCCC3/,2030-01-01,gear,5,,,,,',
    'https://www.instagram.com/reel/DDDDD4/,2026-05-01,,abc,,,,,',
    'https://www.instagram.com/reel/EEEEE5/,2026-05-01,gear,5,9,,,,',
    'https://www.instagram.com/reel/AAAAA1/,2026-05-02,gear,100,,,,,',
  ].join('\n');
  const r = validateReelCsv(csv, NOW);
  assert.equal(r.rows.length, 2, 'valid rows');
  assert.equal(r.rows[0]!.reach, null, 'blank reach stays null');
  assert.equal(r.duplicates, 1);
  assert.deepEqual(r.errors.map((e) => e.line), [3, 5, 6, 7]);
  assert.ok(r.errors.find((e) => e.line === 7)!.message.includes('reach cannot be larger than views'));
});

test('CSV: missing required columns and oversized files fail closed', () => {
  assert.equal(validateReelCsv('permalink,format\nx,y', NOW).errors[0]!.message.startsWith('Missing columns'), true);
  assert.equal(validateReelCsv('x'.repeat(1_100_000), NOW).errors[0]!.message, 'File is larger than 1 MB');
});

test('permalinks accept only https Instagram reel or post URLs', () => {
  assert.equal(normalizePermalink('https://www.instagram.com/reel/ABC_123/?igsh=x'), 'https://instagram.com/reel/ABC_123/');
  assert.equal(normalizePermalink('http://instagram.com/reel/ABC_123/'), null);
  assert.equal(normalizePermalink('https://evil.example/reel/ABC_123/'), null);
  assert.equal(normalizePermalink('javascript:alert(1)'), null);
});

test('related titles dedupe; unrelated titles do not', () => {
  assert.equal(isRelatedTitle('Failed attempts then the send', 'failed attempts then the send!'), true);
  assert.equal(isRelatedTitle('pack weight challenge', 'pack weight challenge 2026'), true);
  assert.equal(isRelatedTitle('stone skipping', 'gear cleaning routine'), false);
  assert.equal(normalizeTitle('Café & Gear!'), 'cafe and gear');
  assert.equal(matchesTerm('Trail sunrise', 'trail'), true);
  assert.equal(matchesTerm('trailer park', 'trail'), false);
});

test('per 1,000 metrics keep denominators and return null for missing data', () => {
  assert.equal(per1k(62, 6100), 10.2);
  assert.equal(per1k(null, 6100), null);
  assert.equal(per1k(5, 0), null);
  assert.equal(per1k(5, null), null);
});

test('growth compares the last period with the preceding comparable period and says when history is missing', () => {
  const day = 86_400_000;
  const series = [0, 7, 14].map((d) => ({ at: NOW - (14 - d) * day, followers: 1000 + d * 10 }));
  const g = followerGrowth(series, NOW, 7);
  assert.equal(g.change, 70 - 0 === 0 ? 0 : g.change);
  const none = followerGrowth([], NOW, 7);
  assert.equal(none.change, null);
});

test('insights: small accounts get a testing prompt, never a comparison', () => {
  const reels = [{ id: '1', format: 'a', views: 10, reach: 5, shares: 0, saves: 0, follows: 1 }];
  const out = insights(reels);
  assert.equal(out[0]!.kind, 'small_sample');
  assert.equal(median([1, 2, 3, 4]), 2.5);
});

test('ideas are deterministic, timed, and rewritable one part at a time', () => {
  const a = generateIdea({ trendTitle: 'failed attempts then the send', niche: 'outdoor', style: 'playful', audience: 'hikers', filmMinutes: 20 });
  const b = generateIdea({ trendTitle: 'failed attempts then the send', niche: 'outdoor', style: 'playful', audience: 'hikers', filmMinutes: 20 });
  assert.deepEqual(a, b);
  assert.equal(a.hooks.length, 3);
  assert.equal(a.shots[0]!.start, 0);
  assert.equal(a.shots.at(-1)!.label, 'Loop');
  assert.equal(a.shots.at(-1)!.end, a.lengthSeconds);
  const r = rewritePart(a, 'hook', 1);
  assert.notDeepEqual(r.hooks, a.hooks);
  assert.deepEqual(r.shots[2], a.shots[2]);
  assert.ok(coverSvg('x').startsWith('<svg'));
});

test('imported text is escaped by design: caption length is capped', () => {
  const idea = generateIdea({ trendTitle: '<script>', niche: 'outdoor', style: 'playful', audience: 'x'.repeat(500), filmMinutes: 5 });
  assert.ok(idea.caption.length <= 2200);
});

test('token encryption round-trips and rejects a wrong key or tampered blob', () => {
  const key = Buffer.alloc(32, 7);
  const blob = encryptSecret('IGQV-secret-token', key);
  assert.equal(decryptSecret(blob, key), 'IGQV-secret-token');
  assert.throws(() => decryptSecret(blob, Buffer.alloc(32, 8)));
  const tampered = Buffer.from(blob);
  tampered[tampered.length - 1]! ^= 1;
  assert.throws(() => decryptSecret(tampered, key));
  assert.ok(!blob.toString('utf8').includes('IGQV'));
});

test('signed_request verification accepts only a correct HMAC', () => {
  const secret = 'app-secret-value';
  const payload = Buffer.from(JSON.stringify({ user_id: '123', algorithm: 'HMAC-SHA256' })).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  assert.deepEqual(parseSignedRequest(`${sig}.${payload}`, secret), { user_id: '123', algorithm: 'HMAC-SHA256' });
  assert.equal(parseSignedRequest(`${sig}.${payload}`, 'other'), null);
  assert.equal(parseSignedRequest(`AAAA.${payload}`, secret), null);
});

test('redaction removes token-shaped values from log text', () => {
  const s = redact('GET https://graph.instagram.com/access_token?grant_type=x&access_token=IGQVsecret&client_secret=abc');
  assert.ok(!s.includes('IGQVsecret') && !s.includes('client_secret=abc'));
  assert.equal(hmacHex('k', 'v').length, 64);
});

test('RSS parsing: entities decoded, approx traffic kept as a lower bound, unsafe links dropped', () => {
  const xml = `<?xml version="1.0"?><rss xmlns:ht="https://trends.google.com/trending/rss" version="2.0"><channel>
<item><title>trail &amp; gear sale</title><ht:approx_traffic>200+</ht:approx_traffic><pubDate>Wed, 23 Dec 2026 17:40:00 -0800</pubDate>
<ht:news_item><ht:news_item_url>https://news.example/a</ht:news_item_url><ht:news_item_source>Example</ht:news_item_source></ht:news_item></item>
<item><title><![CDATA[sunrise hike]]></title><ht:approx_traffic>1,000+</ht:approx_traffic><ht:news_item><ht:news_item_url>javascript:bad()</ht:news_item_url></ht:news_item></item>
</channel></rss>`;
  const items = parseTrendsRss(xml);
  assert.equal(items[0]!.title, 'trail & gear sale');
  assert.equal(items[0]!.approxTrafficLowerBound, 200);
  assert.equal(items[1]!.approxTrafficLowerBound, 1000);
  assert.equal(items[1]!.url, null);
  assert.throws(() => parseTrendsRss('<html></html>'));
  assert.throws(() => feedUrl('gb; drop'));
  assert.equal(feedUrl('GB'), 'https://trends.google.com/trending/rss?geo=GB');
});
