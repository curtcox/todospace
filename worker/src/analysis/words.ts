// The words of a text, for finding tasks (worker/src/org/search.ts) and noticing repeated ones.

/** Text in one form, whichever way its characters were written: ² as 2, full-width letters as plain ones, accents joined on. */
export const oneForm = (text: string): string => text.normalize("NFKC");

/** Runs of letters, their marks, and digits, in lower case: what SQLite's unicode61 tokenizer indexes. */
const wordsOf = (text: string): string[] => oneForm(text).toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/**
 * The FTS5 query for text a person typed: every word, or the start of one, in any order. Quoted,
 * so none of it is read as FTS5's own syntax. Null for text without a word.
 */
export function searchQuery(text: string): string | null {
  const words = wordsOf(text);
  return words.length ? words.map((w) => `"${w}"*`).join(" ") : null;
}

/** What two titles share when they have the same words, whatever their order, case and punctuation. */
export const titleKey = (title: string): string => [...new Set(wordsOf(title))].sort().join(" ") || title.trim();
