// Shared by the server loader and the client view. No imports: client components must not reach @/server.
export interface MobileAnalyticsWindow {
  readonly inquiries: number
  readonly firstReplyMinutes: number | null
  readonly quotesSent: number
  readonly quotesWon: number
  readonly pageviews: number
}

export type MobileAnalyticsMetrics = Readonly<Record<'day' | 'week' | 'month', MobileAnalyticsWindow>>
