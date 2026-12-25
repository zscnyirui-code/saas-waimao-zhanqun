import { getLocale } from 'next-intl/server'
import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { loadAutomationQueue } from '@/server/automation-inbox-pg'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
    return jsonOk(await loadAutomationQueue(await getDb(), session, locale))
  } catch (error) {
    return mapRouteError(error)
  }
}
