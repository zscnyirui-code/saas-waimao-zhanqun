import { readReconcileSnapshot } from '@/server/finance-disputes-api'
import { handleRead } from '@/server/finance-disputes-http'

export const dynamic = 'force-dynamic'

export function GET(): Promise<Response> {
  return handleRead(readReconcileSnapshot)
}
