import { listOwnDueDealFollowUpsInDb } from '@platform/db-repositories/own-deal-followup-due'
import { listSiteReleasesForRollbackFromDb } from '@platform/db-repositories/site-domain-rollback'
import { getDb } from '@/server/db'
import { listMerchantFactsSnapshot } from '@/server/merchant-catalog-ledger'
import { listMerchantInboxInquiries } from '@/server/merchant-inquiries-workbench'
import type { AdminSession } from '@/server/session'
import {
  type FilteredQueueItem,
  HOME_TODO_WORKSPACE_DESTINATIONS,
  parseFilteredQueueItemsFromPayload,
  redactRawUuids,
  type TodoCategoryKey,
  toShortSummaryRef,
} from './home-summary-model'

export type PreloadedTodoQueues = Partial<Record<TodoCategoryKey, readonly FilteredQueueItem[]>>

async function loadPendingSocialPostsQueue(session: AdminSession): Promise<readonly FilteredQueueItem[] | null> {
  const db = await getDb()
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const allowed = await tx.query<{ ok: boolean }>(`SELECT app_member_can($1::uuid, 'content.plan', 'read') AS ok`, [session.tenantId])
    if (!allowed.rows[0]?.ok) return null
    const { rows } = await tx.query<{
      id: string
      platform: string | null
      status: string | null
      body_text: string | null
      scheduled_at: string | null
    }>(
      `SELECT id::text AS id,
              platform::text AS platform,
              status::text AS status,
              left(coalesce(body_text, ''), 120) AS body_text,
              to_char(scheduled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"') AS scheduled_at
         FROM social_post
        WHERE tenant_id = $1::uuid
          AND status IN ('DRAFT', 'GATE_PASSED')
        ORDER BY updated_at DESC NULLS LAST, id DESC
        LIMIT 50`,
      [session.tenantId],
    )
    return rows.map((row) => ({
      refCode: toShortSummaryRef(row.id, 'REF'),
      title: redactRawUuids(row.body_text?.trim() || row.platform || 'Social post', 'REF'),
      subtitle: redactRawUuids([row.platform, row.status].filter(Boolean).join(' · '), 'REF'),
      meta: row.scheduled_at ? redactRawUuids(row.scheduled_at, 'REF') : null,
      actionHref: HOME_TODO_WORKSPACE_DESTINATIONS.postsToConfirm,
    }))
  })
}

export async function loadHomeSummaryQueues(session: AdminSession): Promise<PreloadedTodoQueues | null> {
  if (!process.env.DATABASE_URL?.trim()) return null
  try {
    const db = await getDb()
    const utcToday = new Date().toISOString().slice(0, 10)
    const [inquiries, facts, posts, releases, dueDeals] = await Promise.all([
      listMerchantInboxInquiries(db, { tenantId: session.tenantId, userId: session.userId }, undefined, 'unreplied').catch(() => null),
      listMerchantFactsSnapshot(db, { tenantId: session.tenantId, userId: session.userId }).catch(() => null),
      loadPendingSocialPostsQueue(session).catch(() => null),
      listSiteReleasesForRollbackFromDb(db, { tenantId: session.tenantId, userId: session.userId }).catch(() => null),
      listOwnDueDealFollowUpsInDb(db, session.tenantId, session.userId, utcToday).catch(() => null),
    ])

    const out: Partial<Record<TodoCategoryKey, readonly FilteredQueueItem[]>> = {}
    let loadedAny = false

    if (inquiries) {
      out.unrepliedInquiries = parseFilteredQueueItemsFromPayload('unrepliedInquiries', inquiries)
      loadedAny = true
    }
    if (facts) {
      out.factsToConfirm = parseFilteredQueueItemsFromPayload('factsToConfirm', facts)
      loadedAny = true
    }
    if (posts) {
      out.postsToConfirm = posts
      loadedAny = true
    }
    if (releases) {
      out.qaFailures = parseFilteredQueueItemsFromPayload('qaFailures', releases)
      loadedAny = true
    }
    if (dueDeals) {
      out.expiring = parseFilteredQueueItemsFromPayload('expiring', dueDeals)
      loadedAny = true
    }

    return loadedAny ? out : null
  } catch {
    return null
  }
}
