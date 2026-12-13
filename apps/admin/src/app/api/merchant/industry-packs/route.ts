// B6: list choices for onboarding, not the tenant's pinned version or a pack's editorial metadata.
import { ERROR_CODES, isAppError } from '@platform/core'
import { readMemberTenantState } from '@platform/db-repositories/member-tenant-state'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'unauthenticated' | 'invalid_input' | 'forbidden' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

function pagination(params: URLSearchParams) {
  for (const key of params.keys()) if (key !== 'limit' && key !== 'after') return null
  if (params.getAll('limit').length > 1 || params.getAll('after').length > 1) return null
  const rawLimit = params.get('limit') ?? '20'
  const after = params.get('after')
  if (!/^(?:[1-9][0-9]?|100)$/.test(rawLimit) || (after !== null && !/^[a-z][a-z0-9_]{1,39}$/.test(after))) return null
  return { limit: Number(rawLimit), after }
}

type Pack = { code: string; names: { en: string; 'zh-CN': string } }

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const page = pagination(new URL(request.url).searchParams)
    if (!page) return failure('invalid_input')

    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await readMemberTenantState(tx)
      return tx.query<{ packs: Pack[] }>(
        `SELECT (
           SELECT COALESCE(jsonb_agg(jsonb_build_object('code', choices.code, 'names', choices.names)
                                     ORDER BY choices.code COLLATE "C"), '[]'::jsonb)
           FROM (
             SELECT p.code, jsonb_build_object('en', p.names->>'en', 'zh-CN', p.names->>'zh-CN') AS names
             FROM industry_pack p
             WHERE p.enabled AND ($2::text IS NULL OR p.code COLLATE "C" > $2::text)
               AND EXISTS (SELECT 1 FROM pack_version v WHERE v.pack_id = p.id AND v.status = 'PUBLISHED')
             ORDER BY p.code COLLATE "C"
             LIMIT $3::int
           ) choices
         ) AS packs
         WHERE app_member_can($1::uuid, 'fact.manage', 'read')`,
        [session.tenantId, page.after, page.limit + 1],
      )
    })
    const row = rows[0]
    if (!row) return failure('forbidden')
    const packs = row.packs.slice(0, page.limit)
    const nextCursor = row.packs.length > page.limit ? packs.at(-1)?.code : null
    return Response.json({ packs, nextCursor }, { headers })
  } catch (error) {
    if (isAppError(error) && error.code === 'forbidden') return failure('forbidden')
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
