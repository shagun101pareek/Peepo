import { normalizeJobTitle } from './normalize.ts';

/**
 * Combined token-set Jaccard and character-trigram Dice similarity.
 * Missing titles are not comparable and return null.
 */
export function titleSimilarity(
  left: string | null | undefined,
  right: string | null | undefined,
): number | null {
  const a = normalizeJobTitle(left);
  const b = normalizeJobTitle(right);
  if (a === null || b === null) return null;
  if (a === b) return 1;
  return (tokenSetSimilarity(a, b) + trigramSimilarity(a, b)) / 2;
}

function tokenSetSimilarity(left: string, right: string): number {
  const a = new Set(left.split(' '));
  const b = new Set(right.split(' '));
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function trigramSimilarity(left: string, right: string): number {
  const a = trigrams(left);
  const b = trigrams(right);
  if (a.length === 0 || b.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const gram of a) counts.set(gram, (counts.get(gram) ?? 0) + 1);
  let overlap = 0;
  for (const gram of b) {
    const available = counts.get(gram) ?? 0;
    if (available > 0) {
      overlap += 1;
      counts.set(gram, available - 1);
    }
  }
  return (2 * overlap) / (a.length + b.length);
}

function trigrams(value: string): string[] {
  const padded = `  ${value} `;
  const grams: string[] = [];
  for (let i = 0; i <= padded.length - 3; i += 1) {
    grams.push(padded.slice(i, i + 3));
  }
  return grams;
}
