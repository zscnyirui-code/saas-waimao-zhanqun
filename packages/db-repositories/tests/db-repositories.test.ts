import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, loadTestMigrations, type TestDb, type TestEngine, testEngine } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPgDatabaseRepositories, type PgDatabaseRepositories } from '../src/index.ts'

const ENGINES: TestEngine[] = testEngine() === 'real' ? ['real'] : ['pglite', 'bridge']

const TENANT_A = '11111111-1111-4111-8111-111111111101'
const TENANT_B = '22222222-2222-4222-8222-222222222202'
const USER_A = '11111111-aaaa-4111-8111-111111111101'
const USER_B = '22222222-bbbb-4222-8222-222222222202'

const PROV_TENANT_A = '33333333-1111-4333-8333-333333333301'
const PROV_TENANT_B = '33333333-2222-4333-8333-333333333302'
const PROV_OWNER_A = '33333333-aaaa-4333-8333-333333333301'
const PROV_OWNER_B = '33333333-bbbb-4333-8333-333333333302'

const TENANT_C6 = '44444444-1111-4444-8444-444444444401'
const OWNER_C6 = '44444444-aaaa-4444-8444-444444444401'

const STAFF_ID = '99999999-0000-4999-8999-999999999901'
const PRODUCT_A_1 = '55555555-aaaa-4555-8555-555555555501'
const AUDIT_TARGET_A = '66666666-aaaa-4666-8666-666666666601'
const AUDIT_TARGET_B = '66666666-bbbb-4666-8666-666666666602'

const sha256Hex = (seed: string): string => createHash('sha256').update(seed).digest('hex')

