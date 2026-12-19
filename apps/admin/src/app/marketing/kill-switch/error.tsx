'use client'

import { RouteError } from '@/components/ui/route-state'

export default function MarketingKillSwitchError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError section="marketing" error={error} reset={reset} />
}
