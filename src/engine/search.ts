import type { FoodItem } from '../db/schema';

/** Lightweight offline fuzzy search across name, pinyin, aliases, and barcode */
export function matchesFoodQuery(
  target: { name: string; pinyin?: string; aliases?: string[]; barcode?: string },
  query: string
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;

  const haystack = [
    target.name,
    target.pinyin || '',
    ...(target.aliases || []),
    target.barcode || '',
  ]
    .join(' ')
    .toLowerCase();

  if (haystack.includes(q)) return true;

  // Subsequence match for fast abbreviation typing (e.g. "sycn" -> "sanyuan chunniunai")
  let qi = 0;
  for (let i = 0; i < haystack.length && qi < q.length; i++) {
    if (haystack[i] === q[qi]) qi++;
  }
  return qi === q.length;
}

/** Warn user offline when creating a food item whose name closely resembles an existing pantry item */
export function findSimilarExistingItems(existing: FoodItem[], candidateName: string): FoodItem[] {
  const clean = candidateName.trim().toLowerCase();
  if (clean.length < 2) return [];

  return existing.filter((item) => {
    const name = item.name.toLowerCase();
    if (name === clean) return true;
    if (name.includes(clean) || clean.includes(name)) return true;
    // Check character overlap ratio for Chinese food names
    const chars = Array.from(clean);
    const hits = chars.filter((ch) => name.includes(ch)).length;
    return hits / Math.max(chars.length, 1) >= 0.7;
  });
}
