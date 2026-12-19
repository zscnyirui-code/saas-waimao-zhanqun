// A6-04 / ADM-NOTIFY-PREFS-PUT-API：按事件类型保存当前登录成员的个人通知偏好（0154 notification_pref），并读回合并生效偏好。
import { NOTIFIABLE_EVENTS } from '@platform/core'
import { createNotificationPreferenceRepository, type StoredNotificationChannel } from '@platform/db-repositories/notification-preference'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const INPUT_CHANNELS = ['IN_APP', 'WEB_PUSH', 'EMAIL', 'WHATSAPP', 'TELEGRAM', 'WECHAT', 'ZALO'] as const

const putPreferenceBodySchema = z.strictObject({
  channels: z.array(z.enum(INPUT_CHANNELS)).max(16).nullable(),
  digest: z.boolean().nullable().optional(),
})

export async function PUT(request: Request, context: { params: Promise<{ eventType: string }> }): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated

    const { eventType: rawEventType } = await context.params
    const matchedEventType = NOTIFIABLE_EVENTS.find((ev) => ev === rawEventType)
    if (!matchedEventType) return jsonFailure('invalid_input')

    const parsed = putPreferenceBodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const { channels, digest } = parsed.data
    const normalizedDigest = digest === undefined ? null : digest

    let externalChannels: StoredNotificationChannel[] | null = null
    if (channels !== null) {
      const deduped: StoredNotificationChannel[] = []
      for (const ch of channels) {
        if (ch === 'IN_APP') continue
        if (!deduped.includes(ch)) deduped.push(ch)
      }
      externalChannels = deduped
    }

    const db = await getDb()
    await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const { tenantId, userId } = session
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
        [tenantId, userId],
      )
      if (!activeCheck.rows[0]?.ok) {
        throw new Error('该用户不是此租户的 ACTIVE 成员')
      }

      if (externalChannels === null && normalizedDigest === null) {
        await tx.query(
          `DELETE FROM notification_pref
            WHERE tenant_id = $1::uuid
              AND user_id = $2::uuid
              AND event_type = $3`,
          [tenantId, userId, matchedEventType],
        )
        return
      }

      await tx.query(
        `INSERT INTO notification_pref (tenant_id, user_id, event_type, channels, digest, updated_by)
         VALUES ($1::uuid, $2::uuid, $3, $4::text[], $5, $2::uuid)
         ON CONFLICT ON CONSTRAINT notification_pref_one_row
         DO UPDATE SET
           channels = EXCLUDED.channels,
           digest = EXCLUDED.digest,
           updated_by = EXCLUDED.updated_by`,
        [tenantId, userId, matchedEventType, externalChannels, normalizedDigest],
      )
    })

    const repo = createNotificationPreferenceRepository(db)
    const preference = await repo.readEffective(session, matchedEventType)
    return jsonOk({ preference })
  } catch (error) {
    return mapRouteError(error)
  }
}
