// Accept Spanish and Portuguese without accents and Russian ё as е. Dropping
// every combining mark also turns the distinct Cyrillic letter й into и.
export function searchTerm(term: string) {
  const lower = term.toLowerCase()
  if (!/[^\p{ASCII}]/u.test(lower)) return lower
  return lower.normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC').replace(/ё/g, 'е')
}
