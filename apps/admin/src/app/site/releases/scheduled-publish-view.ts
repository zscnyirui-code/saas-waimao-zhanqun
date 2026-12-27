// What the releases page shows about scheduled publishes. Types only, so client components may import them.
export interface ScheduledPublishItem {
  readonly id: string
  readonly scheduledAt: string
  readonly status: 'PENDING' | 'RUNNING' | 'PUBLISHED' | 'CANCELLED' | 'BLOCKED' | 'FAILED' | 'MISSED'
  readonly reasonCode: string | null
  readonly reasonDetail: string | null
  readonly note: string | null
  readonly versionNumber: number | null
  readonly scheduledBy: string
}

export interface ScheduledPublishView {
  readonly timeZone: string
  readonly runnerAlive: boolean
  readonly runnerLastRunAt: string | null
  readonly canManage: boolean
  readonly items: readonly ScheduledPublishItem[]
}
