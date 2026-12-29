import { PREFERENCE_EVENTS, type PreferenceEventType } from '@platform/core'
import type { Db } from '@platform/db'

export type StoredNotificationChannel = 'WEB_PUSH' | 'EMAIL' | 'WHATSAPP' | 'TELEGRAM' | 'WECHAT' | 'ZALO'

export interface EffectiveNotificationPreference {
  /** An explicitly empty list disables external channels; null leaves the system default to the caller. */
  readonly channels: readonly StoredNotificationChannel[] | null
  readonly digest: boolean | null
  readonly quietStartMinute: number | null
  readonly quietEndMinute: number | null
  readonly timeZone: string | null
}

export interface NotificationPreferenceRepository {
  readEffective(member: { readonly tenantId: string; readonly userId: string }, eventType: PreferenceEventType): Promise<EffectiveNotificationPreference>
}

export function createNotificationPreferenceRepository(db: Db): NotificationPreferenceRepository {
  return {
    async readEffective({ tenantId, userId }, eventType) {
      if (!PREFERENCE_EVENTS.includes(eventType)) throw new Error('不是可通知的事件类型')
      return db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const { rows } = await tx.query<EffectiveNotificationPreference>(
          `SELECT
             coalesce(pe.channels, pd.channels, te.channels, td.channels) AS channels,
             coalesce(pe.digest, pd.digest, te.digest, td.digest) AS digest,
             coalesce(pd.quiet_start_minute, td.quiet_start_minute) AS "quietStartMinute",
             coalesce(pd.quiet_end_minute, td.quiet_end_minute) AS "quietEndMinute",
             u.time_zone AS "timeZone"
           FROM user_account u
           LEFT JOIN notification_pref pe ON pe.tenant_id = $1 AND pe.user_id = u.id AND pe.event_type = $3
           LEFT JOIN notification_pref pd ON pd.tenant_id = $1 AND pd.user_id = u.id AND pd.event_type = '*'
           LEFT JOIN notification_pref te ON te.tenant_id = $1 AND te.user_id IS NULL AND te.event_type = $3
           LEFT JOIN notification_pref td ON td.tenant_id = $1 AND td.user_id IS NULL AND td.event_type = '*'
           WHERE u.id = $2`,
          [tenantId, userId, eventType],
        )
        const preference = rows[0]
        if (!preference) throw new Error('未找到当前商户成员的通知偏好')
        return preference
      })
    },
  }
}
