// A1-11 / events 'security.alert': one notice when an account signs in from a browser it has never used. Decided from the
// session and sign-in records that already exist; nothing new is collected. The notice is one row in the session's
// workspace, so a person in several workspaces gets one mail (the hourly A6 job mails security.alert rows).
import type { Db } from '@platform/db'
import { readMerchantSessionInDb } from '@platform/db-repositories/merchant-auth-pg'

/** The browser and system without version numbers, so an update is not a new device. */
const device = (userAgent: string) => userAgent.replace(/\d+(?:[._]\d+)*/g, '')

export async function noticeNewDevice(db: Db, token: string): Promise<void> {
  try {
    // null while the second factor is still pending: that sign-in has not happened yet
    const current = await readMerchantSessionInDb(db, { token, touchIdle: false })
    if (!current) return
    const { userId, tenantId, sessionId } = current
    const sessions = await db.asAuth({ userId }, async (tx) => {
      // app_auth can look up any session, so the owner condition has to be in the query
      const res = await tx.query<{ id: string; user_agent: string | null; signed_in: boolean; kicked: boolean }>(
        `SELECT id::text AS id, user_agent, mfa_verified_at IS NOT NULL AS signed_in,
                coalesce(revoked_reason IN ('KICKED', 'SECURITY'), false) AS kicked
           FROM session WHERE user_id = app_user_id() AND app = 'ADMIN'`,
      )
      return res.rows
    })
    const userAgent = sessions.find((s) => s.id === sessionId)?.user_agent
    if (!userAgent) return
    await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      const events = await tx.query<{ session_id: string | null; user_agent: string }>(
        `SELECT session_id::text AS session_id, user_agent FROM login_event
          WHERE user_id = app_user_id() AND app = 'ADMIN' AND event = 'LOGIN' AND user_agent IS NOT NULL
          ORDER BY created_at DESC LIMIT 200`,
      )
      // a device the person removed from their account does not count as theirs
      const removed = new Set(sessions.filter((s) => s.kicked).map((s) => s.id))
      const known = new Set(
        [
          ...events.rows.filter((e) => e.session_id !== sessionId && !removed.has(e.session_id ?? '')).map((e) => e.user_agent),
          ...sessions.filter((s) => s.id !== sessionId && s.signed_in && !s.kicked).map((s) => s.user_agent),
        ].flatMap((ua) => (ua ? [device(ua)] : [])),
      )
      // a first sign-in has nothing to compare with
      if (known.size === 0 || known.has(device(userAgent))) return
      await tx.query(
        `INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, dedupe_key, status, event_type)
         VALUES (app_tenant_id(), app_user_id(), 'IN_APP', 'security.alert', '{"kind":"new_device"}'::jsonb, $1, 'DELIVERED', 'security.alert')
         ON CONFLICT (tenant_id, user_id, dedupe_key) DO NOTHING`,
        [`new_device:${sessionId}`],
      )
    })
  } catch (error) {
    // the notice must never keep the person from signing in
    console.warn(`new device notice failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}
