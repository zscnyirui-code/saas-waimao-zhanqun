import { createHash } from 'node:crypto'
import type { Role } from '@platform/core'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'

export interface LiveChatThreadSummary {
  readonly id: string
  readonly shortRef: string
  readonly buyerDisplay: string
  readonly buyerCompany: string | null
  readonly channel: string
  readonly status: string
  readonly isAssignedToMe: boolean
  readonly isAssigned: boolean
  readonly messagePreview: string
  readonly receivedAtIso: string
  readonly savedDraftBody: string | null
  readonly savedDraftUpdatedAtIso: string | null
}

export interface LiveChatThreadsSnapshot {
  readonly connected: boolean
  readonly canReply: boolean
  readonly threads: readonly LiveChatThreadSummary[]
}

function toThreadShortRef(id: string): string {
  const hex = createHash('sha256').update(`chat:${id}`, 'utf8').digest('hex').slice(0, 8).toUpperCase()
  return `CHT-${hex}`
}

export async function loadLiveChatThreadsSnapshot(session: AdminSession): Promise<LiveChatThreadsSnapshot> {
  if (!hasConfiguredDatabaseUrl()) {
    return { connected: false, canReply: false, threads: [] }
  }

  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const memberRes = await tx.query<{
        role: Role
        can_view: boolean
        can_reply: boolean
        sales_own_only: boolean
      }>(
        `SELECT m.role,
                app_member_can(app_tenant_id(), 'inquiry.view', 'read') AS can_view,
                app_member_can(app_tenant_id(), 'inquiry.reply', 'write') AS can_reply,
                t.sales_sees_own_inquiries_only AS sales_own_only
           FROM membership m
           JOIN tenant t ON t.id = m.tenant_id
          WHERE m.tenant_id = app_tenant_id()
            AND m.user_id = app_user_id()
            AND m.status = 'ACTIVE'
            AND t.status IN ('ONBOARDING', 'ACTIVE')
          LIMIT 1`,
      )
      const member = memberRes.rows[0]
      if (!member?.can_view) {
        return { connected: true, canReply: false, threads: [] }
      }

      const ownOnly = member.role === 'SALES' && member.sales_own_only
      const piiRedacted = member.role === 'VIEWER'

      const rowsRes = await tx.query<{
        id: string
        buyer_name: string | null
        buyer_company: string | null
        buyer_email: string | null
        channel: string
        status: string
        assignee_id: string | null
        message: string
        received_at: Date | string
        draft_body: string | null
        draft_updated_at: Date | string | null
      }>(
        `SELECT i.id::text AS id,
                i.buyer_name,
                i.buyer_company,
                i.buyer_email,
                i.channel,
                i.status,
                i.assignee_id::text AS assignee_id,
                i.message,
                i.received_at,
                rd.body AS draft_body,
                rd.updated_at AS draft_updated_at
           FROM inquiry i
           LEFT JOIN LATERAL (
             SELECT r.body, r.updated_at
               FROM reply_draft r
              WHERE r.tenant_id = i.tenant_id
                AND r.inquiry_id = i.id
                AND r.status = 'DRAFT'
              ORDER BY r.updated_at DESC
              LIMIT 1
           ) rd ON true
          WHERE i.tenant_id = app_tenant_id()
            AND i.is_test = false
            AND i.status <> 'SPAM'
            AND ($1::boolean = false OR i.assignee_id = app_user_id())
          ORDER BY (i.channel IN ('WEB_CHAT', 'WHATSAPP', 'TELEGRAM', 'ZALO')) DESC,
                   i.received_at DESC,
                   i.id DESC
          LIMIT 30`,
        [ownOnly],
      )

      const threads: LiveChatThreadSummary[] = rowsRes.rows.map((r) => {
        const shortRef = toThreadShortRef(r.id)
        const rawDisplay = piiRedacted
          ? r.buyer_company?.trim() || shortRef
          : r.buyer_name?.trim() || r.buyer_company?.trim() || r.buyer_email?.trim() || shortRef
        return {
          id: r.id,
          shortRef,
          buyerDisplay: rawDisplay,
          buyerCompany: r.buyer_company?.trim() || null,
          channel: r.channel,
          status: r.status,
          isAssignedToMe: r.assignee_id !== null && r.assignee_id.toLowerCase() === session.userId.toLowerCase(),
          isAssigned: r.assignee_id !== null,
          messagePreview: r.message.trim().slice(0, 220),
          receivedAtIso: r.received_at instanceof Date ? r.received_at.toISOString() : new Date(r.received_at).toISOString(),
          savedDraftBody: r.draft_body ? r.draft_body.trim() : null,
          savedDraftUpdatedAtIso: r.draft_updated_at
            ? r.draft_updated_at instanceof Date
              ? r.draft_updated_at.toISOString()
              : new Date(r.draft_updated_at).toISOString()
            : null,
        }
      })

      return {
        connected: true,
        canReply: member.can_reply,
        threads,
      }
    })
  } catch {
    return { connected: false, canReply: false, threads: [] }
  }
}
