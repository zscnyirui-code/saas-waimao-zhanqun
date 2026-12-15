// B3-05: evaluate only the saved merchant brand colors, not a site's resolved theme or overall accessibility.
import { ERROR_CODES } from '@platform/core'
import { contrastRatio } from '@platform/sitespec'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const required = 4.5
// Same foreground/background pairs as SiteSpec's checkContrast. Partial stored overrides must not inherit a theme.
const pairs = [
  ['text', 'background'],
  ['text', 'surface'],
  ['textMuted', 'background'],
  ['textMuted', 'surface'],
  ['onPrimary', 'primary'],
  ['onAccent', 'accent'],
] as const
type Token = (typeof pairs)[number][number]
type Stored = { found: boolean } & Record<Token, string | null>

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

function valid(v: string | null): v is string {
  return typeof v === 'string' && v.length === 7 && /^#[0-9a-f]{6}$/i.test(v)
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (new URL(request.url).search) return failure('invalid_input')
    const db = await getDb()
    // One snapshot distinguishes an unauthorized member from an authorized tenant without a brand.
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<Stored>(
        `SELECT b.tenant_id IS NOT NULL AS found,
        b.design_tokens#>>'{color,text}' AS text,b.design_tokens#>>'{color,background}' AS background,
        b.design_tokens#>>'{color,surface}' AS surface,b.design_tokens#>>'{color,textMuted}' AS "textMuted",
        b.design_tokens#>>'{color,onPrimary}' AS "onPrimary",b.design_tokens#>>'{color,primary}' AS primary,
        b.design_tokens#>>'{color,onAccent}' AS "onAccent",b.design_tokens#>>'{color,accent}' AS accent
       FROM (SELECT $1::uuid AS id WHERE app_member_can($1::uuid,'product.manage','read')) allowed
       LEFT JOIN brand b ON b.tenant_id=allowed.id`,
        [session.tenantId],
      ),
    )
    const row = rows[0]
    if (!row) return failure('forbidden')
    if (!row.found) return failure('not_found')
    return Response.json(
      {
        required,
        pairs: pairs.map(([fg, bg]) => {
          const pair = `${fg}/${bg}`
          const front = row[fg]
          const back = row[bg]
          if (!valid(front) || !valid(back)) return { pair, status: 'unavailable', ratio: null }
          const ratio = contrastRatio(front, back)
          const status = ratio < required ? 'fail' : 'pass'
          return { pair, status, ratio: Math.floor(ratio * 100) / 100 }
        }),
      },
      { headers },
    )
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
