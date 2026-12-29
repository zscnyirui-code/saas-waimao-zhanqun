import { money, toMajorString } from '@platform/core'
import { ticketReference } from '@platform/core/ticket-reference'
import { toMerchantRef } from '@/app/merchant-ref'
import type { OpsFiveQueueKey } from '@/components/queues/queues-tickets-model'
import type { OpsLiveSectionData, OpsOverviewQueueId, OpsOverviewQueueRow, OpsQueuePagePayload } from '@/components/workbench/ops-live-client'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { OPEN_DSAR_SQL } from './open-dsar-sql'
import { kybAwaitingSecondSql } from './ops-kyb-waiting'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

const SYSTEM_STAFF_ID = '00000000-0000-4000-8000-000000000000'

export const DEFAULT_OPS_QUEUE_PAGE_SIZE = 20
export const MAX_OPS_QUEUE_PAGE_SIZE = 100
const MAX_OPS_QUEUE_PAGE = 100_000

const OVERVIEW_TO_PANEL_QUEUE: Record<OpsOverviewQueueId, OpsFiveQueueKey> = {
  kyb: 'kyb_verification',
  'trust-safety': 'abuse_risk',
  'billing-dispute': 'merchant_support',
  'high-risk-payout': 'chargeback_dispute',
  'compliance-dsar': 'privacy_compliance',
}

export function toPanelQueueId(queueId: OpsOverviewQueueId): OpsFiveQueueKey {
  return OVERVIEW_TO_PANEL_QUEUE[queueId]
}

export function parseOpsQueueId(raw: unknown): OpsOverviewQueueId | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().toLowerCase()
  switch (normalized) {
    case 'kyb':
    case 'kyb_verification':
      return 'kyb'
    case 'trust-safety':
    case 'abuse_risk':
      return 'trust-safety'
    case 'billing-dispute':
    case 'merchant_support':
      return 'billing-dispute'
    case 'high-risk-payout':
    case 'chargeback_dispute':
      return 'high-risk-payout'
    case 'compliance-dsar':
    case 'privacy_compliance':
      return 'compliance-dsar'
    default:
      return null
  }
}

export function encodeOpsQueueCursor(tsIso: string, id: string): string {
  return Buffer.from(JSON.stringify({ t: tsIso, id: id.toLowerCase() }), 'utf8').toString('base64url')
}

export function decodeOpsQueueCursor(cursor: string | null | undefined): { readonly tsIso: string; readonly id: string } | null {
  if (!cursor || typeof cursor !== 'string' || !cursor.trim()) return null
  try {
    const raw = Buffer.from(cursor.trim(), 'base64url').toString('utf8')
    const parsed = JSON.parse(raw) as { t?: unknown; id?: unknown }
    if (typeof parsed?.t !== 'string' || typeof parsed?.id !== 'string') return null
    const ms = Date.parse(parsed.t)
    if (!Number.isFinite(ms) || !isValidOpsUuid(parsed.id)) return null
    return { tsIso: new Date(ms).toISOString(), id: parsed.id.toLowerCase() }
  } catch {
    return null
  }
}

export interface ParsedOpsQueueQuery {
  readonly queue: OpsOverviewQueueId
  readonly page: number
  readonly pageSize: number
  readonly cursor: { readonly tsIso: string; readonly id: string } | null
}

function firstString(raw: string | string[] | null | undefined): string | null {
  if (Array.isArray(raw)) return typeof raw[0] === 'string' ? raw[0] : null
  return typeof raw === 'string' ? raw : null
}

function parseStrictPositiveInt(raw: string | null, min: number, max: number): number | null {
  if (raw === null) return null
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const num = Number(trimmed)
  if (!Number.isInteger(num) || num < min || num > max) return null
  return num
}

