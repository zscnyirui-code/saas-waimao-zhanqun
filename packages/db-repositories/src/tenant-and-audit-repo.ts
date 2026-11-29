// 平台开户建档（tenant + user_account + membership）与只增不改 audit_log 仓储实现。

import type { AuditEntry, AuditSink } from '@platform/core'
import type { Db } from '@platform/db'
import { assertNonEmptyText, assertUuidInput, insertAuditLog, isValidUuid } from './helpers.ts'
import type { PgDatabaseRepositories, PgTenantSeedInput } from './types.ts'

const SYSTEM_AUDIT_STAFF_UUID = '00000000-0000-0000-0000-000000000000'

export function createTenantAndAuditRepositories(db: Db): Pick<PgDatabaseRepositories, 'provisionTenantInDb' | 'sqlAuditSink' | 'listTenantAuditLogsFromDb'> {
  const provisionTenantInDb: PgDatabaseRepositories['provisionTenantInDb'] = async (
    input: PgTenantSeedInput & { readonly staffId: string; readonly reason: string },
  ) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const ownerUserId = assertUuidInput(input.ownerUserId, 'ownerUserId')
    const staffId = assertUuidInput(input.staffId, 'staffId')
    const slug = assertNonEmptyText(input.slug, 'slug')
    const legalName = assertNonEmptyText(input.legalName, 'legalName')
    const displayNameZh = assertNonEmptyText(input.displayNameZh, 'displayNameZh')
    const country = assertNonEmptyText(input.country, 'country')
    const industryPack = assertNonEmptyText(input.industryPack, 'industryPack')
    const industryPackVersion = assertNonEmptyText(input.industryPackVersion, 'industryPackVersion')
    const ownerEmail = assertNonEmptyText(input.ownerEmail, 'ownerEmail')
    const ownerDisplayName = assertNonEmptyText(input.ownerDisplayName, 'ownerDisplayName')

    return db.asPlatform({ staffId, reason: input.reason, tenantId }, async (tx) => {
      const tenantRes = await tx.query<{ id: string }>(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [tenantId, slug, legalName, displayNameZh, country, industryPack, industryPackVersion],
      )
      const persistedTenantId = tenantRes.rows[0]?.id ?? tenantId

      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES ($1::uuid, $2, $3)
         ON CONFLICT (id) DO NOTHING`,
        [ownerUserId, ownerEmail, ownerDisplayName],
      )

      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role)
         VALUES ($1::uuid, $2::uuid, 'OWNER')`,
        [persistedTenantId, ownerUserId],
      )

      await insertAuditLog(tx, {
        tenantId: persistedTenantId,
        actor: { type: 'STAFF', id: staffId },
        action: 'tenant.provision',
        targetType: 'TENANT',
        targetId: persistedTenantId,
        metadata: {
          slug,
          country,
          industryPack,
          industryPackVersion,
          ownerUserId,
          reason: input.reason.trim(),
        },
      })

      return { tenantId: persistedTenantId }
    })
  }

  const sqlAuditSink: AuditSink = {
    async record(entry: AuditEntry): Promise<void> {
      if (entry.tenantId !== null && db.roles.includes('app_user')) {
        const tenantId = assertUuidInput(entry.tenantId, 'tenantId')
        const userId = entry.actor.type === 'USER' && isValidUuid(entry.actor.id) ? entry.actor.id.toLowerCase() : null
        await db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
          await insertAuditLog(tx, entry)
        })
        return
      }

      const tenantId = entry.tenantId === null ? null : assertUuidInput(entry.tenantId, 'tenantId')
      const staffId = isValidUuid(entry.actor.id) ? entry.actor.id.toLowerCase() : SYSTEM_AUDIT_STAFF_UUID
      await db.asPlatform({ staffId, reason: `audit:${entry.action}`, tenantId }, async (tx) => {
        await insertAuditLog(tx, entry)
      })
    },
  }

  const listTenantAuditLogsFromDb: PgDatabaseRepositories['listTenantAuditLogsFromDb'] = async (tenantId, userId) => {
    const validTenantId = assertUuidInput(tenantId, 'tenantId')
    const validUserId = userId ? assertUuidInput(userId, 'userId') : null
    return db.asTenant({ tenantId: validTenantId, userId: validUserId, actor: validUserId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const res = await tx.query<{ id: string; action: string; actor_type: string }>(
        `SELECT id, action, actor_type
         FROM audit_log
         ORDER BY created_at DESC, id ASC`,
      )
      return res.rows.map((row) => ({
        id: row.id,
        action: row.action,
        actorType: row.actor_type,
      }))
    })
  }

  return {
    provisionTenantInDb,
    sqlAuditSink,
    listTenantAuditLogsFromDb,
  }
}
