/**
 * Fold a string for comparison: strip accents and case so a reader typing
 * "periodo" finds "período" and "grosse" finds "Größe" (HL12). One helper, used
 * on both sides of every comparison — normalizing at call sites is how half of a
 * search ends up accent-sensitive.
 */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    // ß has no combining mark to strip and doesn't lowercase to "ss", so a German
    // reader typing "grosse" would never find "Größe" without this.
    .replace(/ß/g, "ss")
    .toLocaleLowerCase();
}