export function parseOpsQueueQueryInput(
  input: {
    readonly queue?: string | string[] | null
    readonly page?: string | string[] | null
    readonly pageSize?: string | string[] | null
    readonly limit?: string | string[] | null
    readonly cursor?: string | string[] | null
  },
  options?: { readonly defaultQueue?: OpsOverviewQueueId },
): { readonly ok: true; readonly value: ParsedOpsQueueQuery } | { readonly ok: false; readonly reason: string } {
  const rawQueue = firstString(input.queue)
  const queue = rawQueue !== null && rawQueue.trim() !== '' ? parseOpsQueueId(rawQueue) : (options?.defaultQueue ?? null)
  if (!queue) {
    return { ok: false, reason: 'invalid_queue' }
  }

  const rawPage = firstString(input.page)
  const page = rawPage !== null && rawPage.trim() !== '' ? parseStrictPositiveInt(rawPage, 1, MAX_OPS_QUEUE_PAGE) : 1
  if (page === null) {
    return { ok: false, reason: 'invalid_page' }
  }

  const rawPageSize = firstString(input.pageSize) ?? firstString(input.limit)
  const pageSize =
    rawPageSize !== null && rawPageSize.trim() !== '' ? parseStrictPositiveInt(rawPageSize, 1, MAX_OPS_QUEUE_PAGE_SIZE) : DEFAULT_OPS_QUEUE_PAGE_SIZE
  if (pageSize === null) {
    return { ok: false, reason: 'invalid_page_size' }
  }

  const rawCursor = firstString(input.cursor)
  let cursor: { readonly tsIso: string; readonly id: string } | null = null
  if (rawCursor !== null && rawCursor.trim() !== '') {
    cursor = decodeOpsQueueCursor(rawCursor)
    if (!cursor) {
      return { ok: false, reason: 'invalid_cursor' }
    }
  }

  return {
    ok: true,
    value: {
      queue,
      page,
      pageSize,
      cursor,
    },
  }
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString()
  if (typeof val === 'string' && val) {
    const ms = Date.parse(val)
    return Number.isFinite(ms) ? new Date(ms).toISOString() : val
  }
  return new Date().toISOString()
}

function toNullableIso(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null
  if (val instanceof Date) return val.toISOString()
  if (typeof val === 'string') {
    const ms = Date.parse(val)
    return Number.isFinite(ms) ? new Date(ms).toISOString() : val
  }
  return null
}

