import type { Db } from '@platform/db'
import { readMerchantSessionInDb, revokeMerchantSessionInDb } from '@platform/db-repositories/merchant-auth-pg'
import type { AdminSession } from './session'

const iso = (value: Date | string): string => new Date(value).toISOString()

/** The signed-in person's own live devices and their 20 latest sign-in events. */
export async function loadAccountSessionsFromDb(db: Db, session: AdminSession, token: string) {
  const current = await readMerchantSessionInDb(db, { token, touchIdle: false })
  const sessions = await db.asAuth({ userId: session.userId }, async (tx) => {
    // app_auth can look up any session, so the owner condition has to be in the query
    const res = await tx.query<{
      id: string
      login_method: string
      ip: string | null
      country: string | null
      user_agent: string | null
      device_label: string | null
      last_seen_at: Date | string
    }>(
      `SELECT id::text AS id, login_method, host(ip) AS ip, country, user_agent, device_label, last_seen_at
         FROM session
        WHERE user_id = app_user_id() AND app = 'ADMIN' AND revoked_at IS NULL AND expires_at > now() AND idle_expires_at > now()
        ORDER BY last_seen_at DESC`,
    )
    return res.rows
  })
  const events = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{
      id: string
      event: string
      method: string | null
      failure_reason: string | null
      ip: string | null
      country: string | null
      user_agent: string | null
      created_at: Date | string
    }>(
      `SELECT id::text AS id, event, method, failure_reason, host(ip) AS ip, country, user_agent, created_at
         FROM login_event
        WHERE user_id = app_user_id() AND app = 'ADMIN'
        ORDER BY created_at DESC, id DESC
        LIMIT 20`,
    )
    return res.rows
  })

  return {
    sessions: sessions.map((s) => ({
      id: s.id,
      isCurrent: s.id === current?.sessionId,
      deviceLabel: s.device_label,
      userAgent: s.user_agent,
      ip: s.ip,
      country: s.country,
      loginMethod: s.login_method,
      lastActiveAt: iso(s.last_seen_at),
    })),
    loginEvents: events.map((e) => ({
      id: e.id,
      event: e.event,
      method: e.method,
      failureReason: e.failure_reason,
      ip: e.ip,
      country: e.country,
      userAgent: e.user_agent,
      createdAt: iso(e.created_at),
    })),
  }
}

/** Signs out one of the person's other devices; false when it is not theirs or already signed out. */
export async function signOutAccountSessionInDb(db: Db, session: AdminSession, sessionId: string): Promise<boolean> {
  return revokeMerchantSessionInDb(db, { userId: session.userId, sessionId, reason: 'KICKED' })
}
