// B3-07: the merchant confirms the entire reviewed story, not an AI draft or a single translation.
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isSiteLocale } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
// Both complete snapshots must fit on subsequent edits. Measure a storable map by its canonical UTF-8 JSON,
// independently of the transport cap (two maps plus the envelope and a little whitespace).
const maxStoryBytes = 128 * 1024
const maxRequestBytes = 2 * maxStoryBytes + 1024
const revisionFormat = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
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
async function readReview(request: Request): Promise<Response | { expectedStory: string; story: string; expectedRevision: string }> {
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
    if (!isObject(body) || Object.keys(body).length !== 3) return failure('invalid_input')
    const { expectedStory, story, expectedRevision } = body
    if (typeof expectedRevision !== 'string' || !revisionFormat.test(expectedRevision)) return failure('invalid_input')
    if (!isStory(expectedStory, false) || !isStory(story, true)) return failure('invalid_input')
    // There is one confirmation stamp on the profile. Never drop a language or silently confirm an unseen translation.
    if (!Object.keys(expectedStory).every((key) => Object.hasOwn(story, key))) return failure('invalid_input')
    const reviewedJson = JSON.stringify(story)
    if (new TextEncoder().encode(reviewedJson).byteLength > maxStoryBytes) return failure('invalid_input', 413)
    return { expectedStory: JSON.stringify(expectedStory), story: reviewedJson, expectedRevision: expectedRevision.toLowerCase() }
  } catch {
    return failure('invalid_input')
  } finally {
    reader.releaseLock()
  }
}

// Fetch immediately before loading the review snapshot. A change between those
// reads must cause a conflict, not authorize a save against the newer revision.
export async function HEAD(request: Request): Promise<Response> {
  const empty = (code: Failure) => new Response(null, { status: ERROR_CODES[code], headers })
  try {
    const session = await currentSession()
    if (!session) return empty('unauthenticated')
    const url = publicUrl(request)
    const origin = request.headers.get('origin')
    if (origin !== null && origin !== url.origin) return empty('forbidden')
    if (url.search) return empty('invalid_input')

    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // Authorize and read the token in one statement using the same snapshot.
      const { rows } = await tx.query<{ story_revision: string | null }>(
        `SELECT p.story_revision FROM membership m JOIN tenant t ON t.id=m.tenant_id
         LEFT JOIN company_profile p ON p.tenant_id=t.id
         WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')
           AND app_member_can($1::uuid,'fact.manage','write')`,
        [session.tenantId, session.userId],
      )
      if (!rows[0]) return empty('forbidden')
      if (!rows[0].story_revision) return empty('not_found')
      return new Response(null, { headers: { ...headers, 'Story-Revision': rows[0].story_revision } })
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return empty('forbidden')
    return empty('external_unavailable')
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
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

      const { expectedStory, story, expectedRevision } = review
      const { rows } = await tx.query<{ matches: boolean; already_confirmed: boolean; story_revision: string }>(
        `SELECT story_revision, story=$2::jsonb AS matches, (story=$3::jsonb AND story_confirmed_at IS NOT NULL) AS already_confirmed
         FROM company_profile WHERE tenant_id=$1 FOR UPDATE`,
        [tenantId, expectedStory, story],
      )
      const profile = rows[0]
      if (!profile) return failure('not_found')
      // The requested result is already current. This is a no-op, not a
      // confirmation by the caller: never reassign the actor or append an audit.
      if (profile.already_confirmed) return Response.json({ changed: false, revision: profile.story_revision }, { headers })
      if (!profile.matches || profile.story_revision !== expectedRevision) return failure('conflict')

      const updated = await tx.query<{ story_revision: string }>(
        `UPDATE company_profile SET story=$3::jsonb, story_confirmed_by=$2,
           story_confirmed_at=GREATEST(clock_timestamp(),story_confirmed_at + interval '1 microsecond')
         WHERE tenant_id=$1 RETURNING story_revision`,
        [tenantId, userId, story],
      )
      const revision = updated.rows[0]?.story_revision
      if (!revision || revision === expectedRevision) throw new Error('Story revision did not advance')
      await tx.query(
        `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
         VALUES ($1,'USER',$2,'company_profile.story.confirm','COMPANY_PROFILE',$1,'{"field":"story"}'::jsonb)`,
        [tenantId, userId],
      )
      return Response.json({ changed: true, revision }, { headers })
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
