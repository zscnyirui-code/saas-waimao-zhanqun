/** Inquiries per page view, as Analytics and Home both show it; an em dash when there is nothing to divide. */
export function inquiryRate(figures: { readonly visits: number; readonly inquiries: number | null }): string {
  return figures.visits > 0 && figures.inquiries !== null ? `${((figures.inquiries / figures.visits) * 100).toFixed(1)}%` : '—'
}
