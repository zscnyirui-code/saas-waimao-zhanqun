import { negotiateAdminLocale } from '@platform/i18n'
import type { NextRequest } from 'next/server'
import { LOCALE_COOKIE } from '@/i18n/request'
import { listPublishedChangelog } from '@/server/changelog'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(request: NextRequest): Promise<Response> {
  const session = await currentSession()
  if (!session) return Response.json({ error: 'unauthenticated' }, { status: 401, headers })

  const locale = negotiateAdminLocale(request.cookies.get(LOCALE_COOKIE)?.value, request.headers.get('Accept-Language'))
  try {
    const items = await listPublishedChangelog(await getDb(), session, locale)
    return Response.json({ locale, items }, { headers })
  } catch (error) {
    // asTenant 在执行查询前验证在职成员身份；此错误来自既有数据库入口。
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      return Response.json({ error: 'forbidden' }, { status: 403, headers })
    }
    throw error
  }
}
