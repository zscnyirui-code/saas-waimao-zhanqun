// B6-13 / B6-15：商户在只读事务中读取本租户已锁定（pinned）行业包版本的社媒内容支柱（content_pillars）。
// 严格绑定当前会话租户自身的 (tenant.industry_pack, tenant.industry_pack_version)，不接受调用方传入包代码或版本号，
// 确保平台发布新版本或退役旧版本后，已锁定旧版本的租户仍精确读取其锁定版本的内容支柱且无任何写入副作用。

import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface MerchantMemberIdentity {
  readonly tenantId: string
  readonly userId: string
}

export interface MerchantPinnedContentPillar {
  readonly code: string
  readonly labels: Readonly<Record<string, string>>
}

export interface MerchantPinnedContentPillarsResult {
  readonly tenantId: string
  readonly packCode: string
  readonly packVersion: string
  readonly packVersionStatus: 'PUBLISHED' | 'RETIRED'
  readonly contentPillars: readonly MerchantPinnedContentPillar[] | null
}

interface SqlPinnedContentPillarsRow {
  readonly tenant_id: string
  readonly tenant_status: string
  readonly pack_code: string | null
  readonly pack_version: string | null
  readonly pack_version_status: string | null
  readonly content_pillars: unknown
}

function assertMemberReadTx(tx: Tx): { tenantId: string; userId: string } {
  if (tx.role !== 'app_user' || !tx.tenantId || !tx.userId) {
    throw new AppError('forbidden', '读取锁定版本内容支柱需要已认证的成员事务')
  }
  return {
    tenantId: assertUuidInput(tx.tenantId, 'tx.tenantId'),
    userId: assertUuidInput(tx.userId, 'tx.userId'),
  }
}

function parseContentPillars(raw: unknown): readonly MerchantPinnedContentPillar[] | null {
  if (raw === null || raw === undefined) {
    return null
  }
  if (!Array.isArray(raw)) {
    throw new AppError('conflict', '行业包内容支柱数据格式无效')
  }
  const parsed: MerchantPinnedContentPillar[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new AppError('conflict', '行业包内容支柱条目格式无效')
    }
    const record = item as Record<string, unknown>
    const code = record.code
    const labelsRaw = record.labels
    if (typeof code !== 'string' || code.trim().length === 0) {
      throw new AppError('conflict', '行业包内容支柱缺少有效 code')
    }
    if (!labelsRaw || typeof labelsRaw !== 'object' || Array.isArray(labelsRaw)) {
      throw new AppError('conflict', '行业包内容支柱缺少有效 labels')
    }
    const labels: Record<string, string> = {}
    for (const [locale, value] of Object.entries(labelsRaw as Record<string, unknown>)) {
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw new AppError('conflict', '行业包内容支柱 labels 存在无效文案')
      }
      labels[locale] = value
    }
    parsed.push({ code, labels })
  }
  return parsed
}

/**
 * 在调用方已有的只读 MEMBER 事务内，按当前会话租户锁定的行业包版本读取 content_pillars。
 * - 拒绝非 MEMBER 事务、跨租户上下文、暂停/关闭租户以及缺少 fact.manage read 权限的成员。
 * - 尚未绑定行业包版本的 ONBOARDING 租户返回 not_found。
 * - 已发布（PUBLISHED）或已退役（RETIRED）的锁定版本均可照常读取；草稿或缺失版本 fail-closed 返回 conflict。
 */
export async function readMerchantPinnedContentPillarsInTx(tx: Tx): Promise<MerchantPinnedContentPillarsResult> {
  const { tenantId } = assertMemberReadTx(tx)

  const { rows } = await tx.query<SqlPinnedContentPillarsRow>(
    `SELECT t.id AS tenant_id,
            t.status AS tenant_status,
            t.industry_pack AS pack_code,
            t.industry_pack_version AS pack_version,
            pv.status AS pack_version_status,
            pv.content_pillars AS content_pillars
       FROM tenant t
       LEFT JOIN pack_version pv
              ON pv.pack_code = t.industry_pack
             AND pv.version = t.industry_pack_version
      WHERE t.id = $1::uuid
        AND t.id = app_tenant_id()
        AND app_initiator() = 'MEMBER'
        AND app_member_role(t.id, app_user_id()) IS NOT NULL
        AND t.status IN ('ONBOARDING', 'ACTIVE')
        AND app_member_can(t.id, 'fact.manage', 'read')`,
    [tenantId],
  )

  const row = rows[0]
  if (!row) {
    throw new AppError('forbidden', '无权读取当前租户锁定行业包内容支柱')
  }
  if (!row.pack_code || !row.pack_version) {
    throw new AppError('not_found', '当前租户尚未锁定行业包版本')
  }
  if (row.pack_version_status !== 'PUBLISHED' && row.pack_version_status !== 'RETIRED') {
    throw new AppError('conflict', '当前租户锁定的行业包版本不可用')
  }

  return {
    tenantId: row.tenant_id,
    packCode: row.pack_code,
    packVersion: row.pack_version,
    packVersionStatus: row.pack_version_status,
    contentPillars: parseContentPillars(row.content_pillars),
  }
}

/**
 * 以只读 MEMBER 事务读取当前会话租户已锁定行业包版本的内容支柱。
 */
export async function getMerchantPinnedContentPillars(db: Db, member: MerchantMemberIdentity): Promise<MerchantPinnedContentPillarsResult> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, (tx) => readMerchantPinnedContentPillarsInTx(tx))
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', '无权读取当前租户锁定行业包内容支柱')
    }
    throw error
  }
}
