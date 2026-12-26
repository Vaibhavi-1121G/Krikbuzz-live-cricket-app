// Rejects LLM text that states anything not present in the facts it was given.
import { TEAMS } from './cricket.js';

const WORDS = { zero:0, one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, eleven:11,
  twelve:12, thirteen:13, fourteen:14, fifteen:15, sixteen:16, seventeen:17, eighteen:18, nineteen:19,
  twenty:20, thirty:30, forty:40, sixty:60, seventy:70, eighty:80, ninety:90, single:1, couple:2, brace:2,
  double:2, triple:3, boundary:4, maximum:6 };
const BANNED = /\b(half[- ]?century|century|fifty|hundred|hat[- ]?trick|record|career|first[- ]ever|consecutive|again|another|back[- ]to[- ]back|dozen|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b/i;
const ALL_NAMES = TEAMS.flatMap((t) => t.players);

export function numbersIn(text) {
  const out = [...text.matchAll(/\d+(\.\d+)?/g)].map((m) => Number(m[0]));
  for (const w of text.toLowerCase().match(/[a-z]+/g) || []) if (w in WORDS) out.push(WORDS[w]);
  return out;
}

export function grounded(text, { numbers, names }) {
  if (!text || text.length > 600 || BANNED.test(text)) return false;
  const allowed = new Set(numbers);
  if (!numbersIn(text).every((n) => allowed.has(n))) return false;
  const lower = text.toLowerCase();
  const ok = new Set(names);
  return ALL_NAMES.every((full) => ok.has(full) ||
    !full.toLowerCase().split(' ').some((part) => new RegExp(`\\b${part}\\b`).test(lower)));
}
