const DAY_MS = 86_400_000

/** How long until something stops working, in words a table cell can hold: "in 90 days", "today", "Expired". Part of a day counts as a day, so a new 90 day token reads 90. */
export function expiresIn(expiresAt: string, now: number): string {
  const left = new Date(expiresAt).getTime() - now
  if (left <= 0) return 'Expired'
  if (left < DAY_MS) return 'today'
  return `in ${Math.ceil(left / DAY_MS)} days`
}

/** A token as it can be shown after it was made: its fixed start, dots, and the last characters that were kept. */
export const maskedToken = (hint: string) => `astra_••••${hint}`
