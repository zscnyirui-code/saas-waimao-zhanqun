// B3-07: the merchant confirms the entire reviewed story, not an AI draft or a single translation.
import { ERROR_CODES, isSiteLocale } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
// Both complete snapshots must fit on subsequent edits. Measure a storable map by its canonical UTF-8 JSON,
// independently of the transport cap (two maps plus the envelope and a little whitespace).
const maxStoryBytes = 128 * 1024
const maxRequestBytes = 2 * maxStoryBytes + 1024
type Story = Record<string, string>
type Failure = 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'conflict' | 'external_unavailable'
function failure(code: Failure, status: number = ERROR_CODES[code]) {
  return Response.json({ code }, { status, headers })
}
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function isStory(value: unknown, reviewed: boolean): value is Story {
  if (!isObject(value)) return false
  const entries = Object.entries(value)
  if (reviewed && entries.length === 0) return false
  return entries.every(([locale, text]) => {
    if (!isSiteLocale(locale) || typeof text !== 'string') return false
    if (reviewed && (text.length > 12_000 || !text.trim())) return false
    for (const ch of text) {
      const n = ch.codePointAt(0) ?? 0
      // PostgreSQL jsonb cannot represent NUL or a lone surrogate. Keep ordinary paragraphs and tabs.
      if (n === 0 || (n >= 0xd800 && n <= 0xdfff)) return false
      if (reviewed && ((n < 32 && n !== 9 && n !== 10 && n !== 13) || (n >= 127 && n <= 159))) return false
    }
    return true
  })
}
async function readReview(request: Request): Promise<Response | { expectedStory: string; story: string }> {
  if (!request.body) return failure('invalid_input')
  const reader = request.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let json = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxRequestBytes) {
        void reader.cancel().catch(() => {})
        return failure('invalid_input', 413)
      }
      json += decoder.decode(value, { stream: true })
    }
    const body: unknown = JSON.parse(json + decoder.decode())
    if (!isObject(body) || Object.keys(body).length !== 2) return failure('invalid_input')
    const { expectedStory, story } = body
    if (!isStory(expectedStory, false) || !isStory(story, true)) return failure('invalid_input')
    // There is one confirmation stamp on the profile. Never drop a language or silently confirm an unseen translation.
    if (!Object.keys(expectedStory).every((key) => Object.hasOwn(story, key))) return failure('invalid_input')
    const reviewedJson = JSON.stringify(story)
    if (new TextEncoder().encode(reviewedJson).byteLength > maxStoryBytes) return failure('invalid_input', 413)
    return { expectedStory: JSON.stringify(expectedStory), story: reviewedJson }
  } catch {
    return failure('invalid_input')
  } finally {
    reader.releaseLock()
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = new URL(request.url)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    if (url.search) return failure('invalid_input')
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return failure('invalid_input', 415)
    const review = await readReview(request)
    if (review instanceof Response) return review

    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const { tenantId, userId } = session
      const activeMember = await tx.query(
        `SELECT 1 FROM membership m JOIN tenant t ON t.id=m.tenant_id
         WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')
         FOR SHARE OF t,m`,
        [tenantId, userId],
      )
      if (!activeMember.rows.length) return failure('forbidden')
      // Read the canonical permission after the active tenant and membership rows are locked.
      const permission = await tx.query("SELECT 1 WHERE app_member_can($1::uuid,'fact.manage','write')", [tenantId])
      if (!permission.rows.length) return failure('forbidden')

      const { expectedStory, story } = review
      const { rows } = await tx.query<{ matches: boolean; already_confirmed: boolean }>(
        `SELECT story=$2::jsonb AS matches, (story=$3::jsonb AND story_confirmed_at IS NOT NULL) AS already_confirmed
         FROM company_profile WHERE tenant_id=$1 FOR UPDATE`,
        [tenantId, expectedStory, story],
      )
      const profile = rows[0]
      if (!profile) return failure('not_found')
      if (profile.already_confirmed) return Response.json({ changed: false }, { headers })
      if (!profile.matches) return failure('conflict')

      await tx.query(
        `UPDATE company_profile SET story=$3::jsonb, story_confirmed_by=$2,
           story_confirmed_at=GREATEST(clock_timestamp(),story_confirmed_at + interval '1 microsecond')
         WHERE tenant_id=$1`,
        [tenantId, userId, story],
      )
      await tx.query(
        `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
         VALUES ($1,'USER',$2,'company_profile.story.confirm','COMPANY_PROFILE',$1,'{"field":"story"}'::jsonb)`,
        [tenantId, userId],
      )
      return Response.json({ changed: true }, { headers })
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
