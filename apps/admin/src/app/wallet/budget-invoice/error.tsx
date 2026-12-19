'use client'

import { RouteError } from '@/components/ui/route-state'
import { containsRawUuid } from './wallet-budget-invoice-model'

export default function WalletBudgetInvoiceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const safeError = error?.digest && containsRawUuid(error.digest) ? Object.assign(new Error('route_error'), { digest: undefined }) : error
  return <RouteError section="wallet" error={safeError} reset={reset} />
}
