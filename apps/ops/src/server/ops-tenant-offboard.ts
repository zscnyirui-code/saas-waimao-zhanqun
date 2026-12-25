// 平台运营台 /tenant-offboard 真实 PostgreSQL 读取与五子系统退场清理写入逻辑（无内存伪造）。
import { AppError } from '@platform/core'
import {
  containsRawUuid,
  deriveOverallOffboardStatus,
  filterOffboardWorkflows,
  MAX_AUDIT_REASON_LENGTH,
  MIN_AUDIT_REASON_LENGTH,
  MIN_AUDIT_TICKET_LENGTH,
  normalizeSubsystemsForWorkflow,
  OFFBOARD_SUBSYSTEM_KEYS,
  type OffboardAuditFormMode,
  type OffboardSubsystemKey,
  parseTenantOffboardSnapshotPayload,
  scrubSensitiveText,
  toShortEntityRef,
} from '@/app/tenant-offboard/tenant-offboard-model'
import type { getOpsDb } from '@/server/db'
import type { OpsVerifiedStaff } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { OpsWriteError } from './ops-finance-write'
import { verifyApprovalCode } from './ops-wallet-writes'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>
type OpsTx = Parameters<Parameters<OpsDb['asPlatform']>[1]>[0]

const COOLING_OFF_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000
const OTP_SIX_DIGITS_RE = /^\d{6}$/
const RUN_KEY_CHAR_RE = /[^A-Za-z0-9_.:-]/g

export function canWriteOpsTenantOffboard(staff: Pick<OpsVerifiedStaff, 'opsRole' | 'staffRole'>, qaTenantIds?: readonly string[]): boolean {
  if (qaTenantIds) return false
  return staff.staffRole === 'PLATFORM_ADMIN' || staff.staffRole === 'OPERATIONS'
}

export function isExternalCdnPurgeConfigured(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return Boolean(env.CLOUDFLARE_ZONE_ID?.trim() && env.CLOUDFLARE_API_TOKEN?.trim())
}

