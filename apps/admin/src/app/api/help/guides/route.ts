import { ERROR_CODES } from '@platform/core'
import { negotiateAdminLocale } from '@platform/i18n'
import { cookies } from 'next/headers'
import { LOCALE_COOKIE } from '@/i18n/request'
import { getDb } from '@/server/db'
import { listHelpGuides } from '@/server/help-guides'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const contextKey = /^(?:task|wizard|blocker):[A-Za-z][A-Za-z0-9_]*(?:[.-][A-Za-z0-9_]+)*$/

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const contexts = new URL(request.url).searchParams.getAll('context')
    const context = contexts[0]
    if (contexts.length !== 1 || !context || context.length > 128 || !contextKey.test(context)) return failure('invalid_input')

    const locale = negotiateAdminLocale((await cookies()).get(LOCALE_COOKIE)?.value, request.headers.get('Accept-Language'))
    const items = await listHelpGuides(await getDb(), session, locale, context)
    return Response.json({ locale, items }, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
