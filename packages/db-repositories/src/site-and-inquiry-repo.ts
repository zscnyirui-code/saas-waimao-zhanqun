// C1/C6 站点版本审批与唯一 LIVE 发布切换、D1/D2 询盘幂等落库与 RLS 租户隔离列表仓储实现。

import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertNonEmptyText, assertUuidInput, insertAuditLog, mapInquiryRow, type SqlInquiryRow, toJsonbParam } from './helpers.ts'
import type { PgDatabaseRepositories, PgSiteReleaseSummary } from './types.ts'

const INQUIRY_SELECT_COLUMNS = 'id, tenant_id, channel, external_ref, buyer_name, buyer_email, buyer_country, message, status'

// D4-01：仅在新增询盘的同一事务内调用；不回填历史询盘，不覆盖已有联系人的资料或保留期限。
async function linkNewInquiryContact(tx: Tx, tenantId: string, inquiryId: string): Promise<void> {
  const { rows } = await tx.query<{ eligible: boolean }>(
    `WITH eligible AS (
       SELECT i.tenant_id, nullif(btrim(i.buyer_name), '') AS name, lower(i.buyer_email) AS email, i.buyer_country
         FROM public.inquiry i
        WHERE i.tenant_id = $1::uuid AND i.id = $2::uuid AND i.contact_id IS NULL
          AND NOT i.is_test AND i.status <> 'SPAM' AND i.buyer_email IS NOT NULL
          AND ($3::uuid IS NULL OR app_member_can(i.tenant_id, 'inquiry.reply', 'write'))
     ), new_contact AS (
       INSERT INTO public.contact (tenant_id, name, email, country, source)
       SELECT tenant_id, name, email, buyer_country, 'INQUIRY' FROM eligible
       ON CONFLICT (tenant_id, email) DO NOTHING
     )
     SELECT EXISTS (SELECT 1 FROM eligible) AS eligible`,
    [tenantId, inquiryId, tx.userId],
  )
  if (!rows[0]?.eligible) return

  // 单独一条语句取得新的 READ COMMITTED 快照，也能关联并发事务刚刚插入的同租户联系人。
  const link = await tx.query(
    `UPDATE public.inquiry i SET contact_id = c.id
       FROM public.contact c
      WHERE i.tenant_id = $1::uuid AND i.id = $2::uuid AND i.contact_id IS NULL
        AND c.tenant_id = i.tenant_id AND c.email = lower(i.buyer_email)`,
    [tenantId, inquiryId],
  )
  if (link.rowCount !== 1) throw new AppError('internal', 'failed to link the new inquiry contact')
}

const C6_CHECKER_VERSION = 'c6-db-fact-check/1.0'
const STORAGE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/

function normalizeFullSchemaStoragePrefix(tenantId: string, rawPrefix: string): string {
  const requiredPrefix = `releases/${tenantId}/`
  if (!rawPrefix.startsWith(requiredPrefix)) {
    throw new AppError('invalid_input', 'storagePrefix must be under releases/<tenantId>/<segment>/')
  }
  const rest = rawPrefix.slice(requiredPrefix.length)
  const segment = rest.endsWith('/') ? rest.slice(0, -1) : rest
  if (!segment || segment === '.' || segment === '..' || segment.includes('/') || !STORAGE_SEGMENT_RE.test(segment)) {
    throw new AppError('invalid_input', 'storagePrefix must contain a single valid release segment under releases/<tenantId>/')
  }
  return `${requiredPrefix}${segment}/`
}

function isPgInsufficientPrivilege(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; cause?: unknown }
  if (e.code === '42501') return true
  if (e.cause && typeof e.cause === 'object' && (e.cause as { code?: unknown }).code === '42501') return true
  return false
}

type PublishTransactionOutcome =
  | { readonly ok: true; readonly summary: PgSiteReleaseSummary }
  | { readonly ok: false; readonly releaseId: string; readonly qaReportId: string; readonly blockingCount: number }

