import { getLocale } from 'next-intl/server'
import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readReconciliationLedger } from '@/server/reconciliation'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const sandboxLabel = (await getLocale()) === 'en' ? 'sandbox' : '沙箱'
    return jsonOk(await readReconciliationLedger(await getDb(), session, sandboxLabel))
  } catch (error) {
    return mapRouteError(error)
  }
}
