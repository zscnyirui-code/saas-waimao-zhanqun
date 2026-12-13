// PKG-34 子模块 1：协议签署（legal_acceptance）、企业档案与素材品牌（company_profile / asset / brand）、
// 产品目录与多语术语（product_category / product / product_asset / glossary_term）、站点域名与发信 DNS（site / site_domain / mail_dns_setup）。

import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import type { ExtendedPgRepositories, PgAssetRow, PgProductRow, PgSiteDomainRow } from './extended-sql-repos.ts'
import { assertNonEmptyText, assertUuidInput, toJsonbParam } from './helpers.ts'

type CatalogAndSiteSlice = Pick<
  ExtendedPgRepositories,
  | 'recordLegalAcceptanceInDb'
  | 'listLegalAcceptancesFromDb'
  | 'upsertCompanyProfileInDb'
  | 'insertAssetInDb'
  | 'upsertBrandInDb'
  | 'insertCategoryInDb'
  | 'upsertProductInDb'
  | 'bindProductAssetInDb'
  | 'listTenantProductsFromDb'
  | 'upsertGlossaryTermInDb'
  | 'listGlossaryTermsFromDb'
  | 'ensureSiteRowInDb'
  | 'bindSiteDomainInDb'
  | 'upsertMailDnsSetupInDb'
>

interface SqlAssetRow {
  readonly id: string
  readonly tenant_id: string
  readonly kind: PgAssetRow['kind']
  readonly origin: PgAssetRow['origin']
  readonly storage_key: string
  readonly sha256: string
  readonly is_factual_depiction: boolean
  readonly ai_model: string | null
}

interface SqlCategoryRow {
  readonly id: string
  readonly tenant_id: string
  readonly parent_id: string | null
  readonly name_zh: string
  readonly slug: string
  readonly sort_order: number | string
}

interface SqlProductRow {
  readonly id: string
  readonly tenant_id: string
  readonly category_id: string | null
  readonly sku: string | null
  readonly model_no: string | null
  readonly name_zh: string
  readonly slug: string
  readonly status: PgProductRow['status']
}

interface SqlSiteDomainRow {
  readonly id: string
  readonly tenant_id: string
  readonly site_id: string
  readonly hostname: string
  readonly is_primary: boolean
  readonly status: PgSiteDomainRow['status']
}

// 0001–0006 基线与 0360 之后的库共用中文源词入口。每次按当前事务所见的表结构选择，
// 避免迁移后仍沿用旧缓存；不是通过捕获写入失败来降级。SQL 标识符只从下列常量取值。
async function glossarySourceColumn(tx: Tx): Promise<'source_zh' | 'source_term'> {
  const { rows } = await tx.query<{ name: string }>(
    `SELECT attname::text AS name FROM pg_catalog.pg_attribute
     WHERE attrelid = 'glossary_term'::regclass AND attnum > 0 AND NOT attisdropped
       AND attname IN ('source_zh', 'source_term', 'source_locale')`,
  )
  const names = new Set(rows.map((row) => row.name))
  if (names.size === 1 && names.has('source_zh')) return 'source_zh'
  if (names.size === 2 && names.has('source_term') && names.has('source_locale')) return 'source_term'
  throw new AppError('internal', 'unrecognized glossary_term source columns')
}

function mapProductRow(row: SqlProductRow): PgProductRow {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    categoryId: row.category_id,
    sku: row.sku,
    modelNo: row.model_no,
    nameZh: row.name_zh,
    slug: row.slug,
    status: row.status,
  }
}