export function createSiteAndInquiryRepositories(
  db: Db,
): Pick<PgDatabaseRepositories, 'publishSiteReleaseInDb' | 'publishApprovedSiteReleaseInDb' | 'insertInquiryInDb' | 'listTenantInquiriesFromDb'> {
  const publishSiteReleaseInDb: PgDatabaseRepositories['publishSiteReleaseInDb'] = async (input) => {
    const requestedReleaseId = input.releaseId !== undefined ? assertUuidInput(input.releaseId, 'releaseId') : null
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = assertUuidInput(input.userId, 'userId')
    const defaultLocale = assertNonEmptyText(input.defaultLocale, 'defaultLocale')
    const rawStoragePrefix = assertNonEmptyText(input.storagePrefix, 'storagePrefix')
    const locales = [...input.locales]
    const schemaVersion =
      typeof input.specJson.schemaVersion === 'string' && input.specJson.schemaVersion.trim().length > 0 ? input.specJson.schemaVersion.trim() : '1.0'

    let outcome: PublishTransactionOutcome
    try {
      outcome = await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx): Promise<PublishTransactionOutcome> => {
        const fnRes = await tx.query<{ has_fn: boolean }>(`SELECT to_regprocedure('public.c6_member_publish_release(uuid,text)') IS NOT NULL AS has_fn`)

        if (!fnRes.rows[0]?.has_fn) {
          // 0001–0006 基线兼容路径：保持原有前缀与写入逻辑，满足历史锁定基线测试。
          const storagePrefix = rawStoragePrefix
          const siteRes = await tx.query<{ id: string }>(
            `INSERT INTO site (tenant_id, default_locale, locales, status)
             VALUES ($1::uuid, $2, $3::text[], 'DRAFT')
             ON CONFLICT (tenant_id) DO UPDATE
               SET default_locale = EXCLUDED.default_locale,
                   locales = EXCLUDED.locales
             RETURNING id`,
            [tenantId, defaultLocale, locales],
          )
          const siteId = siteRes.rows[0]?.id
          if (!siteId) {
            throw new AppError('internal', 'failed to initialize site record')
          }

          const verRes = await tx.query<{ next_version: number }>(
            `SELECT (coalesce(max(version), 0) + 1)::int AS next_version
             FROM site_spec_version
             WHERE site_id = $1::uuid`,
            [siteId],
          )
          const nextVersion = verRes.rows[0]?.next_version ?? 1

          const specRes = await tx.query<{ id: string }>(
            `INSERT INTO site_spec_version (tenant_id, site_id, version, schema_version, spec, author_type, author_id, status)
             VALUES ($1::uuid, $2::uuid, $3::int, $4, $5::jsonb, 'OWNER', $6::uuid, 'APPROVED')
             RETURNING id`,
            [tenantId, siteId, nextVersion, schemaVersion, toJsonbParam(input.specJson), userId],
          )
          const specVersionId = specRes.rows[0]?.id
          if (!specVersionId) {
            throw new AppError('internal', 'failed to insert approved site_spec_version')
          }

          const readyReleaseRes = requestedReleaseId
            ? await tx.query<{ id: string }>(
                `INSERT INTO site_release (id, tenant_id, site_id, spec_version_id, status, storage_prefix, fact_check, published_by, published_at)
                 VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'READY', $5, $6::jsonb, $7::uuid, now())
                 RETURNING id`,
                [requestedReleaseId, tenantId, siteId, specVersionId, storagePrefix, toJsonbParam(input.factCheckJson), userId],
              )
            : await tx.query<{ id: string }>(
                `INSERT INTO site_release (tenant_id, site_id, spec_version_id, status, storage_prefix, fact_check, published_by, published_at)
                 VALUES ($1::uuid, $2::uuid, $3::uuid, 'READY', $4, $5::jsonb, $6::uuid, now())
                 RETURNING id`,
                [tenantId, siteId, specVersionId, storagePrefix, toJsonbParam(input.factCheckJson), userId],
              )
          const releaseId = readyReleaseRes.rows[0]?.id
          if (!releaseId) {
            throw new AppError('internal', 'failed to create site_release')
          }

          await tx.query(
            `UPDATE site_release
             SET status = 'SUPERSEDED'
             WHERE site_id = $1::uuid AND status = 'LIVE'`,
            [siteId],
          )

          const liveReleaseRes = await tx.query<{
            id: string
            status: PgSiteReleaseSummary['status']
            storage_prefix: string | null
          }>(
            `UPDATE site_release
             SET status = 'LIVE'
             WHERE id = $1::uuid
             RETURNING id, status, storage_prefix`,
            [releaseId],
          )
          const liveRow = liveReleaseRes.rows[0]
          if (!liveRow) {
            throw new AppError('internal', 'failed to promote site_release to LIVE')
          }

          await tx.query(
            `UPDATE site
             SET current_release_id = $2::uuid,
                 status = 'LIVE'
             WHERE id = $1::uuid`,
            [siteId, liveRow.id],
          )

          await insertAuditLog(tx, {
            tenantId,
            actor: { type: 'USER', id: userId },
            action: 'release.publish',
            targetType: 'SITE_RELEASE',
            targetId: liveRow.id,
            metadata: {
              siteId,
              specVersionId,
              version: nextVersion,
              storagePrefix,
            },
          })

          const baselineSummary: PgSiteReleaseSummary = {
            siteId,
            specVersionId,
            releaseId: liveRow.id,
            status: liveRow.status,
            storagePrefix: liveRow.storage_prefix,
          }
          if (input.beforeCommitLive) {
            await input.beforeCommitLive(baselineSummary, tx)
          }

          return {
            ok: true,
            summary: baselineSummary,
          }
        }

        // 全量迁移受控发布路径（1012_c6_member_publish_release.sql）：
        // 先校验前缀再写库，不写 site.status，也不覆盖已有站点 locales。
        const storagePrefix = normalizeFullSchemaStoragePrefix(tenantId, rawStoragePrefix)

        await tx.query(
          `INSERT INTO site (tenant_id, default_locale, locales)
           VALUES ($1::uuid, $2, $3::text[])
           ON CONFLICT (tenant_id) DO NOTHING`,
          [tenantId, defaultLocale, locales],
        )
        const siteRes = await tx.query<{ id: string }>(`SELECT id FROM site WHERE tenant_id = $1::uuid`, [tenantId])
        const siteId = siteRes.rows[0]?.id
        if (!siteId) {
          throw new AppError('internal', 'failed to resolve site record')
        }

        const verRes = await tx.query<{ next_version: number }>(
          `SELECT (coalesce(max(version), 0) + 1)::int AS next_version
           FROM site_spec_version
           WHERE site_id = $1::uuid`,
          [siteId],
        )
        const nextVersion = verRes.rows[0]?.next_version ?? 1

        const specRes = await tx.query<{ id: string }>(
          `INSERT INTO site_spec_version (tenant_id, site_id, version, schema_version, spec, author_type, author_id, status)
           VALUES ($1::uuid, $2::uuid, $3::int, $4, $5::jsonb, 'OWNER', $6::uuid, 'APPROVED')
           RETURNING id`,
          [tenantId, siteId, nextVersion, schemaVersion, toJsonbParam(input.specJson), userId],
        )
        const specVersionId = specRes.rows[0]?.id
        if (!specVersionId) {
          throw new AppError('internal', 'failed to insert approved site_spec_version')
        }

        const buildingReleaseRes = requestedReleaseId
          ? await tx.query<{ id: string }>(
              `INSERT INTO site_release (id, tenant_id, site_id, spec_version_id, status, storage_prefix, fact_check, published_by)
               VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'BUILDING', $5, $6::jsonb, $7::uuid)
               RETURNING id`,
              [requestedReleaseId, tenantId, siteId, specVersionId, storagePrefix, toJsonbParam(input.factCheckJson), userId],
            )
          : await tx.query<{ id: string }>(
              `INSERT INTO site_release (tenant_id, site_id, spec_version_id, status, storage_prefix, fact_check, published_by)
               VALUES ($1::uuid, $2::uuid, $3::uuid, 'BUILDING', $4, $5::jsonb, $6::uuid)
               RETURNING id`,
              [tenantId, siteId, specVersionId, storagePrefix, toJsonbParam(input.factCheckJson), userId],
            )
        const releaseId = buildingReleaseRes.rows[0]?.id
        if (!releaseId) {
          throw new AppError('internal', 'failed to create BUILDING site_release candidate')
        }

        const promoteRes = await tx.query<{
          release_status: PgSiteReleaseSummary['status']
          qa_report_id: string
          qa_status: string
          blocking_count: number
          superseded_release_id: string | null
        }>(
          `SELECT release_status, qa_report_id, qa_status, blocking_count, superseded_release_id
           FROM public.c6_member_publish_release($1::uuid, $2)`,
          [releaseId, C6_CHECKER_VERSION],
        )
        const promoted = promoteRes.rows[0]
        if (!promoted) {
          throw new AppError('internal', 'c6_member_publish_release returned no rows')
        }

        if (promoted.release_status === 'FAILED' || promoted.qa_status !== 'PASSED') {
          // 质检阻断时保留 FAILED 版本与质检报告：正常返回让事务提交，在事务外抛 validation_failed。
          return {
            ok: false,
            releaseId,
            qaReportId: promoted.qa_report_id,
            blockingCount: Number(promoted.blocking_count ?? 0),
          }
        }

        await insertAuditLog(tx, {
          tenantId,
          actor: { type: 'USER', id: userId },
          action: 'release.publish',
          targetType: 'SITE_RELEASE',
          targetId: releaseId,
          metadata: {
            siteId,
            specVersionId,
            version: nextVersion,
            storagePrefix,
            qaReportId: promoted.qa_report_id,
            supersededReleaseId: promoted.superseded_release_id,
          },
        })

        const liveSummary: PgSiteReleaseSummary = {
          siteId,
          specVersionId,
          releaseId,
          status: promoted.release_status,
          storagePrefix,
        }
        if (input.beforeCommitLive) {
          await input.beforeCommitLive(liveSummary, tx)
        }

        return {
          ok: true,
          summary: liveSummary,
        }
      })
    } catch (err) {
      if (isPgInsufficientPrivilege(err)) {
        throw new AppError('forbidden', 'insufficient privilege to publish site release')
      }
      throw err
    }

    if (!outcome.ok) {
      throw new AppError('validation_failed', 'site release blocked by QA findings', {
        releaseId: outcome.releaseId,
        qaReportId: outcome.qaReportId,
        blockingCount: outcome.blockingCount,
      })
    }

    return outcome.summary
  }

  const publishApprovedSiteReleaseInDb: PgDatabaseRepositories['publishApprovedSiteReleaseInDb'] = publishSiteReleaseInDb

  const insertInquiryInDb: PgDatabaseRepositories['insertInquiryInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = input.userId ? assertUuidInput(input.userId, 'userId') : null
    const externalRef = assertNonEmptyText(input.externalRef, 'externalRef')
    const message = assertNonEmptyText(input.message, 'message')

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const insertRes = await tx.query<SqlInquiryRow & { contact_schema_ready: boolean }>(
        `INSERT INTO inquiry (tenant_id, channel, external_ref, buyer_name, buyer_email, buyer_country, message)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, channel, external_ref) DO NOTHING
         RETURNING ${INQUIRY_SELECT_COLUMNS}, pg_catalog.to_regclass('public.contact') IS NOT NULL AS contact_schema_ready`,
        [tenantId, input.channel, externalRef, input.buyerName, input.buyerEmail, input.buyerCountry, message],
      )
      const inserted = insertRes.rows[0]
      if (inserted) {
        // 早期基线库没有 0520 的 contact 表及外键，保持原有入库行为。
        if (inserted.contact_schema_ready) await linkNewInquiryContact(tx, tenantId, inserted.id)
        return {
          inquiry: mapInquiryRow(inserted),
          deduplicated: false,
        }
      }

      const existingRes = await tx.query<SqlInquiryRow>(
        `SELECT ${INQUIRY_SELECT_COLUMNS}
         FROM inquiry
         WHERE tenant_id = $1::uuid
           AND channel = $2
           AND external_ref = $3`,
        [tenantId, input.channel, externalRef],
      )
      const existing = existingRes.rows[0]
      if (!existing) {
        throw new AppError('internal', 'failed to resolve deduplicated inquiry row')
      }

      return {
        inquiry: mapInquiryRow(existing),
        deduplicated: true,
      }
    })
  }

  const listTenantInquiriesFromDb: PgDatabaseRepositories['listTenantInquiriesFromDb'] = async (tenantId, userId) => {
    const validTenantId = assertUuidInput(tenantId, 'tenantId')
    const validUserId = userId ? assertUuidInput(userId, 'userId') : null

    return db.asTenant({ tenantId: validTenantId, userId: validUserId, actor: validUserId ? 'MEMBER' : 'SYSTEM', readOnly: true }, async (tx) => {
      // D1-07：成员不看每日自测，系统仍能核对探针。右表仅一列，0500 起按 is_test=false 匹配；
      // 早期基线没有 is_test，NATURAL JOIN 等价于与这单独一行做 CROSS JOIN，无需探测库版本。
      const visibleRows = validUserId ? 'NATURAL JOIN (VALUES (false)) AS ordinary(is_test)' : ''
      const res = await tx.query<SqlInquiryRow>(
        `SELECT ${INQUIRY_SELECT_COLUMNS}
         FROM inquiry ${visibleRows}
         ORDER BY received_at DESC, created_at DESC, id ASC`,
      )
      return res.rows.map(mapInquiryRow)
    })
  }

  return {
    publishSiteReleaseInDb,
    publishApprovedSiteReleaseInDb,
    insertInquiryInDb,
    listTenantInquiriesFromDb,
  }
}
