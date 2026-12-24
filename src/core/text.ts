// Text normalisation for deduplicating related trend titles. Inputs are untrusted; output is plain tokens.

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'to', 'in', 'on', 'for', 'with', 'my', 'your', 'i', 'is', 'it', 'at', 'vs', 'how', 'this', 'that', 'be', 'from']);

export function normalizeTitle(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function tokens(input: string): string[] {
  return normalizeTitle(input)
    .split(' ')
    .filter((t) => t.length > 0 && !STOP.has(t));
}

/** Related when token sets overlap strongly (Jaccard >= 0.6) or one is a superset with >= 3 shared tokens. */
export function isRelatedTitle(a: string, b: string): boolean {
  const A = new Set(tokens(a));
  const B = new Set(tokens(b));
  if (A.size === 0 || B.size === 0) return false;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  const union = A.size + B.size - inter;
  if (union > 0 && inter / union >= 0.6) return true;
  const small = Math.min(A.size, B.size);
  return inter >= 3 && inter === small;
}

export function matchesTerm(text: string, term: string): boolean {
  const t = normalizeTitle(term);
  if (!t) return false;
  return ` ${normalizeTitle(text)} `.includes(` ${t} `);
}
