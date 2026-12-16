'use client'

import { RouteError } from '@/components/ui/route-state'

export default function AutomationApprovalsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError section="automation" error={error} reset={reset} />
}