export async function queryOpsQueuePageFromDb(
  db: OpsDb,
  input: {
    readonly staffId: string
    readonly queue: OpsOverviewQueueId
    readonly page?: number
    readonly pageSize?: number
    readonly cursor?: { readonly tsIso: string; readonly id: string } | null
    readonly qaTenantIds?: readonly string[]
    readonly reason?: string
  },
): Promise<OpsQueuePagePayload> {
  const page = typeof input.page === 'number' && Number.isInteger(input.page) && input.page >= 1 ? Math.min(input.page, MAX_OPS_QUEUE_PAGE) : 1
  const pageSize =
    typeof input.pageSize === 'number' && Number.isInteger(input.pageSize) && input.pageSize >= 1
      ? Math.min(input.pageSize, MAX_OPS_QUEUE_PAGE_SIZE)
      : DEFAULT_OPS_QUEUE_PAGE_SIZE
  const qaIds = input.qaTenantIds ? input.qaTenantIds.map((id) => id.toLowerCase()) : null

  return db.asPlatform({ staffId: input.staffId, reason: input.reason ?? `运营台五队列分页查询:${input.queue}` }, async (tx) => {
    const fetchLimit = pageSize + 1
    const offset = (page - 1) * pageSize

    let totalCount = 0
    let mappedFetched: OpsOverviewQueueRow[] = []

    if (input.queue === 'kyb') {
      const countParams: unknown[] = []
      let tenantFilter = ''
      if (qaIds) {
        countParams.push(qaIds)
        tenantFilter = ` AND tenant_id = ANY($${countParams.length}::uuid[])`
      }
      const countRes = await tx.query<{ total_count: number }>(
        `SELECT count(*)::int AS total_count FROM kyb_case WHERE status IN ('IN_REVIEW', 'NEEDS_INFO')${tenantFilter}`,
        countParams,
      )
      totalCount = Number(countRes.rows[0]?.total_count ?? 0)

      const rowParams: unknown[] = [...countParams]
      let cursorFilter = ''
      let pageClause = ''
      if (input.cursor) {
        rowParams.push(input.cursor.tsIso, input.cursor.id, fetchLimit)
        const tsIdx = rowParams.length - 2
        const idIdx = rowParams.length - 1
        const limIdx = rowParams.length
        cursorFilter = ` AND (coalesce(submitted_at, created_at) > $${tsIdx}::timestamptz OR (coalesce(submitted_at, created_at) = $${tsIdx}::timestamptz AND id > $${idIdx}::uuid))`
        pageClause = `LIMIT $${limIdx}`
      } else {
        rowParams.push(fetchLimit, offset)
        pageClause = `LIMIT $${rowParams.length - 1} OFFSET $${rowParams.length}`
      }

      const rowsRes = await tx.query<Record<string, unknown>>(
        `SELECT id::text AS id,
                coalesce(legal_name, registration_no, 'KYB Case') AS subj,
                status,
                coalesce(submitted_at, created_at) AS ts,
                ${kybAwaitingSecondSql('kyb_case')} AS waiting
           FROM kyb_case
          WHERE status IN ('IN_REVIEW', 'NEEDS_INFO')${tenantFilter}${cursorFilter}
          ORDER BY coalesce(submitted_at, created_at) ASC, id ASC
          ${pageClause}`,
        rowParams,
      )
      mappedFetched = rowsRes.rows.map((r) => {
        const id = String(r.id)
        return {
          id,
          ticketLabel: toMerchantRef(id, 'KYB'),
          href: `/kyb/${id}`,
          subjectLabel: `${String(r.subj)} · ${String(r.status)}`,
          oldestIso: toIso(r.ts),
          ownerLabel: null,
          statusCode: String(r.status ?? ''),
          awaitingSecond: r.waiting === true,
        }
      })
    } else if (input.queue === 'trust-safety') {
      const countParams: unknown[] = []
      let tenantFilter = ''
      if (qaIds) {
        countParams.push(qaIds)
        tenantFilter = ` AND tenant_id = ANY($${countParams.length}::uuid[])`
      }
      const countRes = await tx.query<{ total_count: number }>(
        `SELECT count(*)::int AS total_count FROM abuse_report WHERE status IN ('NEW', 'IN_REVIEW')${tenantFilter}`,
        countParams,
      )
      totalCount = Number(countRes.rows[0]?.total_count ?? 0)

      const rowParams: unknown[] = [...countParams]
      let cursorFilter = ''
      let pageClause = ''
      if (input.cursor) {
        rowParams.push(input.cursor.tsIso, input.cursor.id, fetchLimit)
        const tsIdx = rowParams.length - 2
        const idIdx = rowParams.length - 1
        const limIdx = rowParams.length
        cursorFilter = ` AND (received_at > $${tsIdx}::timestamptz OR (received_at = $${tsIdx}::timestamptz AND id > $${idIdx}::uuid))`
        pageClause = `LIMIT $${limIdx}`
      } else {
        rowParams.push(fetchLimit, offset)
        pageClause = `LIMIT $${rowParams.length - 1} OFFSET $${rowParams.length}`
      }

      const rowsRes = await tx.query<Record<string, unknown>>(
        `SELECT id::text AS id,
                source,
                category,
                target_url,
                assignee_id::text AS assignee_id,
                received_at,
                status
           FROM abuse_report
          WHERE status IN ('NEW', 'IN_REVIEW')${tenantFilter}${cursorFilter}
          ORDER BY received_at ASC, id ASC
          ${pageClause}`,
        rowParams,
      )
      mappedFetched = rowsRes.rows.map((r) => {
        const id = String(r.id)
        return {
          id,
          ticketLabel: `${id.slice(0, 8)} · ${String(r.source ?? 'REPORT')}`,
          href: '/enforcement',
          subjectLabel: `${String(r.category ?? 'OTHER')} · ${String(r.target_url ?? '')}`,
          oldestIso: toIso(r.received_at),
          ownerLabel: typeof r.assignee_id === 'string' && r.assignee_id ? r.assignee_id.slice(0, 8) : null,
          statusCode: String(r.status ?? ''),
        }
      })
    } else if (input.queue === 'billing-dispute') {
      const countParams: unknown[] = []
      let tenantFilter = ''
      if (qaIds) {
        countParams.push(qaIds)
        tenantFilter = ` AND tenant_id = ANY($${countParams.length}::uuid[])`
      }
      const countRes = await tx.query<{ total_count: number }>(
        `SELECT count(*)::int AS total_count FROM ticket WHERE status NOT IN ('RESOLVED', 'CLOSED')${tenantFilter}`,
        countParams,
      )
      totalCount = Number(countRes.rows[0]?.total_count ?? 0)

      const rowParams: unknown[] = [...countParams]
      let cursorFilter = ''
      let pageClause = ''
      if (input.cursor) {
        rowParams.push(input.cursor.tsIso, input.cursor.id, fetchLimit)
        const tsIdx = rowParams.length - 2
        const idIdx = rowParams.length - 1
        const limIdx = rowParams.length
        cursorFilter = ` AND (created_at > $${tsIdx}::timestamptz OR (created_at = $${tsIdx}::timestamptz AND id > $${idIdx}::uuid))`
        pageClause = `LIMIT $${limIdx}`
      } else {
        rowParams.push(fetchLimit, offset)
        pageClause = `LIMIT $${rowParams.length - 1} OFFSET $${rowParams.length}`
      }

      const rowsRes = await tx.query<Record<string, unknown>>(
        `SELECT id::text AS id,
                tenant_id::text AS tenant_id,
                category,
                subject,
                assignee_id::text AS assignee_id,
                created_at,
                status
           FROM ticket
          WHERE status NOT IN ('RESOLVED', 'CLOSED')${tenantFilter}${cursorFilter}
          ORDER BY created_at ASC, id ASC
          ${pageClause}`,
        rowParams,
      )
      mappedFetched = rowsRes.rows.map((r) => {
        const id = String(r.id)
        return {
          id,
          ticketLabel: ticketReference(id),
          href: `/tickets/${id}?tenantId=${String(r.tenant_id)}`,
          subjectLabel: `${String(r.category ?? 'SUPPORT')} · ${String(r.subject ?? '')}`,
          oldestIso: toIso(r.created_at),
          ownerLabel: typeof r.assignee_id === 'string' && r.assignee_id ? r.assignee_id.slice(0, 8) : null,
          statusCode: String(r.status ?? ''),
        }
      })
    } else if (input.queue === 'high-risk-payout') {
      const countParams: unknown[] = []
      let tenantFilter = ''
      if (qaIds) {
        countParams.push(qaIds)
        tenantFilter = ` AND tenant_id = ANY($${countParams.length}::uuid[])`
      }
      const countRes = await tx.query<{ total_count: number }>(
        `SELECT count(*)::int AS total_count FROM dispute WHERE closed_at IS NULL${tenantFilter}`,
        countParams,
      )
      totalCount = Number(countRes.rows[0]?.total_count ?? 0)

      const rowParams: unknown[] = [...countParams]
      let cursorFilter = ''
      let pageClause = ''
      if (input.cursor) {
        rowParams.push(input.cursor.tsIso, input.cursor.id, fetchLimit)
        const tsIdx = rowParams.length - 2
        const idIdx = rowParams.length - 1
        const limIdx = rowParams.length
        cursorFilter = ` AND (opened_at > $${tsIdx}::timestamptz OR (opened_at = $${tsIdx}::timestamptz AND id > $${idIdx}::uuid))`
        pageClause = `LIMIT $${limIdx}`
      } else {
        rowParams.push(fetchLimit, offset)
        pageClause = `LIMIT $${rowParams.length - 1} OFFSET $${rowParams.length}`
      }

      const rowsRes = await tx.query<Record<string, unknown>>(
        `SELECT id::text AS id,
                provider,
                currency,
                amount_minor,
                reason_code,
                opened_at
           FROM dispute
          WHERE closed_at IS NULL${tenantFilter}${cursorFilter}
          ORDER BY opened_at ASC, id ASC
          ${pageClause}`,
        rowParams,
      )
      mappedFetched = rowsRes.rows.map((r) => {
        const id = String(r.id)
        return {
          id,
          ticketLabel: `DSP-${id.slice(0, 8)}`,
          href: '/chargeback-cases',
          subjectLabel: `${String(r.provider ?? 'PSP')} · ${String(r.currency ?? 'USD')} ${toMajorString(money(String(r.amount_minor ?? 0), String(r.currency ?? 'USD')))} (${String(r.reason_code ?? 'DISPUTE')})`,
          oldestIso: toIso(r.opened_at),
          ownerLabel: null,
        }
      })
    } else {
      const countParams: unknown[] = []
      let tenantFilter = ''
      if (qaIds) {
        countParams.push(qaIds)
        tenantFilter = ` AND tenant_id = ANY($${countParams.length}::uuid[])`
      }
      const countRes = await tx.query<{ total_count: number }>(
        `SELECT count(*)::int AS total_count FROM (${OPEN_DSAR_SQL}) open_dsar WHERE true${tenantFilter}`,
        countParams,
      )
      totalCount = Number(countRes.rows[0]?.total_count ?? 0)

      const rowParams: unknown[] = [...countParams]
      let cursorFilter = ''
      let pageClause = ''
      if (input.cursor) {
        rowParams.push(input.cursor.tsIso, input.cursor.id, fetchLimit)
        const tsIdx = rowParams.length - 2
        const idIdx = rowParams.length - 1
        const limIdx = rowParams.length
        cursorFilter = ` AND (received_at > $${tsIdx}::timestamptz OR (received_at = $${tsIdx}::timestamptz AND id > $${idIdx}::uuid))`
        pageClause = `LIMIT $${limIdx}`
      } else {
        rowParams.push(fetchLimit, offset)
        pageClause = `LIMIT $${rowParams.length - 1} OFFSET $${rowParams.length}`
      }

      const rowsRes = await tx.query<Record<string, unknown>>(
        `SELECT id::text AS id,
                request_type,
                jurisdiction,
                status,
                received_at,
                due_at
           FROM (${OPEN_DSAR_SQL}) open_dsar
          WHERE true${tenantFilter}${cursorFilter}
          ORDER BY received_at ASC, id ASC
          ${pageClause}`,
        rowParams,
      )
      mappedFetched = rowsRes.rows.map((r) => {
        const id = String(r.id)
        return {
          id,
          ticketLabel: `DSAR-${id.slice(0, 8)}`,
          href: '/dsar-workflow',
          subjectLabel: `${String(r.request_type ?? 'PRIVACY')} · ${String(r.status ?? 'RECEIVED')}`,
          oldestIso: toIso(r.received_at),
          ownerLabel: null,
          jurisdiction: typeof r.jurisdiction === 'string' && r.jurisdiction.trim() ? r.jurisdiction.trim().toUpperCase() : null,
          statusCode: String(r.status ?? 'RECEIVED'),
          dueIso: toNullableIso(r.due_at),
        }
      })
    }

    const hasMore = mappedFetched.length > pageSize
    const items = hasMore ? mappedFetched.slice(0, pageSize) : mappedFetched
    const lastItem = items[items.length - 1]
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize))
    const hasPrevious = input.cursor ? true : page > 1

    return {
      queue: input.queue,
      panelQueue: toPanelQueueId(input.queue),
      readState: 'verified',
      totalCount,
      page,
      pageSize,
      totalPages,
      hasPrevious,
      hasMore,
      nextCursor: hasMore && lastItem ? encodeOpsQueueCursor(lastItem.oldestIso, lastItem.id) : null,
      items,
    }
  })
}

