// 平台运营台 /tenant-directory SSR 与 /api/ops/tenants(+/overview) 共享真库读取器（纯净 RSC 服务端模块，无 use client）：
// 统一执行平台员工校验、QA 会话角色与 qaTenantIds 租户隔离、TNT- 短码反查、FROZEN 站点状态映射、无损钱包余额聚合与模型白名单脱敏。
import { AppError, isAppError } from '@platform/core'
import {
  parseTenantDirectoryPayload,
  parseTenantOverviewPayload,
  type TenantDirectoryFilterParams,
  type TenantDirectoryItem,
  type TenantOverviewKpis,
} from '@/app/tenant-directory/tenant-directory-model'
import { getOpsDb } from '@/server/db'
import { resolveOpsTenantIdentifierInDb } from '@/server/ops-tenant-short-ref'
import { loadOpsTenantWallets, type OpsTenantWallet } from '@/server/ops-tenant-wallets'
import type { OpsStaffSession } from '@/server/staff-session'
import { listOpsTenantsFromDb, type OpsTenantRecord, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

export interface OpsTenantOverviewRaw {
  readonly totalTenants: number
  readonly pendingQueueCount: number
  readonly failedWorkflowsToday: number
  readonly externalTelemetryRate: null
}

export type OpsTenantWithWallets = OpsTenantRecord & {
  readonly wallets: readonly OpsTenantWallet[]
}

export async function queryOpsTenantOverviewRawFromDb(
  db: OpsDb,
  input: {
    readonly staffId: string
    readonly qaTenantIds?: readonly string[]
    readonly reason?: string
  },
): Promise<OpsTenantOverviewRaw> {
  const scopedIds = input.qaTenantIds ?? null
  return db.asPlatform({ staffId: input.staffId, reason: input.reason ?? '运营台租户目录 KPI 统计' }, async (tx) => {
    const tenantCountRes = await tx.query<{ c: number }>('SELECT count(*)::int AS c FROM tenant WHERE ($1::uuid[] IS NULL OR id = ANY($1::uuid[]))', [
      scopedIds,
    ])
    const kybPendingRes = await tx.query<{ c: number }>(
      "SELECT count(*)::int AS c FROM kyb_case WHERE status IN ('IN_REVIEW', 'NEEDS_INFO') AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))",
      [scopedIds],
    )
    const reportPendingRes = await tx.query<{ c: number }>(
      "SELECT count(*)::int AS c FROM abuse_report WHERE status IN ('NEW', 'IN_REVIEW') AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))",
      [scopedIds],
    )
    const workflowFailedRes = await tx.query<{ c: number }>(
      "SELECT count(*)::int AS c FROM workflow_run WHERE status = 'FAILED' AND started_at >= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))",
      [scopedIds],
    )

    return {
      totalTenants: Number(tenantCountRes.rows[0]?.c ?? 0),
      pendingQueueCount: Number(kybPendingRes.rows[0]?.c ?? 0) + Number(reportPendingRes.rows[0]?.c ?? 0),
      failedWorkflowsToday: Number(workflowFailedRes.rows[0]?.c ?? 0),
      externalTelemetryRate: null,
    }
  })
}

export async function queryOpsTenantDirectoryRawFromDb(
  db: OpsDb,
  input: {
    readonly staffId: string
    readonly qaTenantIds?: readonly string[]
    readonly search?: string
    readonly status?: string
    readonly siteStatus?: string
    readonly trustLevel?: string
    readonly limit?: number
  },
): Promise<readonly OpsTenantWithWallets[]> {
  // the merchant reads the same code as TNT- (sign-up) or WSP- (verification page)
  const rawSearch = (input.search ?? '').trim().replace(/^(?:WSP|WS|ORG)-(?=[A-Z0-9]{6}$)/i, 'TNT-')
  let scopedTenantIds = input.qaTenantIds
  let effectiveSearch: string | undefined = rawSearch || undefined

  if (/^TNT-[A-Z0-9-]{4,20}$/i.test(rawSearch)) {
    try {
      const resolvedUuid = await resolveOpsTenantIdentifierInDb(db, {
        staffId: input.staffId,
        rawIdentifier: rawSearch,
        reason: '运营台租户目录按脱敏短码检索',
        qaTenantIds: input.qaTenantIds,
      })
      scopedTenantIds = [resolvedUuid]
      effectiveSearch = undefined
    } catch (err) {
      if (isAppError(err) && err.code === 'not_found') {
        return []
      }
      throw err
    }
  }

  // The directory's "Site frozen" choice is a site state, not an account state
  const normalizedStatus = input.status?.trim().toUpperCase()
  const frozen = normalizedStatus === 'FROZEN'
  const tenants = await listOpsTenantsFromDb(db, {
    staffId: input.staffId,
    tenantIds: scopedTenantIds,
    search: effectiveSearch,
    status: frozen ? undefined : input.status,
    siteStatus: frozen ? 'FROZEN' : input.siteStatus,
    trustLevel: input.trustLevel,
    limit: input.limit,
  })

  if (tenants.length === 0) {
    return []
  }

  const wallets = await db.asPlatform({ staffId: input.staffId, reason: '运营台租户目录读取钱包余额' }, (tx) =>
    loadOpsTenantWallets(
      tx,
      tenants.map((t) => t.tenantId),
    ),
  )

  return tenants.map((t) => {
    const wallet = wallets.get(t.tenantId)
    return { ...t, wallets: wallet ? [wallet] : [] }
  })
}

export async function loadOpsTenantDirectorySsrSnapshot(input: { readonly session: OpsStaffSession; readonly filters: TenantDirectoryFilterParams }): Promise<{
  readonly overview: TenantOverviewKpis
  readonly tenants: readonly TenantDirectoryItem[]
}> {
  const db = await getOpsDb()
  const staff = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.session.staffId,
    email: input.session.email,
    reason: '运营台服务端加载租户目录与顶部聚合指标',
  })
  if (input.session.qaTenantIds && staff.staffRole !== 'REVIEWER' && staff.staffRole !== 'SUPPORT') {
    throw new AppError('forbidden', 'QA read-only session requires REVIEWER or SUPPORT role')
  }

  const [rawOverview, rawTenants] = await Promise.all([
    queryOpsTenantOverviewRawFromDb(db, {
      staffId: staff.staffId,
      qaTenantIds: input.session.qaTenantIds,
    }),
    queryOpsTenantDirectoryRawFromDb(db, {
      staffId: staff.staffId,
      qaTenantIds: input.session.qaTenantIds,
      search: input.filters.q || undefined,
      status: input.filters.status && input.filters.status !== 'ALL' ? input.filters.status : undefined,
      trustLevel: input.filters.tier && input.filters.tier !== 'ALL' ? input.filters.tier : undefined,
    }),
  ])

  const parsedDirectory = parseTenantDirectoryPayload({ tenants: rawTenants })
  if (!parsedDirectory.ok) {
    throw new AppError('external_unavailable', 'Failed to parse tenant directory payload')
  }

  return {
    overview: parseTenantOverviewPayload(rawOverview),
    tenants: parsedDirectory.tenants,
  }
}
