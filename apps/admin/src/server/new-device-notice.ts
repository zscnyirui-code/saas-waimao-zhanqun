// A1-11 / events 'security.alert': one notice when an account signs in from a browser it has never used. Decided from the
// session and sign-in records that already exist; nothing new is collected. The notice is one row in the session's
// workspace, so a person in several workspaces gets one mail (the hourly A6 job mails security.alert rows).
import type { Db } from '@platform/db'
import { readMerchantSessionInDb } from '@platform/db-repositories/merchant-auth-pg'

/** The browser and system without version numbers, so an update is not a new device. */
// A sign-in that names no browser is a device of its own, or leaving out the header would hide it.
const device = (userAgent: string | null) => (userAgent?.trim() || 'unknown').replace(/\d+(?:[._]\d+)*/g, '')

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
    const own = sessions.find((s) => s.id === sessionId)
    if (!own) return
    await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      const events = await tx.query<{ session_id: string | null; user_agent: string | null }>(
        `SELECT session_id::text AS session_id, user_agent FROM login_event
          WHERE user_id = app_user_id() AND app = 'ADMIN' AND event = 'LOGIN'
          ORDER BY created_at DESC LIMIT 200`,
      )
      // a device the person removed from their account does not count as theirs
      const removed = new Set(sessions.filter((s) => s.kicked).map((s) => s.id))
      const known = new Set(
        [
          ...events.rows.filter((e) => e.session_id !== sessionId && !removed.has(e.session_id ?? '')).map((e) => e.user_agent),
          ...sessions.filter((s) => s.id !== sessionId && s.signed_in && !s.kicked).map((s) => s.user_agent),
        ].map(device),
      )
      // a first sign-in has nothing to compare with
      if (known.size === 0 || known.has(device(own.user_agent))) return
      // The e-mail switch as it stood at this moment goes with the notice: the new session may turn it off before the mail job runs.
      await tx.query(
        `INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, dedupe_key, status, event_type)
         SELECT app_tenant_id(), app_user_id(), 'IN_APP', 'security.alert',
                jsonb_build_object('kind', 'new_device', 'mail', 'EMAIL' = ANY (coalesce(
                  (SELECT channels FROM notification_pref WHERE tenant_id = app_tenant_id() AND user_id = app_user_id() AND event_type = 'security.alert'),
                  (SELECT channels FROM notification_pref WHERE tenant_id = app_tenant_id() AND user_id = app_user_id() AND event_type = '*'),
                  (SELECT channels FROM notification_pref WHERE tenant_id = app_tenant_id() AND user_id IS NULL AND event_type = 'security.alert'),
                  (SELECT channels FROM notification_pref WHERE tenant_id = app_tenant_id() AND user_id IS NULL AND event_type = '*'),
                  ARRAY['EMAIL']))),
                $1, 'DELIVERED', 'security.alert'
         ON CONFLICT (tenant_id, user_id, dedupe_key) DO NOTHING`,
        [`new_device:${sessionId}`],
      )
    })
  } catch (error) {
    // the notice must never keep the person from signing in
    console.warn(`new device notice failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}