export async function applyOpsHomeQueuePaginationIfRequested(
  liveData: OpsLiveSectionData | undefined,
  params: {
    readonly queue?: string | string[]
    readonly page?: string | string[]
    readonly pageSize?: string | string[]
    readonly limit?: string | string[]
    readonly cursor?: string | string[]
  },
): Promise<OpsLiveSectionData | undefined> {
  if (!liveData?.connected || !liveData.overviewMetrics || !hasConfiguredOpsDatabase()) {
    return liveData
  }
  const hasExplicitQuery =
    params.queue !== undefined || params.page !== undefined || params.pageSize !== undefined || params.limit !== undefined || params.cursor !== undefined
  if (!hasExplicitQuery) {
    return liveData
  }

  const parsed = parseOpsQueueQueryInput(params, { defaultQueue: 'kyb' })
  if (!parsed.ok) {
    return liveData
  }

  try {
    const db = await getOpsDb()
    const cookieSession = await currentOpsCookieSession()
    let actorStaffId = SYSTEM_STAFF_ID
    let qaTenantIds: readonly string[] | undefined

    if (cookieSession && isValidOpsUuid(cookieSession.staffId)) {
      const verified = await verifyOpsPlatformStaffInDb(db, {
        staffId: cookieSession.staffId,
        email: cookieSession.email,
        reason: `运营台首页五队列分页加载:${parsed.value.queue}`,
      })
      actorStaffId = verified.staffId
      qaTenantIds = cookieSession.qaTenantIds
    } else if (process.env.OPS_OVERVIEW_PUBLIC_AGGREGATES !== '1') {
      return liveData
    }

    const pagePayload = await queryOpsQueuePageFromDb(db, {
      staffId: actorStaffId,
      queue: parsed.value.queue,
      page: parsed.value.page,
      pageSize: parsed.value.pageSize,
      cursor: parsed.value.cursor,
      qaTenantIds,
    })

    return {
      ...liveData,
      overviewMetrics: {
        ...liveData.overviewMetrics,
        queueCounts: {
          ...liveData.overviewMetrics.queueCounts,
          [pagePayload.queue]: pagePayload.totalCount,
        },
        queueRows: {
          ...liveData.overviewMetrics.queueRows,
          [pagePayload.queue]: pagePayload.items,
        },
        queuePagination: pagePayload,
      },
    }
  } catch {
    return liveData
  }
}
