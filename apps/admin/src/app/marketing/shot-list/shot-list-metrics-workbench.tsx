'use client'

import { PostMetricHistorySection } from './post-metric-history-section'
import { ShotListChecklistSection } from './shot-list-checklist-section'
import type { ShotListWorkbenchLocale, ShotStatusFilter } from './shot-list-metrics-model'

export interface ShotListMetricsWorkbenchProps {
  locale: ShotListWorkbenchLocale
  initialPlanId?: string | null
  initialPostId?: string | null
  initialStatusFilter?: ShotStatusFilter
  oauthChannelsConfigured?: boolean
}

export function ShotListMetricsWorkbench({
  locale,
  initialPlanId = null,
  initialPostId = null,
  initialStatusFilter = 'ALL',
  oauthChannelsConfigured = false,
}: ShotListMetricsWorkbenchProps) {
  return (
    <div data-workbench="shot-list-metrics" className="mt-6 max-w-6xl space-y-6">
      <ShotListChecklistSection locale={locale} initialPlanId={initialPlanId} initialStatusFilter={initialStatusFilter} />
      <PostMetricHistorySection locale={locale} initialPostId={initialPostId} oauthChannelsConfigured={oauthChannelsConfigured} />
    </div>
  )
}
