/** Typed text for a number: "1,234.50" and "$12" are fine. NaN when it isn't one, null when empty. */
export function parseNumber(text: string): number | null {
  const cleaned = text.replace(/[,\s$€£]/g, "")
  return cleaned ? Number(cleaned) : null
}

export const validMonth = (month: string) => /^(19|20)\d\d-\d\d$/.test(month)