export function createExtendedCatalogAndSiteRepositories(db: Db): CatalogAndSiteSlice {
  const recordLegalAcceptanceInDb: ExtendedPgRepositories['recordLegalAcceptanceInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = assertUuidInput(input.userId, 'userId')
    const docVersion = assertNonEmptyText(input.docVersion, 'docVersion')

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const insertRes = await tx.query<{ id: string; doc_type: string; doc_version: string }>(
        `INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by)
         VALUES ($1::uuid, $2, $3, $4::uuid)
         ON CONFLICT (tenant_id, doc_type, doc_version) DO NOTHING
         RETURNING id, doc_type, doc_version`,
        [tenantId, input.docType, docVersion, userId],
      )
      const inserted = insertRes.rows[0]
      if (inserted) {
        return {
          id: inserted.id,
          docType: inserted.doc_type,
          docVersion: inserted.doc_version,
        }
      }

      const existingRes = await tx.query<{ id: string; doc_type: string; doc_version: string }>(
        `SELECT id, doc_type, doc_version
         FROM legal_acceptance
         WHERE tenant_id = $1::uuid AND doc_type = $2 AND doc_version = $3`,
        [tenantId, input.docType, docVersion],
      )
      const existing = existingRes.rows[0]
      if (!existing) {
        throw new AppError('internal', 'failed to resolve legal_acceptance row')
      }
      return {
        id: existing.id,
        docType: existing.doc_type,
        docVersion: existing.doc_version,
      }
    })
  }

  const listLegalAcceptancesFromDb: ExtendedPgRepositories['listLegalAcceptancesFromDb'] = async (tenantId, userId) => {
    const validTenantId = assertUuidInput(tenantId, 'tenantId')
    const validUserId = userId ? assertUuidInput(userId, 'userId') : null

    return db.asTenant({ tenantId: validTenantId, userId: validUserId, actor: validUserId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const res = await tx.query<{ doc_type: string; doc_version: string; accepted_by: string }>(
        `SELECT doc_type, doc_version, accepted_by
         FROM legal_acceptance
         ORDER BY accepted_at ASC, id ASC`,
      )
      return res.rows.map((row) => ({
        docType: row.doc_type,
        docVersion: row.doc_version,
        acceptedBy: row.accepted_by,
      }))
    })
  }

  const upsertCompanyProfileInDb: ExtendedPgRepositories['upsertCompanyProfileInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = input.userId ? assertUuidInput(input.userId, 'userId') : null
    const businessModels = [...input.businessModels]
    const targetMarkets = [...input.targetMarkets]

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const res = await tx.query<{
        tenant_id: string
        business_models: string[]
        target_markets: string[]
        intro_zh: string | null
      }>(
        `INSERT INTO company_profile (tenant_id, business_models, target_markets, intro_zh, updated_at)
         VALUES ($1::uuid, $2::text[], $3::text[], $4, now())
         ON CONFLICT (tenant_id) DO UPDATE
           SET business_models = EXCLUDED.business_models,
               target_markets = EXCLUDED.target_markets,
               intro_zh = EXCLUDED.intro_zh,
               updated_at = now()
         RETURNING tenant_id, business_models, target_markets, intro_zh`,
        [tenantId, businessModels, targetMarkets, input.introZh],
      )
      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to upsert company_profile')
      }
      return {
        tenantId: row.tenant_id,
        businessModels: row.business_models,
        targetMarkets: row.target_markets,
        introZh: row.intro_zh,
      }
    })
  }

  const insertAssetInDb: ExtendedPgRepositories['insertAssetInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = input.userId ? assertUuidInput(input.userId, 'userId') : null
    const storageKey = assertNonEmptyText(input.storageKey, 'storageKey')
    const mimeType = assertNonEmptyText(input.mimeType, 'mimeType')
    const sha256 = assertNonEmptyText(input.sha256, 'sha256')
    const isFactualDepiction = input.isFactualDepiction ?? false
    const aiModel = input.aiModel ?? null

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const res = await tx.query<SqlAssetRow>(
        `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, is_factual_depiction, ai_model)
         VALUES ($1::uuid, $2, $3, $4, $5, $6::bigint, $7, $8::boolean, $9)
         RETURNING id, tenant_id, kind, origin, storage_key, trim(sha256) AS sha256, is_factual_depiction, ai_model`,
        [tenantId, input.kind, input.origin, storageKey, mimeType, input.sizeBytes, sha256, isFactualDepiction, aiModel],
      )
      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to insert asset')
      }
      return {
        id: row.id,
        tenantId: row.tenant_id,
        kind: row.kind,
        origin: row.origin,
        storageKey: row.storage_key,
        sha256: row.sha256,
        isFactualDepiction: row.is_factual_depiction,
        aiModel: row.ai_model,
      }
    })
  }

  const upsertBrandInDb: ExtendedPgRepositories['upsertBrandInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = input.userId ? assertUuidInput(input.userId, 'userId') : null
    const logoAssetId = input.logoAssetId === null ? null : assertUuidInput(input.logoAssetId, 'logoAssetId')

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      if (logoAssetId !== null) {
        const { rows } = await tx.query<{ kind: PgAssetRow['kind'] }>('SELECT kind FROM asset WHERE tenant_id = $1::uuid AND id = $2::uuid FOR SHARE', [
          tenantId,
          logoAssetId,
        ])
        // Missing and foreign-tenant references still fail the existing composite foreign key.
        const logo = rows[0]
        if (logo && logo.kind !== 'IMAGE') throw new AppError('invalid_input', 'brand logo asset must be an image')
      }
      const res = await tx.query<{ tenant_id: string; logo_asset_id: string | null; tone: string }>(
        `INSERT INTO brand (tenant_id, logo_asset_id, design_tokens, tone, updated_at)
         VALUES ($1::uuid, $2::uuid, $3::jsonb, $4, now())
         ON CONFLICT (tenant_id) DO UPDATE
           SET logo_asset_id = EXCLUDED.logo_asset_id,
               design_tokens = EXCLUDED.design_tokens,
               tone = EXCLUDED.tone,
               updated_at = now()
         RETURNING tenant_id, logo_asset_id, tone`,
        [tenantId, logoAssetId, toJsonbParam(input.designTokens), input.tone],
      )
      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to upsert brand')
      }
      return {
        tenantId: row.tenant_id,
        logoAssetId: row.logo_asset_id,
        tone: row.tone,
      }
    })
  }

  const insertCategoryInDb: ExtendedPgRepositories['insertCategoryInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = input.userId ? assertUuidInput(input.userId, 'userId') : null
    const parentId = input.parentId === undefined || input.parentId === null ? null : assertUuidInput(input.parentId, 'parentId')
    const nameZh = assertNonEmptyText(input.nameZh, 'nameZh')
    const slug = assertNonEmptyText(input.slug, 'slug')
    const sortOrder = input.sortOrder ?? 0

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const res = await tx.query<SqlCategoryRow>(
        `INSERT INTO product_category (tenant_id, parent_id, name_zh, slug, sort_order)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5::int)
         ON CONFLICT (tenant_id, slug) DO UPDATE
           SET parent_id = EXCLUDED.parent_id,
               name_zh = EXCLUDED.name_zh,
               sort_order = EXCLUDED.sort_order
         RETURNING id, tenant_id, parent_id, name_zh, slug, sort_order`,
        [tenantId, parentId, nameZh, slug, sortOrder],
      )
      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to insert product_category')
      }
      return {
        id: row.id,
        tenantId: row.tenant_id,
        parentId: row.parent_id,
        nameZh: row.name_zh,
        slug: row.slug,
        sortOrder: Number(row.sort_order),
      }
    })
  }

  const upsertProductInDb: ExtendedPgRepositories['upsertProductInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = input.userId ? assertUuidInput(input.userId, 'userId') : null
    const categoryId = input.categoryId === undefined || input.categoryId === null ? null : assertUuidInput(input.categoryId, 'categoryId')
    const sku = input.sku ?? null
    const modelNo = input.modelNo ?? null
    const nameZh = assertNonEmptyText(input.nameZh, 'nameZh')
    const slug = assertNonEmptyText(input.slug, 'slug')
    const status = input.status ?? 'DRAFT'

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const res = await tx.query<SqlProductRow>(
        `INSERT INTO product (tenant_id, category_id, sku, model_no, name_zh, slug, status, updated_at)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, now())
         ON CONFLICT (tenant_id, slug) DO UPDATE
           SET category_id = EXCLUDED.category_id,
               sku = EXCLUDED.sku,
               model_no = EXCLUDED.model_no,
               name_zh = EXCLUDED.name_zh,
               status = EXCLUDED.status,
               updated_at = now()
         RETURNING id, tenant_id, category_id, sku, model_no, name_zh, slug, status`,
        [tenantId, categoryId, sku, modelNo, nameZh, slug, status],
      )
      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to upsert product')
      }
      return mapProductRow(row)
    })
  }

  const bindProductAssetInDb: ExtendedPgRepositories['bindProductAssetInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = input.userId ? assertUuidInput(input.userId, 'userId') : null
    const productId = assertUuidInput(input.productId, 'productId')
    const assetId = assertUuidInput(input.assetId, 'assetId')

    await db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      await tx.query(
        `INSERT INTO product_asset (tenant_id, product_id, asset_id, role)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4)
         ON CONFLICT (product_id, asset_id) DO UPDATE
           SET role = EXCLUDED.role`,
        [tenantId, productId, assetId, input.role],
      )
    })
  }

  const listTenantProductsFromDb: ExtendedPgRepositories['listTenantProductsFromDb'] = async (tenantId, userId) => {
    const validTenantId = assertUuidInput(tenantId, 'tenantId')
    const validUserId = userId ? assertUuidInput(userId, 'userId') : null

    return db.asTenant({ tenantId: validTenantId, userId: validUserId, actor: validUserId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const res = await tx.query<SqlProductRow>(
        `SELECT id, tenant_id, category_id, sku, model_no, name_zh, slug, status
         FROM product
         ORDER BY sort_order ASC, created_at ASC, id ASC`,
      )
      return res.rows.map(mapProductRow)
    })
  }

  const upsertGlossaryTermInDb: ExtendedPgRepositories['upsertGlossaryTermInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = input.userId ? assertUuidInput(input.userId, 'userId') : null
    const sourceZh = assertNonEmptyText(input.sourceZh, 'sourceZh')
    const locale = assertNonEmptyText(input.locale, 'locale')
    const target = assertNonEmptyText(input.target, 'target')
    const note = input.note ?? null

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const source = await glossarySourceColumn(tx)
      const key = source === 'source_term' ? 'source_locale, source_term' : 'source_zh'
      const values = source === 'source_term' ? "'zh-CN', $2" : '$2'
      const res = await tx.query<{ id: string; sourceZh: string; locale: string; target: string }>(
        `INSERT INTO glossary_term (tenant_id, ${key}, locale, target, note)
         VALUES ($1::uuid, ${values}, $3, $4, $5)
         ON CONFLICT (tenant_id, ${key}, locale) DO UPDATE
           SET target = EXCLUDED.target,
               note = EXCLUDED.note
         RETURNING id, ${source} AS "sourceZh", locale, target`,
        [tenantId, sourceZh, locale, target, note],
      )
      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to upsert glossary_term')
      }
      return row
    })
  }

  const listGlossaryTermsFromDb: ExtendedPgRepositories['listGlossaryTermsFromDb'] = async (tenantId, locale, userId) => {
    const validTenantId = assertUuidInput(tenantId, 'tenantId')
    const validUserId = userId ? assertUuidInput(userId, 'userId') : null

    return db.asTenant({ tenantId: validTenantId, userId: validUserId, actor: validUserId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const source = await glossarySourceColumn(tx)
      const chineseSourceOnly = source === 'source_term' ? "AND source_locale = 'zh-CN'" : ''
      const res = await tx.query<{ sourceZh: string; locale: string; target: string }>(
        `SELECT ${source} AS "sourceZh", locale, target
         FROM glossary_term
         WHERE ($1::text IS NULL OR locale = $1) ${chineseSourceOnly}
         ORDER BY ${source} ASC, locale ASC, id ASC`,
        [locale ?? null],
      )
      return res.rows
    })
  }

  const ensureSiteRowInDb: ExtendedPgRepositories['ensureSiteRowInDb'] = async (tenantId, defaultLocale) => {
    const validTenantId = assertUuidInput(tenantId, 'tenantId')
    const resolvedLocale = defaultLocale !== undefined ? assertNonEmptyText(defaultLocale, 'defaultLocale') : 'en'

    return db.asTenant({ tenantId: validTenantId, userId: null, actor: 'SYSTEM' }, async (tx) => {
      // 0400：站点状态由平台维护。新站点沿用数据库默认的 DRAFT。
      const insertRes = await tx.query<{ id: string }>(
        `INSERT INTO site (tenant_id, default_locale, locales)
         VALUES ($1::uuid, $2, $3::text[])
         ON CONFLICT (tenant_id) DO NOTHING
         RETURNING id`,
        [validTenantId, resolvedLocale, [resolvedLocale]],
      )
      const inserted = insertRes.rows[0]
      if (inserted) {
        return { siteId: inserted.id }
      }

      const existingRes = await tx.query<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1::uuid', [validTenantId])
      const existing = existingRes.rows[0]
      if (!existing) {
        throw new AppError('internal', 'failed to resolve site row')
      }
      return { siteId: existing.id }
    })
  }

  const bindSiteDomainInDb: ExtendedPgRepositories['bindSiteDomainInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const siteId = assertUuidInput(input.siteId, 'siteId')
    const hostname = assertNonEmptyText(input.hostname, 'hostname')
    const status = input.status ?? 'PENDING_DNS'

    return db.asTenant({ tenantId, userId: null, actor: 'SYSTEM' }, async (tx) => {
      // R-061：先锁租户以稳定当前信任等级与域名额度，再锁本租户的目标站点。
      const tenant = await tx.query<{ trust: string | null }>(`SELECT to_jsonb(t)->>'trust_level' AS trust FROM tenant t WHERE t.id = $1 FOR UPDATE`, [
        tenantId,
      ])
      if (!tenant.rows[0]) throw new AppError('not_found', 'site not found')
      const site = await tx.query('SELECT id FROM site WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, siteId])
      if (!site.rows[0]) throw new AppError('not_found', 'site not found')

      // 0965 在 INSERT 前检查额度；满额的站点仍可选择已有域名，不能用一次 INSERT 模拟重试。
      const pending = status === 'PENDING_DNS'
      const existing = pending
        ? (
            await tx.query<SqlSiteDomainRow>(
              `SELECT id, tenant_id, site_id, hostname, is_primary, status FROM site_domain
              WHERE tenant_id = $1 AND site_id = $2 AND hostname = $3 AND status <> 'REMOVED'
              FOR UPDATE`,
              [tenantId, siteId, hostname],
            )
          ).rows[0]
        : undefined
      if (existing && tenant.rows[0].trust === 'T0') throw new AppError('forbidden', 'custom domains require T1')

      if (input.isPrimary && !existing?.is_primary) {
        await tx.query(
          `UPDATE site_domain SET is_primary = false
            WHERE tenant_id = $1 AND site_id = $2 AND is_primary AND hostname <> $3`,
          [tenantId, siteId, hostname],
        )
      }

      let row = existing
      if (existing && existing.is_primary !== input.isPrimary) {
        row = (
          await tx.query<SqlSiteDomainRow>(
            `UPDATE site_domain SET is_primary = $4
            WHERE tenant_id = $1 AND site_id = $2 AND id = $3
            RETURNING id, tenant_id, site_id, hostname, is_primary, status`,
            [tenantId, siteId, existing.id, input.isPrimary],
          )
        ).rows[0]
      } else if (!existing && pending) {
        // 0450 由库写入初始状态，只约束未解绑的主机名；冲突不能修改别人的域名。
        row = (
          await tx.query<SqlSiteDomainRow>(
            `INSERT INTO site_domain (tenant_id, site_id, hostname, is_primary)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (hostname) WHERE status <> 'REMOVED' DO NOTHING
           RETURNING id, tenant_id, site_id, hostname, is_primary, status`,
            [tenantId, siteId, hostname, input.isPrimary],
          )
        ).rows[0]
      } else if (!pending) {
        // 兼容基线的显式状态；0450 之后数据库不授予 INSERT(status)，不切换身份或降级重试。
        row = (
          await tx.query<SqlSiteDomainRow>(
            `INSERT INTO site_domain (tenant_id, site_id, hostname, is_primary, status)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (hostname) WHERE status <> 'REMOVED' DO UPDATE
             SET is_primary = EXCLUDED.is_primary, status = EXCLUDED.status
             WHERE site_domain.tenant_id = EXCLUDED.tenant_id AND site_domain.site_id = EXCLUDED.site_id
           RETURNING id, tenant_id, site_id, hostname, is_primary, status`,
            [tenantId, siteId, hostname, input.isPrimary, status],
          )
        ).rows[0]
      }
      if (!row) throw new AppError('conflict', 'hostname unavailable')
      return {
        id: row.id,
        tenantId: row.tenant_id,
        siteId: row.site_id,
        hostname: row.hostname,
        isPrimary: row.is_primary,
        status: row.status,
      }
    })
  }

  const upsertMailDnsSetupInDb: ExtendedPgRepositories['upsertMailDnsSetupInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const domainId = assertUuidInput(input.domainId, 'domainId')
    const sendingSubdomain = input.sendingSubdomain ?? null
    const expectedRecordsParam = toJsonbParam(input.expectedRecords)

    return db.asTenant({ tenantId, userId: null, actor: 'SYSTEM' }, async (tx) => {
      const existingRes = await tx.query<{ id: string }>(
        `SELECT id
         FROM mail_dns_setup
         WHERE tenant_id = $1::uuid AND domain_id = $2::uuid AND purpose = $3
         FOR UPDATE`,
        [tenantId, domainId, input.purpose],
      )
      const existingId = existingRes.rows[0]?.id

      const res = existingId
        ? await tx.query<{ id: string; purpose: string; status: string }>(
            `UPDATE mail_dns_setup
             SET provider = $2,
                 sending_subdomain = $3,
                 expected_records = $4::jsonb
             WHERE id = $1::uuid
             RETURNING id, purpose, status`,
            [existingId, input.provider, sendingSubdomain, expectedRecordsParam],
          )
        : await tx.query<{ id: string; purpose: string; status: string }>(
            `INSERT INTO mail_dns_setup (tenant_id, domain_id, provider, purpose, sending_subdomain, expected_records)
             VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::jsonb)
             RETURNING id, purpose, status`,
            [tenantId, domainId, input.provider, input.purpose, sendingSubdomain, expectedRecordsParam],
          )

      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to upsert mail_dns_setup')
      }
      return {
        id: row.id,
        purpose: row.purpose,
        status: row.status,
      }
    })
  }

  return {
    recordLegalAcceptanceInDb,
    listLegalAcceptancesFromDb,
    upsertCompanyProfileInDb,
    insertAssetInDb,
    upsertBrandInDb,
    insertCategoryInDb,
    upsertProductInDb,
    bindProductAssetInDb,
    listTenantProductsFromDb,
    upsertGlossaryTermInDb,
    listGlossaryTermsFromDb,
    ensureSiteRowInDb,
    bindSiteDomainInDb,
    upsertMailDnsSetupInDb,
  }
}
