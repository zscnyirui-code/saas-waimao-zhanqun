'use client'

import { RouteError } from '@/components/ui/route-state'

export default function WalletRefundDisputeError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError section="wallet" error={error} reset={reset} />
}
