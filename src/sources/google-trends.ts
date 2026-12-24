// Google Trends "Trending Now" RSS adapter. Public, attributed, cached by the worker; approx_traffic is a bucket
// (for example "200+"), so it is stored as a lower bound and never used as an Instagram trend or a growth rate.
// Reference: https://support.google.com/trends/answer/3076011 (Trending Now RSS feed).

export const TRENDS_FEED_MIN_INTERVAL_MS = 15 * 60_000;
const MAX_BYTES = 1_000_000;
const MAX_ITEMS = 50;

export type FeedItem = { title: string; approxTrafficLowerBound: number | null; url: string | null; publishedAt: number | null; source: string | null };

export function feedUrl(geo: string): string {
  if (!/^[A-Z]{2}$/.test(geo)) throw new Error('geo must be a two-letter country code');
  return `https://trends.google.com/trending/rss?geo=${geo}`;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&')
    .trim();
}

function tag(block: string, name: string): string | null {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(block);
  return m ? decodeEntities(m[1]!) : null;
}

export function parseTrendsRss(xml: string): FeedItem[] {
  if (xml.length > MAX_BYTES) throw new Error('feed too large');
  if (!/<rss[\s>]/.test(xml)) throw new Error('not an RSS document');
  const items: FeedItem[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    if (items.length >= MAX_ITEMS) break;
    const block = m[1]!;
    const title = tag(block, 'title');
    if (!title || title.length > 200) continue;
    const traffic = tag(block, 'ht:approx_traffic');
    const bucket = traffic ? /^(\d[\d,]*)\+?/.exec(traffic) : null;
    const pub = tag(block, 'pubDate');
    const newsUrl = tag(block, 'ht:news_item_url');
    const newsSource = tag(block, 'ht:news_item_source');
    items.push({
      title,
      approxTrafficLowerBound: bucket ? Number(bucket[1]!.replace(/,/g, '')) : null,
      url: newsUrl && /^https:\/\//.test(newsUrl) ? newsUrl : null,
      publishedAt: pub && !Number.isNaN(Date.parse(pub)) ? Date.parse(pub) : null,
      source: newsSource,
    });
  }
  return items;
}

export type FetchResult =
  | { status: 'ok'; items: FeedItem[]; etag: string | null }
  | { status: 'not_modified' }
  | { status: 'error'; error: string };

export async function fetchTrendsFeed(
  geo: string,
  opts: { fetch?: typeof fetch; etag?: string | null; timeoutMs?: number } = {},
): Promise<FetchResult> {
  const f = opts.fetch ?? fetch;
  const headers: Record<string, string> = { accept: 'application/rss+xml, application/xml;q=0.9', 'user-agent': 'Reelwave/0.1 (feed reader)' };
  if (opts.etag) headers['if-none-match'] = opts.etag;
  try {
    const res = await f(feedUrl(geo), { headers, signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000), redirect: 'error' });
    if (res.status === 304) return { status: 'not_modified' };
    if (!res.ok) return { status: 'error', error: `HTTP ${res.status}` };
    const text = await res.text();
    return { status: 'ok', items: parseTrendsRss(text), etag: res.headers.get('etag') };
  } catch (e) {
    return { status: 'error', error: e instanceof Error ? e.name : 'fetch failed' };
  }
}
