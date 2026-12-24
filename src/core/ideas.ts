// Deterministic Reel plan generator. Works with no keys. Inputs are user-controlled and treated as plain text.

import { round1 } from './trends.ts';

export type IdeaInput = {
  trendTitle: string;
  niche: string;
  style: string;
  audience: string;
  filmMinutes: number;
  variant?: number; // rotates template choices when the user asks for a rewrite
  seedText?: string; // stable seed for covers
};

export type ShotItem = { start: number; end: number; label: 'Hook' | 'Setup' | 'Attempts' | 'Payoff' | 'Loop'; visual: string; voice: string };

export type Idea = {
  hooks: string[];
  shots: ShotItem[];
  overlay: string[];
  caption: string;
  cta: string;
  lengthSeconds: number;
  slot: { hours: number[]; reasoning: string };
};

const FORMAT_HOOKS: Array<(n: NicheWords) => string> = [
  (n) => `Attempt ${n.tries} of ${n.tries}: this is the one ${n.thing} that changed it`,
  (n) => `I was stuck on ${n.thing} for weeks. Here is what I changed`,
  (n) => `Watch me fail ${n.tries} times before the ${n.payoff}`,
];

const CTA_BY_NICHE: Record<string, string> = {
  outdoor: 'Save this for your next trip out.',
  stationery: 'Save this for your next restock.',
  fitness: 'Save this for your next session.',
};

const SLOT_BY_NICHE: Record<string, number[]> = {
  outdoor: [7, 18],
  stationery: [12, 20],
  fitness: [6, 19],
};

type NicheWords = { thing: string; tries: number; payoff: string };

const NICHE_WORDS: Record<string, NicheWords> = {
  outdoor: { thing: 'foot placement on the slope', tries: 12, payoff: 'send' },
  stationery: { thing: 'pen stroke', tries: 5, payoff: 'reveal' },
  fitness: { thing: 'rep form', tries: 8, payoff: 'PR' },
};

export function generateIdea(input: IdeaInput): Idea {
  const niche = NICHE_WORDS[input.niche] ? input.niche : 'outdoor';
  const words = NICHE_WORDS[niche]!;
  const v = Math.abs(input.variant ?? 0);
  const total = input.filmMinutes < 10 ? 12 : input.filmMinutes < 30 ? 20 : 30;
  const hooks = [0, 1, 2].map((i) => FORMAT_HOOKS[(i + v) % FORMAT_HOOKS.length]!(words));
  const payoffAt = total - 6;
  const shots: ShotItem[] = [
    { start: 0, end: 2, label: 'Hook', visual: 'Tight frame on the moment before the attempt. Same frame is the loop start.', voice: hooks[0]! },
    { start: 2, end: 6, label: 'Setup', visual: `Wide shot showing ${words.thing} and the tricky part.`, voice: `${input.style === 'deadpan' ? 'Here we go.' : 'Okay, here is the problem.'}` },
    { start: 6, end: payoffAt, label: 'Attempts', visual: 'Two quick cuts of the failed attempts, each one second.', voice: 'No sound on the misses, just the sound of the effort.' },
    { start: payoffAt, end: total - 2, label: 'Payoff', visual: `The ${words.payoff} lands, filmed from the same angle as the hook.`, voice: 'That is the change.' },
    { start: total - 2, end: total, label: 'Loop', visual: 'Cut back to the hook frame so the video restarts cleanly.', voice: '(no voice)' },
  ];
  const caption = `${hooks[0]}. ${input.audience.trim() ? `Made for ${input.audience.trim()}.` : ''} ${CTA_BY_NICHE[niche]}`.replace(/\s+/g, ' ').trim();
  return {
    hooks,
    shots,
    overlay: [hooks[0]!.slice(0, 40), `${words.tries} tries`, words.payoff.toUpperCase()],
    caption: caption.slice(0, 2200),
    cta: CTA_BY_NICHE[niche]!,
    lengthSeconds: total,
    slot: {
      hours: SLOT_BY_NICHE[niche]!,
      reasoning: `Default window for ${niche} creators (a heuristic, not measured on your account). It is replaced by your own posting history after about 10 posts.`,
    },
  };
}

export type RewritablePart = 'hook' | 'caption' | 'cta';
export function rewritePart(idea: Idea, part: RewritablePart, variant: number): Idea {
  const next = { ...idea, shots: idea.shots.map((s) => ({ ...s })) };
  if (part === 'hook') {
    const words = NICHE_WORDS.outdoor!;
    const h = FORMAT_HOOKS[variant % FORMAT_HOOKS.length]!(words);
    next.hooks = [h, ...idea.hooks.filter((x) => x !== h)].slice(0, 3);
    next.shots[0] = { ...next.shots[0]!, voice: h };
  } else if (part === 'caption') {
    next.caption = `${idea.hooks[variant % idea.hooks.length]}. ${idea.cta}`;
  } else {
    const alt = ['Save this for your next trip out.', 'Send this to the friend who keeps trying it.', 'Try it on your next outing and tell me what changed.'];
    next.cta = alt[variant % alt.length]!;
    next.caption = `${idea.caption.replace(idea.cta, '').trim()} ${next.cta}`.trim();
  }
  return next;
}

export function coverSvg(seed: string): string {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const rnd = () => { h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0; return h / 4294967296; };
  const bars = Array.from({ length: 6 }, (_, i) => {
    const x = 20 + i * 30;
    const height = 40 + Math.floor(rnd() * 120);
    return `<rect x="${x}" y="${260 - height}" width="18" height="${height}" rx="4" fill="${i === 4 ? '#c6f135' : '#3a3f45'}"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 280" role="img" aria-label="Original cover"><rect width="200" height="280" rx="16" fill="#1d2024"/><circle cx="${100 + Math.floor(rnd() * 30 - 15)}" cy="110" r="48" fill="none" stroke="#2b3036" stroke-width="10"/>${bars}</svg>`;
}

export const roundOne = round1;