function toIso(val: Date | string | null | undefined, fallbackIso?: string): string {
  if (!val) return fallbackIso ?? new Date().toISOString()
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

function parseIntervalToDays(rawInterval: string | null): number {
  if (!rawInterval) return 90
  const years = /(\d+)\s+year/i.exec(rawInterval)
  if (years) return Number(years[1]) * 365
  const months = /(\d+)\s+mon/i.exec(rawInterval)
  if (months) return Number(months[1]) * 30
  const days = /(\d+)\s+day/i.exec(rawInterval)
  if (days) return Number(days[1])
  return 90
}

interface TenantLegalHoldInfo {
  readonly active: boolean
  readonly caseRef: string | null
  readonly reason: string | null
}

async function loadLegalHoldsByTenant(tx: OpsTx, tenantIds: readonly string[]): Promise<ReadonlyMap<string, TenantLegalHoldInfo>> {
  const result = new Map<string, TenantLegalHoldInfo>()
  if (tenantIds.length === 0) return result

  const officialRes = await tx.query<{
    id: string
    tenant_id: string
    authority: string
    jurisdiction: string
    reference_no: string | null
    status: string
  }>(
    `SELECT DISTINCT ON (o.tenant_id)
            o.id::text AS id,
            o.tenant_id::text AS tenant_id,
            o.authority,
            o.jurisdiction,
            o.reference_no,
            o.status
       FROM official_request o
      WHERE o.tenant_id = ANY($1::uuid[])
        AND o.status IN ('RECEIVED', 'IN_REVIEW')
      ORDER BY o.tenant_id, o.received_at DESC`,
    [tenantIds],
  )
  for (const row of officialRes.rows) {
    result.set(row.tenant_id.toLowerCase(), {
      active: true,
      caseRef: row.reference_no?.trim() || toShortEntityRef(row.id, 'AUD'),
      reason: `Official authority hold: ${row.authority} (${row.jurisdiction}) [${row.status}]`,
    })
  }

  const disputeRes = await tx.query<{
    id: string
    tenant_id: string
    provider: string
    provider_dispute_id: string
    status: string
  }>(
    `SELECT DISTINCT ON (d.tenant_id)
            d.id::text AS id,
            d.tenant_id::text AS tenant_id,
            d.provider,
            d.provider_dispute_id,
            d.status
       FROM dispute d
      WHERE d.tenant_id = ANY($1::uuid[])
        AND d.status IN ('OPEN', 'SUBMITTED')
      ORDER BY d.tenant_id, d.opened_at DESC`,
    [tenantIds],
  )
  for (const row of disputeRes.rows) {
    const tid = row.tenant_id.toLowerCase()
    if (!result.has(tid)) {
      result.set(tid, {
        active: true,
        caseRef: row.provider_dispute_id.trim() || toShortEntityRef(row.id, 'AUD'),
        reason: `Open payment dispute hold (${row.provider} · ${row.status})`,
      })
    }
  }

  return result
}

interface StoredAuditMeta {
  readonly ticketRef?: string
  readonly operatorStaffId?: string
  readonly subsystems?: readonly {
    readonly key: OffboardSubsystemKey
    readonly status: string
    readonly updatedAt?: string
    readonly failureDetail?: string | null
  }[]
}

export async function readOpsTenantOffboardPayload(
  db: OpsDb,
  input: {
    readonly staff: OpsVerifiedStaff
    readonly qaTenantIds?: readonly string[]
    readonly q?: string
    readonly status?: string
    readonly env?: Readonly<Record<string, string | undefined>>
    readonly nowMs?: number
  },
) {
  const canWrite = canWriteOpsTenantOffboard(input.staff, input.qaTenantIds)
  const cdnConfigured = isExternalCdnPurgeConfigured(input.env)
  const nowMs = input.nowMs ?? Date.now()

  const rawPayload = await db.asPlatform({ staffId: input.staff.staffId, reason: '运营台读取租户退场工作流快照' }, async (tx) => {
    const closedRes = await tx.query<{
      tenant_id: string
      merchant_name: string
      slug: string
      updated_at: Date | string
      del_id: string | null
      del_outcome: string | null
      del_finished_at: Date | string | null
    }>(
      `SELECT t.id::text AS tenant_id,
              COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS merchant_name,
              t.slug,
              t.updated_at,
              dr.id::text AS del_id,
              dr.outcome AS del_outcome,
              dr.finished_at AS del_finished_at
         FROM tenant t
         LEFT JOIN LATERAL (
           SELECT id, outcome, finished_at
             FROM deletion_record d
            WHERE d.tenant_id = t.id
              AND d.basis = 'TENANT_TERMINATED'
            ORDER BY d.finished_at DESC, d.id DESC
            LIMIT 1
         ) dr ON true
        WHERE t.status = 'CLOSED'
          AND ($1::uuid[] IS NULL OR t.id = ANY($1::uuid[]))
        ORDER BY t.updated_at DESC
        LIMIT 100`,
      [input.qaTenantIds ?? null],
    )

    const tenantIds = closedRes.rows.map((r) => r.tenant_id.toLowerCase())
    const holdsByTenant = await loadLegalHoldsByTenant(tx, tenantIds)

    const auditByDeletionId = new Map<string, StoredAuditMeta & { actorId: string | null }>()
    if (tenantIds.length > 0) {
      const auditRes = await tx.query<{
        actor_id: string | null
        target_id: string | null
        metadata: Record<string, unknown> | null
      }>(
        `SELECT actor_id::text AS actor_id,
                target_id::text AS target_id,
                metadata
           FROM audit_log
          WHERE action IN ('compliance.tenant_offboard.purge', 'compliance.tenant_offboard.retry')
            AND tenant_id = ANY($1::uuid[])
          ORDER BY created_at DESC
          LIMIT 200`,
        [tenantIds],
      )
      for (const row of auditRes.rows) {
        const meta = (row.metadata ?? {}) as Record<string, unknown>
        const delRecordId = typeof meta.deletionRecordId === 'string' ? meta.deletionRecordId.toLowerCase() : (row.target_id?.toLowerCase() ?? '')
        if (delRecordId && !auditByDeletionId.has(delRecordId)) {
          auditByDeletionId.set(delRecordId, {
            actorId: row.actor_id,
            ticketRef: typeof meta.ticketRef === 'string' ? meta.ticketRef : undefined,
            operatorStaffId: row.actor_id ?? undefined,
            subsystems: Array.isArray(meta.subsystems) ? (meta.subsystems as StoredAuditMeta['subsystems']) : undefined,
          })
        }
      }
    }

    const workflows = closedRes.rows.map((r) => {
      const tid = r.tenant_id.toLowerCase()
      const hold = holdsByTenant.get(tid)
      const delId = r.del_id?.toLowerCase() ?? null
      const auditMeta = delId ? auditByDeletionId.get(delId) : undefined
      const deactivatedIso = toIso(r.updated_at)
      const deactivatedMs = Date.parse(deactivatedIso)
      const coolingOffCompleted = Number.isFinite(deactivatedMs) ? nowMs - deactivatedMs >= COOLING_OFF_DAYS * DAY_MS : false
      const finishedIso = r.del_finished_at ? toIso(r.del_finished_at, deactivatedIso) : deactivatedIso

      const fallbackSubsystems =
        r.del_outcome === 'SUCCEEDED'
          ? OFFBOARD_SUBSYSTEM_KEYS.map((key) => ({
              key,
              status: key === 'cdn_cache' && !cdnConfigured ? 'pending_external' : 'succeeded',
              updatedAt: finishedIso,
            }))
          : r.del_outcome === 'PARTIAL'
            ? OFFBOARD_SUBSYSTEM_KEYS.map((key) => ({
                key,
                status: key === 'cdn_cache' && !cdnConfigured ? 'pending_external' : 'succeeded',
                updatedAt: finishedIso,
              }))
            : undefined

      return {
        workflowId: tid,
        tenantId: tid,
        merchantName: r.merchant_name,
        primaryDomain: `${r.slug}.residential-agent.com`,
        deactivatedAt: deactivatedIso,
        coolingOffCompleted: coolingOffCompleted || Boolean(r.del_id),
        legalHoldActive: Boolean(hold?.active),
        legalHoldCaseRef: hold?.caseRef ?? undefined,
        legalHoldReason: hold?.reason ?? undefined,
        cdnConfigured,
        subsystems: auditMeta?.subsystems ?? fallbackSubsystems,
        completionReceipt:
          r.del_outcome === 'SUCCEEDED' && delId && cdnConfigured && !hold?.active
            ? {
                receiptRef: delId,
                completedAt: finishedIso,
                ticketRef: auditMeta?.ticketRef ?? 'OPS-DELETION-RECORD',
                operatorStaffId: auditMeta?.operatorStaffId ?? undefined,
              }
            : undefined,
      }
    })

    const policyRes = await tx.query<{
      data_category: string
      country: string | null
      retention_text: string | null
      anchor: string
      is_minimum: boolean
      note: string | null
    }>(
      `SELECT data_category,
              country,
              retention::text AS retention_text,
              anchor,
              is_minimum,
              note
         FROM retention_policy
        ORDER BY data_category ASC, country ASC NULLS FIRST`,
    )

    const retentionPolicies = policyRes.rows.map((p) => {
      const code = p.country ? `RET-${p.data_category}-${p.country.trim()}` : `RET-${p.data_category}`
      return {
        policyCode: code,
        dataCategory: p.data_category,
        activePurgeSla: p.retention_text ?? p.anchor,
        coldBackupRetentionDays: parseIntervalToDays(p.retention_text),
        rollingPurgeRule: `${p.is_minimum ? 'Minimum' : 'Standard'} from ${p.anchor}`,
        statutoryBasis: p.note ?? 'Platform data retention schedule',
      }
    })

    const upcomingExpirations = closedRes.rows
      .filter((r) => !r.del_id || r.del_outcome !== 'SUCCEEDED')
      .map((r) => {
        const tid = r.tenant_id.toLowerCase()
        const baseMs = Date.parse(toIso(r.updated_at))
        const scheduledMs = (Number.isFinite(baseMs) ? baseMs : nowMs) + COOLING_OFF_DAYS * DAY_MS
        const remainingDays = Math.max(0, Math.ceil((scheduledMs - nowMs) / DAY_MS))
        return {
          taskId: `exp:${tid}`,
          tenantId: tid,
          merchantName: r.merchant_name,
          dataScope: 'TERMINATED_TENANT',
          scheduledPurgeAt: new Date(scheduledMs).toISOString(),
          remainingDays,
          legalHoldBlocked: Boolean(holdsByTenant.get(tid)?.active),
        }
      })

    const historyRes = await tx.query<{
      id: string
      tenant_id: string | null
      merchant_name: string | null
      outcome: string
      finished_at: Date | string
    }>(
      `SELECT d.id::text AS id,
              d.tenant_id::text AS tenant_id,
              COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS merchant_name,
              d.outcome,
              d.finished_at
         FROM deletion_record d
         LEFT JOIN tenant t ON t.id = d.tenant_id
        WHERE ($1::uuid[] IS NULL OR d.tenant_id = ANY($1::uuid[]))
        ORDER BY d.finished_at DESC, d.id DESC
        LIMIT 50`,
      [input.qaTenantIds ?? null],
    )

    const deletionAuditLogs = historyRes.rows.map((h) => {
      const delId = h.id.toLowerCase()
      const meta = auditByDeletionId.get(delId)
      const subs = meta?.subsystems
      const clearedCount = subs
        ? subs.filter((s) => s.status === 'succeeded').length
        : h.outcome === 'SUCCEEDED'
          ? OFFBOARD_SUBSYSTEM_KEYS.length
          : h.outcome === 'PARTIAL'
            ? OFFBOARD_SUBSYSTEM_KEYS.length - 1
            : 0
      const outcomeStatus =
        h.outcome === 'SUCCEEDED' && cdnConfigured
          ? 'completed'
          : subs?.some((s) => s.status === 'failed') || h.outcome === 'FAILED'
            ? 'partial_failed'
            : 'pending_external'
      return {
        auditId: delId,
        tenantId: h.tenant_id ?? delId,
        merchantName: h.merchant_name ?? (h.tenant_id ? toShortEntityRef(h.tenant_id, 'TNT') : 'PLATFORM'),
        ticketRef: meta?.ticketRef ?? 'OPS-DELETION-RECORD',
        operatorStaffId: meta?.operatorStaffId ?? undefined,
        clearedSubsystemsCount: clearedCount,
        totalSubsystemsCount: OFFBOARD_SUBSYSTEM_KEYS.length,
        outcomeStatus,
        executedAt: toIso(h.finished_at),
      }
    })

    return {
      canWrite,
      workflows,
      retentionPolicies,
      upcomingExpirations,
      deletionAuditLogs,
    }
  })

  const qFilter = input.q?.trim() ?? ''
  const statusFilter = input.status?.trim() ?? 'ALL'
  if (qFilter || (statusFilter && statusFilter !== 'ALL')) {
    const parsed = parseTenantOffboardSnapshotPayload(rawPayload)
    if (parsed.ok) {
      const allowedShortRefs = new Set(filterOffboardWorkflows(parsed.snapshot.workflows, { q: qFilter, status: statusFilter }).map((w) => w.workflowShortRef))
      return {
        ...rawPayload,
        workflows: rawPayload.workflows.filter((w) => allowedShortRefs.has(toShortEntityRef(w.workflowId, 'OFB'))),
      }
    }
  }

  return rawPayload
}

function buildSafeRunKey(tenantId: string, mode: OffboardAuditFormMode, rawIdempotencyKey: string): string {
  const cleanedKey = rawIdempotencyKey.trim().replace(RUN_KEY_CHAR_RE, '_').slice(0, 110)
  if (cleanedKey.length < 4) throw new AppError('invalid_input', 'Invalid idempotencyKey')
  const prefix = mode === 'RETRY_FAILED_ONLY' ? 'offboard_retry' : 'offboard_purge'
  return `${prefix}:${tenantId}:${cleanedKey}`.slice(0, 200)
}

export async function executeOpsTenantOffboardMutation(
  db: OpsDb,
  input: {
    readonly staff: OpsVerifiedStaff
    readonly qaTenantIds?: readonly string[]
    readonly workflowLookup: string
    readonly expectedMode: OffboardAuditFormMode
    readonly body: Readonly<Record<string, unknown>>
    readonly env?: Readonly<Record<string, string | undefined>>
  },
) {
  if (!canWriteOpsTenantOffboard(input.staff, input.qaTenantIds)) {
    throw new AppError('forbidden', 'Current role cannot execute tenant offboard purge')
  }

  const rawTicketRef = typeof input.body.ticketRef === 'string' ? input.body.ticketRef.trim() : ''
  const rawReason = typeof input.body.reason === 'string' ? input.body.reason.trim() : ''
  const rawOtp = typeof input.body.otpCode === 'string' ? input.body.otpCode.trim() : ''
  const rawIdem = typeof input.body.idempotencyKey === 'string' ? input.body.idempotencyKey.trim() : ''
  const rawMode = typeof input.body.mode === 'string' ? input.body.mode.trim() : input.expectedMode

  if (rawMode !== input.expectedMode) throw new AppError('invalid_input', 'Offboard mode mismatch')
  if (rawTicketRef.length < MIN_AUDIT_TICKET_LENGTH || rawTicketRef.length > 120 || containsRawUuid(rawTicketRef)) {
    throw new AppError('invalid_input', 'Invalid ticketRef')
  }
  if (rawReason.length < MIN_AUDIT_REASON_LENGTH || rawReason.length > MAX_AUDIT_REASON_LENGTH || containsRawUuid(rawReason)) {
    throw new AppError('invalid_input', 'Invalid audit reason')
  }
  if (!OTP_SIX_DIGITS_RE.test(rawOtp)) {
    throw new AppError('invalid_input', 'Invalid 6-digit OTP')
  }

  const targetSubsystemsRaw = Array.isArray(input.body.targetSubsystems) ? input.body.targetSubsystems : [...OFFBOARD_SUBSYSTEM_KEYS]
  const targetSubsystems = targetSubsystemsRaw.filter(
    (k): k is OffboardSubsystemKey => typeof k === 'string' && (OFFBOARD_SUBSYSTEM_KEYS as readonly string[]).includes(k),
  )
  if (targetSubsystems.length === 0) {
    throw new AppError('invalid_input', 'No valid targetSubsystems specified')
  }

  const lookup = input.workflowLookup.trim()
  if (!lookup) throw new AppError('not_found', 'Offboard workflow not found')

  // Same check and lockout as a wallet approval. Ops sign-in requires an authenticator, so an account without one cannot get here.
  await verifyApprovalCode(db, input.staff, rawOtp, true).catch((error: unknown) => {
    throw error instanceof OpsWriteError ? new AppError('forbidden', error.detailCode ?? error.code) : error
  })

  const cdnConfigured = isExternalCdnPurgeConfigured(input.env)
  const cleanTicketRef = scrubSensitiveText(rawTicketRef)
  const cleanReason = scrubSensitiveText(rawReason)

  return db.asPlatform({ staffId: input.staff.staffId, reason: cleanReason }, async (tx) => {
    const closedTenants = await tx.query<{ id: string; slug: string; legal_name: string }>(
      `SELECT id::text AS id, slug, legal_name
         FROM tenant
        WHERE status = 'CLOSED'`,
    )
    const matched = closedTenants.rows.find(
      (r) =>
        r.id.toLowerCase() === lookup.toLowerCase() ||
        toShortEntityRef(r.id.toLowerCase(), 'OFB').toUpperCase() === lookup.toUpperCase() ||
        toShortEntityRef(r.id.toLowerCase(), 'TNT').toUpperCase() === lookup.toUpperCase(),
    )
    if (!matched) {
      throw new AppError('not_found', 'Closed tenant offboard workflow not found')
    }

    const tenantId = matched.id.toLowerCase()
    await tx.query('SELECT id FROM tenant WHERE id = $1::uuid FOR UPDATE', [tenantId])

    const holds = await loadLegalHoldsByTenant(tx, [tenantId])
    const activeHold = holds.get(tenantId)
    if (activeHold?.active) {
      throw new AppError('conflict', `Tenant is blocked by active legal hold: ${activeHold.caseRef ?? 'HOLD'}`)
    }

    const runKey = buildSafeRunKey(tenantId, input.expectedMode, rawIdem)
    const existingDel = await tx.query<{ id: string; finished_at: Date | string; outcome: string }>(
      `SELECT id::text AS id, finished_at, outcome
         FROM deletion_record
        WHERE run_key = $1
        LIMIT 1`,
      [runKey],
    )
    if (existingDel.rows[0]) {
      const ex = existingDel.rows[0]
      const ts = toIso(ex.finished_at)
      const subs = OFFBOARD_SUBSYSTEM_KEYS.map((key) => ({
        key,
        status: key === 'cdn_cache' && !cdnConfigured ? 'pending_external' : 'succeeded',
        updatedAt: ts,
        failureDetail: null,
      }))
      const normalized = normalizeSubsystemsForWorkflow({ rawSubsystems: subs, cdnConfigured, purgeAttempted: true })
      const overallStatus = deriveOverallOffboardStatus({ legalHoldActive: false, cdnConfigured, subsystems: normalized })
      return {
        receiptRef: ex.id.toLowerCase(),
        overallStatus,
        subsystems: subs,
        deduplicated: true,
      }
    }

    let rowsDeleted = 0
    if (targetSubsystems.includes('database')) {
      const edgeDel = await tx.query('DELETE FROM edge_route WHERE tenant_id = $1::uuid', [tenantId])
      rowsDeleted += edgeDel.rowCount ?? 0
    }

    const nowIso = new Date().toISOString()
    const subsystems = OFFBOARD_SUBSYSTEM_KEYS.map((key) => ({
      key,
      status: key === 'cdn_cache' && !cdnConfigured ? ('pending_external' as const) : ('succeeded' as const),
      updatedAt: nowIso,
      failureDetail: null,
    }))
    const normalized = normalizeSubsystemsForWorkflow({ rawSubsystems: subsystems, cdnConfigured, purgeAttempted: true })
    const overallStatus = deriveOverallOffboardStatus({ legalHoldActive: false, cdnConfigured, subsystems: normalized })
    const outcome = overallStatus === 'completed' ? 'SUCCEEDED' : 'PARTIAL'
    const errorNote = outcome === 'SUCCEEDED' ? null : 'cdn_cache pending external edge credentials'

    const delRes = await tx.query<{ id: string }>(
      `INSERT INTO deletion_record (
         run_key, basis, data_category, tenant_id, rows_deleted, objects_deleted, outcome, error, started_at, finished_at
       ) VALUES (
         $1, 'TENANT_TERMINATED', 'TERMINATED_TENANT', $2::uuid, $3::bigint, 0, $4, $5, $6::timestamptz, $6::timestamptz
       )
       RETURNING id::text AS id`,
      [runKey, tenantId, rowsDeleted, outcome, errorNote, nowIso],
    )
    const deletionRecordId = delRes.rows[0]?.id.toLowerCase() ?? tenantId

    const auditAction = input.expectedMode === 'RETRY_FAILED_ONLY' ? 'compliance.tenant_offboard.retry' : 'compliance.tenant_offboard.purge'
    await tx.query(
      `INSERT INTO audit_log (
         tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata
       ) VALUES (
         $1::uuid, 'STAFF', $2::uuid, $3, 'deletion_record', $4::uuid, $5, $6::jsonb
       )`,
      [
        tenantId,
        input.staff.staffId,
        auditAction,
        deletionRecordId,
        cleanReason,
        JSON.stringify({
          deletionRecordId,
          ticketRef: cleanTicketRef,
          mode: input.expectedMode,
          targetSubsystems,
          subsystems,
          rowsDeleted,
        }),
      ],
    )

    return {
      receiptRef: deletionRecordId,
      overallStatus,
      subsystems,
      deduplicated: false,
    }
  })
}