async function expectAppError(promise: Promise<unknown>, expectedCode: string): Promise<AppError> {
  try {
    await promise
    throw new Error(`Expected AppError(${expectedCode}), but resolved`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(appErr.code).toBe(expectedCode)
    return appErr
  }
}

describe.each(ENGINES)('@platform/db-repositories — 真实 SQL 仓储与 RLS 验收套件（%s）', (engine) => {
  let t: TestDb
  let reposInstance: PgDatabaseRepositories | null = null
  const getRepos = (): PgDatabaseRepositories => {
    reposInstance ??= createPgDatabaseRepositories(t.db)
    return reposInstance
  }

  beforeAll(async () => {
    const baselineFiles = loadTestMigrations().filter((f) => Number(f.name.slice(0, 4)) <= 6)
    t = await createTestDb({ engine, files: baselineFiles, cache: false })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${TENANT_A}', 'alpha-lighting', 'Alpha Lighting Sdn Bhd', '甲照明科技', 'MY', 'lighting', '1.0.0'),
        ('${TENANT_B}', 'beta-appliance', 'Beta Appliance Pte Ltd', '乙小家电', 'SG', 'small_appliance', '1.0.0');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${USER_A}', 'owner-a@alpha.example', '甲负责人'),
        ('${USER_B}', 'owner-b@beta.example', '乙负责人');
      INSERT INTO membership (tenant_id, user_id, role) VALUES
        ('${TENANT_A}', '${USER_A}', 'OWNER'),
        ('${TENANT_B}', '${USER_B}', 'OWNER');
      RESET ROLE;
    `)
  }, 60_000)

  afterAll(async () => {
    if (t) await t.close()
  }, 30_000)

  it('1. 运营开户建档（provisionTenantInDb）：拒绝缺少或过短 reason，成功建档并留存 SQL 审计日志', async () => {
    const repos = getRepos()
    await expect(
      repos.provisionTenantInDb({
        tenantId: PROV_TENANT_A,
        slug: 'prov-missing-reason',
        legalName: 'Missing Reason Co',
        displayNameZh: '缺理由公司',
        country: 'MY',
        industryPack: 'lighting',
        industryPackVersion: '1.0.0',
        ownerUserId: PROV_OWNER_A,
        ownerEmail: 'missing@prov.example',
        ownerDisplayName: '缺理由老板',
        staffId: STAFF_ID,
        reason: '',
      }),
    ).rejects.toThrow()

    await expect(
      repos.provisionTenantInDb({
        tenantId: PROV_TENANT_A,
        slug: 'prov-short-reason',
        legalName: 'Short Reason Co',
        displayNameZh: '短理由公司',
        country: 'MY',
        industryPack: 'lighting',
        industryPackVersion: '1.0.0',
        ownerUserId: PROV_OWNER_A,
        ownerEmail: 'short@prov.example',
        ownerDisplayName: '短理由老板',
        staffId: STAFF_ID,
        reason: 'ab',
      }),
    ).rejects.toThrow()

    const provA = await repos.provisionTenantInDb({
      tenantId: PROV_TENANT_A,
      slug: 'prov-my-lighting',
      legalName: 'MY Lighting Export Sdn Bhd',
      displayNameZh: '大马照明出口',
      country: 'MY',
      industryPack: 'lighting',
      industryPackVersion: '1.0.0',
      ownerUserId: PROV_OWNER_A,
      ownerEmail: 'owner@prov-my.example',
      ownerDisplayName: '陈总',
      staffId: STAFF_ID,
      reason: '运营开户建档：马来西亚照明商户',
    })
    expect(provA.tenantId).toBe(PROV_TENANT_A)

    const provB = await repos.provisionTenantInDb({
      tenantId: PROV_TENANT_B,
      slug: 'prov-sg-appliance',
      legalName: 'SG Small Appliance Pte Ltd',
      displayNameZh: '狮城小家电',
      country: 'SG',
      industryPack: 'small_appliance',
      industryPackVersion: '1.0.0',
      ownerUserId: PROV_OWNER_B,
      ownerEmail: 'owner@prov-sg.example',
      ownerDisplayName: '林总',
      staffId: STAFF_ID,
      reason: '运营开户建档：新加坡小家电商户',
    })
    expect(provB.tenantId).toBe(PROV_TENANT_B)

    const tenantASummary = await t.db.asTenant({ tenantId: PROV_TENANT_A, userId: PROV_OWNER_A, actor: 'MEMBER' }, async (tx) => {
      const tenantRes = await tx.query<{ id: string; country: string; industry_pack: string }>('SELECT id, country, industry_pack FROM tenant')
      const memberRes = await tx.query<{ role: string; user_id: string }>('SELECT role, user_id FROM membership')
      return { tenants: tenantRes.rows, members: memberRes.rows }
    })
    expect(tenantASummary.tenants).toEqual([{ id: PROV_TENANT_A, country: 'MY', industry_pack: 'lighting' }])
    expect(tenantASummary.members).toEqual([{ role: 'OWNER', user_id: PROV_OWNER_A }])

    const auditRows = await t.db.asPlatform({ staffId: STAFF_ID, reason: '核验运营开户建档审计留痕' }, (tx) =>
      tx.query<{ tenant_id: string | null; actor_type: string; actor_id: string | null; action: string; target_id: string | null }>(
        'SELECT tenant_id, actor_type, actor_id, action, target_id FROM audit_log WHERE tenant_id = ANY($1::uuid[]) OR target_id = ANY($1::uuid[])',
        [[PROV_TENANT_A, PROV_TENANT_B]],
      ),
    )
    expect(auditRows.rows.length).toBeGreaterThanOrEqual(2)
    expect(auditRows.rows.some((r) => (r.tenant_id === PROV_TENANT_A || r.target_id === PROV_TENANT_A) && r.actor_id === STAFF_ID)).toBe(true)
    expect(auditRows.rows.some((r) => (r.tenant_id === PROV_TENANT_B || r.target_id === PROV_TENANT_B) && r.actor_id === STAFF_ID)).toBe(true)
  }, 30_000)

  it('2. B2 事实账本出处约束：EXTRACTED 缺 sourceFileId 或跨租户引用乙源文件被数据库拦截，登记甲源文件后可写 DRAFT', async () => {
    const repos = getRepos()
    await expect(
      repos.createDraftFactInDb({
        tenantId: TENANT_A,
        userId: USER_A,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'factory_area_sqm',
        value: { t: 'number', n: 12000, unit: 'sqm' },
        origin: 'EXTRACTED',
        sourceFileId: null,
      }),
    ).rejects.toThrow()

    const srcB = await repos.registerSourceFileInDb({
      tenantId: TENANT_B,
      userId: USER_B,
      fileName: 'beta-spec.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 4096,
      sha256: sha256Hex('beta-spec-v1'),
      storageKey: 'tenants/beta/beta-spec.pdf',
    })

    await expect(
      repos.createDraftFactInDb({
        tenantId: TENANT_A,
        userId: USER_A,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'factory_area_sqm',
        value: { t: 'number', n: 12000, unit: 'sqm' },
        origin: 'EXTRACTED',
        sourceFileId: srcB.sourceFileId,
      }),
    ).rejects.toThrow()

    const srcA = await repos.registerSourceFileInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      fileName: 'alpha-brochure.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 8192,
      sha256: sha256Hex('alpha-brochure-v1'),
      storageKey: 'tenants/alpha/alpha-brochure.pdf',
    })

    const draft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'factory_area_sqm',
      value: { t: 'number', n: 12000, unit: 'sqm' },
      origin: 'EXTRACTED',
      sourceFileId: srcA.sourceFileId,
    })

    expect(draft.tenantId).toBe(TENANT_A)
    expect(draft.status).toBe('DRAFT')
    expect(draft.origin).toBe('EXTRACTED')
    expect(draft.sourceFileId).toBe(srcA.sourceFileId)
    expect(draft.confirmedBy).toBeNull()
    expect(draft.confirmedAtIso).toBeNull()
  }, 30_000)

  it('3. B2 人类确认铁律：AI 主体调用 confirmFactInDb 必须抛 AppError(forbidden) 且事实仍保持 DRAFT', async () => {
    const repos = getRepos()
    const draft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'iso_9001_certified',
      value: { t: 'boolean', b: true },
      origin: 'OWNER_INPUT',
    })

    await expectAppError(
      repos.confirmFactInDb({
        tenantId: TENANT_A,
        actor: { type: 'AI', id: 'model-x' },
        factId: draft.id,
      }),
      'forbidden',
    )

    const readerA = repos.factReaderForTenant(TENANT_A)
    const mapAfter = await readerA.getMany([draft.id])
    expect(mapAfter.get(draft.id)?.status).toBe('DRAFT')
    const confirmedList = await readerA.confirmedFor('COMPANY', null)
    expect(confirmedList.some((f) => f.id === draft.id)).toBe(false)
  }, 30_000)

  it('4. B2 人工确认与唯一已确认值替换：USER 确认后 FactReader 可读，同键再次确认使旧值自动转 SUPERSEDED', async () => {
    const repos = getRepos()
    const draft1 = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'warranty_years',
      value: { t: 'number', n: 3, unit: 'years' },
      origin: 'OWNER_INPUT',
    })

    const confirm1 = await repos.confirmFactInDb({
      tenantId: TENANT_A,
      actor: { type: 'USER', id: USER_A },
      factId: draft1.id,
    })
    expect(confirm1.confirmed.id).toBe(draft1.id)
    expect(confirm1.confirmed.status).toBe('CONFIRMED')
    expect(confirm1.confirmed.confirmedBy).toBe(USER_A)
    expect(confirm1.confirmed.confirmedAtIso).toBeTruthy()
    expect(confirm1.supersededFactId).toBeNull()

    const readerA = repos.factReaderForTenant(TENANT_A)
    const confirmedBefore = await readerA.confirmedFor('COMPANY', null)
    expect(confirmedBefore.find((f) => f.id === draft1.id)?.value).toEqual({ t: 'number', n: 3, unit: 'years' })
    const fetched1 = await readerA.getMany([draft1.id])
    expect(fetched1.get(draft1.id)?.status).toBe('CONFIRMED')

    const draft2 = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'warranty_years',
      value: { t: 'number', n: 5, unit: 'years' },
      origin: 'CONSULTANT_INPUT',
    })

    const confirm2 = await repos.confirmFactInDb({
      tenantId: TENANT_A,
      actor: { type: 'USER', id: USER_A },
      factId: draft2.id,
    })
    expect(confirm2.confirmed.id).toBe(draft2.id)
    expect(confirm2.confirmed.status).toBe('CONFIRMED')
    expect(confirm2.supersededFactId).toBe(draft1.id)

    const confirmedAfter = await readerA.confirmedFor('COMPANY', null)
    const warrantyFacts = confirmedAfter.filter((f) => f.attributeKey === 'warranty_years')
    expect(warrantyFacts).toHaveLength(1)
    expect(warrantyFacts[0]?.id).toBe(draft2.id)
    expect(warrantyFacts[0]?.value).toEqual({ t: 'number', n: 5, unit: 'years' })

    const both = await readerA.getMany([draft1.id, draft2.id])
    expect(both.get(draft1.id)?.status).toBe('SUPERSEDED')
    expect(both.get(draft2.id)?.status).toBe('CONFIRMED')
  }, 30_000)

  it('5. B2 PostgreSQL RLS 跨租户硬隔离：乙查不到甲事实，乙尝试确认甲草稿事实抛 not_found 且甲事实保持 DRAFT', async () => {
    const repos = getRepos()
    const confirmedA = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      subjectType: 'PRODUCT',
      subjectId: PRODUCT_A_1,
      attributeKey: 'beam_angle',
      value: { t: 'number', n: 120, unit: 'deg' },
      origin: 'OWNER_INPUT',
    })
    await repos.confirmFactInDb({
      tenantId: TENANT_A,
      actor: { type: 'USER', id: USER_A },
      factId: confirmedA.id,
    })

    const draftA = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      subjectType: 'PRODUCT',
      subjectId: PRODUCT_A_1,
      attributeKey: 'ip_rating',
      value: { t: 'text', text: 'IP66' },
      origin: 'OWNER_INPUT',
    })

    const readerB = repos.factReaderForTenant(TENANT_B)
    const crossGet = await readerB.getMany([confirmedA.id, draftA.id])
    expect(crossGet.size).toBe(0)
    const crossConfirmed = await readerB.confirmedFor('PRODUCT', PRODUCT_A_1)
    expect(crossConfirmed).toEqual([])

    await expectAppError(
      repos.confirmFactInDb({
        tenantId: TENANT_B,
        actor: { type: 'USER', id: USER_B },
        factId: draftA.id,
      }),
      'not_found',
    )

    const stillDraft = await repos.factReaderForTenant(TENANT_A).getMany([draftA.id])
    expect(stillDraft.get(draftA.id)?.status).toBe('DRAFT')
  }, 30_000)

  it('6. B2/C1 发布后通过 factUsageRecorderForTenant 写入 fact_usage 表并验证组合外键防跨租户引用', async () => {
    const repos = getRepos()
    const draftFact = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'export_experience_years',
      value: { t: 'number', n: 15, unit: 'years' },
      origin: 'OWNER_INPUT',
    })
    await repos.confirmFactInDb({
      tenantId: TENANT_A,
      actor: { type: 'USER', id: USER_A },
      factId: draftFact.id,
    })

    const releaseA = await repos.publishApprovedSiteReleaseInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      defaultLocale: 'en',
      locales: ['en', 'vi'],
      specJson: { schemaVersion: '1.0', pages: [{ slug: '/', hero: { experience: { $fact: draftFact.id } } }] },
      factCheckJson: { ok: true, checkedRefs: 1 },
      storagePrefix: 'tenants/alpha/releases/r1',
    })

    const usageRecorderA = repos.factUsageRecorderForTenant(TENANT_A, USER_A)
    await usageRecorderA.replaceUsages({ type: 'PAGE_VERSION', id: releaseA.specVersionId }, [{ factId: draftFact.id, pointer: '/pages/0/hero/experience' }])

    const usageRowsA = await t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, (tx) =>
      tx.query<{ tenant_id: string; fact_id: string; spec_version_id: string; json_pointer: string }>(
        'SELECT tenant_id, fact_id, spec_version_id, json_pointer FROM fact_usage WHERE spec_version_id = $1',
        [releaseA.specVersionId],
      ),
    )
    expect(usageRowsA.rows).toEqual([
      {
        tenant_id: TENANT_A,
        fact_id: draftFact.id,
        spec_version_id: releaseA.specVersionId,
        json_pointer: '/pages/0/hero/experience',
      },
    ])

    const crossReadUsage = await t.db.asTenant({ tenantId: TENANT_B, userId: USER_B, actor: 'MEMBER' }, (tx) =>
      tx.query('SELECT id FROM fact_usage WHERE spec_version_id = $1', [releaseA.specVersionId]),
    )
    expect(crossReadUsage.rows).toHaveLength(0)

    const releaseB = await repos.publishApprovedSiteReleaseInDb({
      tenantId: TENANT_B,
      userId: USER_B,
      defaultLocale: 'en',
      locales: ['en'],
      specJson: { schemaVersion: '1.0', pages: [{ slug: '/' }] },
      factCheckJson: { ok: true, checkedRefs: 0 },
      storagePrefix: 'tenants/beta/releases/r1',
    })

    await expect(
      repos
        .factUsageRecorderForTenant(TENANT_B, USER_B)
        .replaceUsages({ type: 'PAGE_VERSION', id: releaseB.specVersionId }, [{ factId: draftFact.id, pointer: '/pages/0/hero/cross' }]),
    ).rejects.toThrow()
  }, 30_000)

  it('7. C6 站点发布唯一 LIVE 索引与触发器约束：连发 v1/v2 后 v1 变 SUPERSEDED、v2 唯一 LIVE 且 current_release_id 指向 v2', async () => {
    const repos = getRepos()
    await repos.provisionTenantInDb({
      tenantId: TENANT_C6,
      slug: 'c6-release-test',
      legalName: 'C6 Release Sdn Bhd',
      displayNameZh: '发布测试公司',
      country: 'MY',
      industryPack: 'lighting',
      industryPackVersion: '1.0.0',
      ownerUserId: OWNER_C6,
      ownerEmail: 'c6@release.example',
      ownerDisplayName: '发布测试员',
      staffId: STAFF_ID,
      reason: '初始化 C6 发布状态机独立测试租户',
    })

    const v1 = await repos.publishApprovedSiteReleaseInDb({
      tenantId: TENANT_C6,
      userId: OWNER_C6,
      defaultLocale: 'en',
      locales: ['en', 'ms'],
      specJson: { schemaVersion: '1.0', pages: [{ slug: '/', title: 'V1' }] },
      factCheckJson: { ok: true, release: 1 },
      storagePrefix: 'tenants/c6/v1',
    })
    expect(v1.status).toBe('LIVE')
    expect(v1.storagePrefix).toBe('tenants/c6/v1')

    const v2 = await repos.publishApprovedSiteReleaseInDb({
      tenantId: TENANT_C6,
      userId: OWNER_C6,
      defaultLocale: 'en',
      locales: ['en', 'ms'],
      specJson: { schemaVersion: '1.0', pages: [{ slug: '/', title: 'V2' }] },
      factCheckJson: { ok: true, release: 2 },
      storagePrefix: 'tenants/c6/v2',
    })
    expect(v2.siteId).toBe(v1.siteId)
    expect(v2.releaseId).not.toBe(v1.releaseId)
    expect(v2.specVersionId).not.toBe(v1.specVersionId)
    expect(v2.status).toBe('LIVE')
    expect(v2.storagePrefix).toBe('tenants/c6/v2')

    const dbState = await t.db.asTenant({ tenantId: TENANT_C6, userId: OWNER_C6, actor: 'MEMBER' }, async (tx) => {
      const releases = await tx.query<{ id: string; status: string }>('SELECT id, status FROM site_release WHERE site_id = $1', [v1.siteId])
      const site = await tx.query<{ current_release_id: string | null }>('SELECT current_release_id FROM site WHERE id = $1', [v1.siteId])
      const specs = await tx.query<{ id: string; status: string }>('SELECT id, status FROM site_spec_version WHERE site_id = $1', [v1.siteId])
      return { releases: releases.rows, site: site.rows[0], specs: specs.rows }
    })

    expect(dbState.releases.find((r) => r.id === v1.releaseId)?.status).toBe('SUPERSEDED')
    expect(dbState.releases.find((r) => r.id === v2.releaseId)?.status).toBe('LIVE')
    expect(dbState.releases.filter((r) => r.status === 'LIVE')).toHaveLength(1)
    expect(dbState.site?.current_release_id).toBe(v2.releaseId)
    expect(dbState.specs.every((s) => s.status === 'APPROVED')).toBe(true)

    await expect(
      t.db.asTenant({ tenantId: TENANT_C6, userId: OWNER_C6, actor: 'MEMBER' }, async (tx) => {
        const draftSpec = await tx.query<{ id: string }>(
          `INSERT INTO site_spec_version (tenant_id, site_id, version, schema_version, spec, author_type, author_id, status)
           VALUES ($1, $2, 99, '1.0', '{"pages":[]}'::jsonb, 'OWNER', $3, 'DRAFT')
           RETURNING id`,
          [TENANT_C6, v1.siteId, OWNER_C6],
        )
        const draftSpecId = draftSpec.rows[0]?.id
        await tx.query(
          `INSERT INTO site_release (tenant_id, site_id, spec_version_id, status, fact_check)
           VALUES ($1, $2, $3, 'READY', '{"ok":true}'::jsonb)`,
          [TENANT_C6, v1.siteId, draftSpecId],
        )
      }),
    ).rejects.toThrow(/APPROVED/i)
  }, 30_000)

  it('8. D1 询盘真实 SQL 幂等去重：相同 (tenantId, channel, externalRef) 连写两次，第二次返回 deduplicated: true 且库内仅 1 行', async () => {
    const repos = getRepos()
    const first = await repos.insertInquiryInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      channel: 'WEB_FORM',
      externalRef: 'ext-dedupe-001',
      buyerName: 'Hans Mueller',
      buyerEmail: 'hans@lighting-de.example',
      buyerCountry: 'DE',
      message: 'Requesting FOB quote for 500pcs 150W high bay LED.',
    })
    expect(first.deduplicated).toBe(false)
    expect(first.inquiry.tenantId).toBe(TENANT_A)
    expect(first.inquiry.channel).toBe('WEB_FORM')
    expect(first.inquiry.externalRef).toBe('ext-dedupe-001')
    expect(first.inquiry.status).toBe('NEW')

    const second = await repos.insertInquiryInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      channel: 'WEB_FORM',
      externalRef: 'ext-dedupe-001',
      buyerName: 'Hans Mueller',
      buyerEmail: 'hans@lighting-de.example',
      buyerCountry: 'DE',
      message: 'Requesting FOB quote for 500pcs 150W high bay LED.',
    })
    expect(second.deduplicated).toBe(true)
    expect(second.inquiry.id).toBe(first.inquiry.id)

    const countRes = await t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, (tx) =>
      tx.query<{ n: number }>("SELECT count(*)::int AS n FROM inquiry WHERE channel = 'WEB_FORM' AND external_ref = 'ext-dedupe-001'"),
    )
    expect(countRes.rows[0]?.n).toBe(1)
  }, 30_000)

  it('9. D2 询盘跨租户 RLS 隔离：listTenantInquiriesFromDb 只看得见本租户询盘，绝不可见他租户记录', async () => {
    const repos = getRepos()
    const inqA = await repos.insertInquiryInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      channel: 'EMAIL',
      externalRef: 'shared-ref-100',
      buyerName: 'Buyer Alpha',
      buyerEmail: 'buyer-a@example.org',
      buyerCountry: 'US',
      message: 'Alpha tenant exclusive inquiry',
    })

    const inqB = await repos.insertInquiryInDb({
      tenantId: TENANT_B,
      userId: USER_B,
      channel: 'EMAIL',
      externalRef: 'shared-ref-100',
      buyerName: 'Buyer Beta',
      buyerEmail: 'buyer-b@example.org',
      buyerCountry: 'VN',
      message: 'Beta tenant exclusive inquiry',
    })

    expect(inqA.deduplicated).toBe(false)
    expect(inqB.deduplicated).toBe(false)
    expect(inqB.inquiry.id).not.toBe(inqA.inquiry.id)

    const listA = await repos.listTenantInquiriesFromDb(TENANT_A, USER_A)
    const listB = await repos.listTenantInquiriesFromDb(TENANT_B, USER_B)

    expect(listA.some((i) => i.id === inqA.inquiry.id)).toBe(true)
    expect(listA.some((i) => i.id === inqB.inquiry.id)).toBe(false)
    expect(listA.every((i) => i.tenantId === TENANT_A)).toBe(true)

    expect(listB.some((i) => i.id === inqB.inquiry.id)).toBe(true)
    expect(listB.some((i) => i.id === inqA.inquiry.id)).toBe(false)
    expect(listB.every((i) => i.tenantId === TENANT_B)).toBe(true)
  }, 30_000)

  it('10. I3 audit_log 只增不改与租户隔离：sqlAuditSink 写入后租户互不可见，SQL DELETE/UPDATE 被 Postgres 权限拒绝', async () => {
    const repos = getRepos()
    await repos.sqlAuditSink.record({
      tenantId: TENANT_A,
      actor: { type: 'USER', id: USER_A },
      action: 'audit.alpha_only_event',
      targetType: 'FACT',
      targetId: AUDIT_TARGET_A,
      metadata: { origin: 'tdd-suite' },
    })

    await repos.sqlAuditSink.record({
      tenantId: TENANT_B,
      actor: { type: 'USER', id: USER_B },
      action: 'audit.beta_only_event',
      targetType: 'FACT',
      targetId: AUDIT_TARGET_B,
      metadata: { origin: 'tdd-suite' },
    })

    const logsA = await repos.listTenantAuditLogsFromDb(TENANT_A, USER_A)
    const logsB = await repos.listTenantAuditLogsFromDb(TENANT_B, USER_B)

    expect(logsA.some((l) => l.action === 'audit.alpha_only_event' && l.actorType === 'USER')).toBe(true)
    expect(logsA.some((l) => l.action === 'audit.beta_only_event')).toBe(false)

    expect(logsB.some((l) => l.action === 'audit.beta_only_event' && l.actorType === 'USER')).toBe(true)
    expect(logsB.some((l) => l.action === 'audit.alpha_only_event')).toBe(false)

    await expect(
      t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, (tx) => tx.query('DELETE FROM audit_log WHERE tenant_id = $1', [TENANT_A])),
    ).rejects.toThrow(/permission denied/i)

    await expect(
      t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, (tx) => tx.query("UPDATE audit_log SET action = 'tampered' WHERE tenant_id = $1", [TENANT_A])),
    ).rejects.toThrow(/permission denied/i)
  }, 30_000)
})
