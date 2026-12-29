// A6-04: batch read and persist the signed-in member's personal notification preferences and user_account.time_zone.
import { PREFERENCE_EVENTS, type PreferenceEventType } from '@platform/core'
import { createNotificationPreferenceRepository, type StoredNotificationChannel } from '@platform/db-repositories/notification-preference'
import { z } from 'zod'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const INPUT_CHANNELS = ['IN_APP', 'WEB_PUSH', 'EMAIL', 'WHATSAPP', 'TELEGRAM', 'WECHAT', 'ZALO'] as const
const IANA_TZ_RE = /^(?:UTC|[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+){1,2})$/

function isValidTimeZone(tz: string): boolean {
  const trimmed = tz.trim()
  if (!IANA_TZ_RE.test(trimmed)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed })
    return true
  } catch {
    return false
  }
}

const preferenceItemSchema = z.strictObject({
  eventType: z.string().refine((ev): ev is PreferenceEventType => (PREFERENCE_EVENTS as readonly string[]).includes(ev)),
  channels: z.array(z.enum(INPUT_CHANNELS)).max(16).nullable(),
  digest: z.boolean().nullable().optional(),
})

const putBatchPreferencesSchema = z
  .strictObject({
    preferences: z.array(preferenceItemSchema).min(1).max(32).optional(),
    timeZone: z.string().trim().refine(isValidTimeZone).optional(),
    urgentBypass: z.boolean().optional(),
  })
  .refine((data) => data.preferences !== undefined || data.timeZone !== undefined || data.urgentBypass !== undefined)

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const db = await getDb()
    const repo = createNotificationPreferenceRepository(db)
    const preferences: Record<string, unknown> = {}
    let timeZone: string | null = null
    for (const eventType of PREFERENCE_EVENTS) {
      const eff = await repo.readEffective(session, eventType)
      preferences[eventType] = eff
      if (timeZone === null && eff.timeZone) {
        timeZone = eff.timeZone
      }
    }
    return jsonOk({ preferences, timeZone })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const parsed = putBatchPreferencesSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const { preferences, timeZone } = parsed.data
    const db = await getDb()

    const outcome = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const activeCheck = await tx.query<{ ok: boolean }>(
        `SELECT EXISTS (
           SELECT 1
             FROM membership m
             JOIN tenant t ON t.id = m.tenant_id
            WHERE m.tenant_id = $1::uuid
              AND m.user_id = $2::uuid
              AND m.status = 'ACTIVE'
              AND t.status IN ('ONBOARDING', 'ACTIVE')
         ) AS ok`,
        [session.tenantId, session.userId],
      )
      if (!activeCheck.rows[0]?.ok) return 'forbidden' as const

      if (timeZone !== undefined) {
        await tx.query('UPDATE user_account SET time_zone = $2 WHERE id = $1::uuid', [session.userId, timeZone])
      }

      let updatedCount = 0
      if (preferences && preferences.length > 0) {
        for (const item of preferences) {
          const normalizedDigest = item.digest === undefined ? null : item.digest
          let externalChannels: StoredNotificationChannel[] | null = null
          if (item.channels !== null) {
            const deduped: StoredNotificationChannel[] = []
            for (const ch of item.channels) {
              if (ch === 'IN_APP') continue
              if (!deduped.includes(ch)) deduped.push(ch)
            }
            externalChannels = deduped
          }

          if (externalChannels === null && normalizedDigest === null) {
            await tx.query(
              `DELETE FROM notification_pref
                WHERE tenant_id = $1::uuid
                  AND user_id = $2::uuid
                  AND event_type = $3`,
              [session.tenantId, session.userId, item.eventType],
            )
          } else {
            await tx.query(
              `INSERT INTO notification_pref (tenant_id, user_id, event_type, channels, digest, updated_by)
               VALUES ($1::uuid, $2::uuid, $3, $4::text[], $5, $2::uuid)
               ON CONFLICT ON CONSTRAINT notification_pref_one_row
               DO UPDATE SET
                 channels = EXCLUDED.channels,
                 digest = EXCLUDED.digest,
                 updated_by = EXCLUDED.updated_by`,
              [session.tenantId, session.userId, item.eventType, externalChannels, normalizedDigest],
            )
          }
          updatedCount += 1
        }
      }

      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1::uuid, 'USER', $2::uuid, 'notification.preferences_updated', 'user_account', $2::uuid, $3::jsonb)`,
        [
          session.tenantId,
          session.userId,
          JSON.stringify({
            updatedEvents: updatedCount,
            ...(timeZone !== undefined ? { timeZone } : {}),
          }),
        ],
      )

      const tzRow = await tx.query<{ time_zone: string | null }>('SELECT time_zone FROM user_account WHERE id = $1::uuid', [session.userId])
      return { updated: true, updatedCount, timeZone: tzRow.rows[0]?.time_zone ?? null }
    })

    if (outcome === 'forbidden') return jsonFailure('forbidden')
    return jsonOk(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}
