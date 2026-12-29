// B3-07: what the company page holds of the confirmed story, and the merchant's order to put it there.
import { publicUrl } from '@platform/access-gate'
import { AppError, ERROR_CODES, SITE_LOCALES } from '@platform/core'
import { z } from 'zod'
import { addStoryToCompanyPage, readStoryPageState, removeStoryFromCompanyPage, restoreCompanyPage } from '@/server/company-story-page'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
const answer = (code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable') =>
  Response.json({ code }, { status: ERROR_CODES[code], headers })
const failed = (error: unknown) => answer(error instanceof AppError && error.code === 'forbidden' ? 'forbidden' : 'external_unavailable')

const body = z.union([
  z.strictObject({ action: z.literal('create_page') }),
  z.strictObject({
    action: z.literal('remove').optional(),
    locale: z.enum(SITE_LOCALES),
    expectedDraftVersion: z.number().int().min(0),
    replaceEdited: z.boolean().optional(),
  }),
])

export async function GET(): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return answer('unauthenticated')
    return Response.json(await readStoryPageState(await getDb(), session), { headers })
  } catch (error) {
    return failed(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return answer('unauthenticated')
    if (request.headers.get('origin') !== publicUrl(request).origin) return answer('forbidden')
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return answer('invalid_input')
    const input = body.safeParse(await request.json().catch(() => null))
    if (!input.success) return answer('invalid_input')
    const db = await getDb()
    const data = input.data
    const result =
      data.action === 'create_page'
        ? await restoreCompanyPage(db, session)
        : await (data.action === 'remove' ? removeStoryFromCompanyPage : addStoryToCompanyPage)(db, session, data)
    return Response.json(result, { status: result.ok ? 200 : 409, headers })
  } catch (error) {
    return failed(error)
  }
}
