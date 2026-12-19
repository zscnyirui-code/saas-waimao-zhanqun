'use client'

import { RouteError } from '@/components/ui/route-state'

export default function WalletTransferError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError section="wallet" error={error} reset={reset} />
}
