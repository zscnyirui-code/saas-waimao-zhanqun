// SITE-DOMAIN-TLS-ROLLBACK-PG（J2-03 PGlite 真库仓储与静态路由原子回滚锁测）：
// ① 自定义域名绑定与 DNS TXT/CNAME 校验状态持久化（通过/待校验/失败原因落库、跨租户隔离、非法/保留域名拒绝、T0 与角色权限门禁）；
// ② 历史版本一键原子回滚：DB 当前发布指针（site.current_release_id + edge_route.release_id）与 STOREFRONT_STATIC_ROOT/routes/*.json 同步切换；
// ③ 原子性失败回滚保证：目标产物缺失/篡改、符号链接越界或中途路由写入失败时，DB 指针零脏写，已切静态路由文件完整恢复至原在线版本。

import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { AppError } from '@platform/core'
import { SYSTEM_STAFF_ID } from '@platform/db'
import { createTestDb, type TestDb, type TestEngine, testEngine } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createPgDatabaseRepositories, type PgDatabaseRepositories } from '../src/index.ts'
import {
  assertValidCustomDomainHostname,
  bindSiteCustomDomainInDb,
  listSiteCustomDomainsFromDb,
  listSiteReleasesForRollbackFromDb,
  rollbackSiteReleaseAtomicInDb,
  unbindSiteCustomDomainInDb,
  verifySiteCustomDomainDnsInDb,
} from '../src/site-domain-rollback.ts'

const ENGINE: TestEngine = testEngine() === 'real' ? 'real' : 'pglite'

const TENANT_A = 'd8c6a000-0000-4000-8000-000000000001'
const OWNER_A = 'd8c6a000-0000-4000-8000-000000000011'
const SALES_A = 'd8c6a000-0000-4000-8000-000000000012'

const TENANT_B = 'd8c6b000-0000-4000-8000-000000000001'
const OWNER_B = 'd8c6b000-0000-4000-8000-000000000011'

const TENANT_T0 = 'd8c6c000-0000-4000-8000-000000000001'
const OWNER_T0 = 'd8c6c000-0000-4000-8000-000000000011'

const SUBDOMAIN_A = 'alpha-domain-rb.sites.neutral-host.test'
const CUSTOM_HOST_A = 'www.alpha-lighting.example'
const CUSTOM_HOST_A2 = 'catalog.alpha-lighting.example'

async function expectAppError(promise: Promise<unknown>, expectedCode: string): Promise<AppError> {
  try {
    await promise
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe(expectedCode)
    return err as AppError
  }
  throw new Error(`Expected AppError(${expectedCode}), but promise resolved`)
}

async function writeStaticReleaseFixture(params: {
  readonly staticRootDir: string
  readonly tenantId: string
  readonly releaseId: string
  readonly storagePrefix: string
  readonly hostnames: readonly string[]
  readonly files: Readonly<Record<string, { readonly content: string; readonly contentType: string }>>
}): Promise<void> {
  const cleanPrefix = params.storagePrefix.replace(/^\/+|\/+$/g, '')
  const filePaths: string[] = []

  for (const [rawRel, file] of Object.entries(params.files)) {
    const rel = rawRel.replace(/^\/+/, '')
    filePaths.push(rel)
    const objectKey = `${cleanPrefix}/${rel}`
    const objFile = path.resolve(params.staticRootDir, 'objects', ...objectKey.split('/'))
    await mkdir(path.dirname(objFile), { recursive: true })
    const bytes = Buffer.from(file.content, 'utf8')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    await writeFile(objFile, bytes)
    await writeFile(
      `${objFile}.__meta__.json`,
      JSON.stringify({
        path: objectKey,
        tenantId: params.tenantId,
        contentType: file.contentType,
        sizeBytes: bytes.byteLength,
        sha256,
      }),
    )
  }

  const releaseSeg = cleanPrefix.split('/')[2] ?? params.releaseId
  const manifestFile = path.resolve(params.staticRootDir, 'releases', params.tenantId, `${releaseSeg}.manifest.json`)
  await mkdir(path.dirname(manifestFile), { recursive: true })
  await writeFile(
    manifestFile,
    JSON.stringify({
      schemaVersion: 1,
      tenantId: params.tenantId,
      releaseId: params.releaseId,
      hostname: params.hostnames[0] ?? SUBDOMAIN_A,
      storagePrefix: cleanPrefix,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      redirectMap: {},
      filePaths: filePaths.sort(),
      writtenAtIso: '2026-12-15T08:00:00.000Z',
    }),
  )

  const routesDir = path.resolve(params.staticRootDir, 'routes')
  await mkdir(routesDir, { recursive: true })
  for (const hostname of params.hostnames) {
    const routeFile = path.resolve(routesDir, `${encodeURIComponent(hostname.toLowerCase())}.json`)
    await writeFile(
      routeFile,
      JSON.stringify({
        hostname: hostname.toLowerCase(),
        tenantId: params.tenantId,
        releaseId: params.releaseId,
        storagePrefix: cleanPrefix,
      }),
    )
  }
}

async function readDiskRoutePointer(staticRootDir: string, hostname: string) {
  const routeFile = path.resolve(staticRootDir, 'routes', `${encodeURIComponent(hostname.toLowerCase())}.json`)
  try {
    await lstat(routeFile)
    return JSON.parse(await readFile(routeFile, 'utf8')) as {
      hostname: string
      tenantId: string
      releaseId: string
      storagePrefix: string
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

describe(`SITE-DOMAIN-TLS-ROLLBACK-PG — 自定义域名 DNS 校验持久化与历史版本原子静态路由回滚（${ENGINE}）`, () => {
  let t: TestDb
  let repos: PgDatabaseRepositories
  let tempStaticRoot = ''
  let siteAId = ''
  let confirmedFactAId = ''

  beforeAll(async () => {
    tempStaticRoot = await mkdtemp(path.join(os.tmpdir(), 'site-domain-rb-pg-'))
    t = await createTestDb({ engine: ENGINE, files: loadMigrations(), cache: false })
    repos = createPgDatabaseRepositories(t.db)

    for (const [tenantId, slug, ownerId, email] of [
      [TENANT_A, 'alpha-domain-rb', OWNER_A, 'owner-a@domain-rb.example'],
      [TENANT_B, 'beta-domain-rb', OWNER_B, 'owner-b@domain-rb.example'],
      [TENANT_T0, 'gamma-t0-rb', OWNER_T0, 'owner-c@domain-rb.example'],
    ] as const) {
      await repos.provisionTenantInDb({
        tenantId,
        slug,
        legalName: `${slug} Manufacturing Co., Ltd.`,
        displayNameZh: '站点域名回滚测试企业',
        country: 'CN',
        industryPack: 'lighting',
        industryPackVersion: '1.0',
        ownerUserId: ownerId,
        ownerEmail: email,
        ownerDisplayName: '企业主账号',
        staffId: SYSTEM_STAFF_ID,
        reason: 'SITE-DOMAIN-TLS-ROLLBACK-PG 测试夹具初始化',
      })
    }

    await t.db.asSystem({ workflowKey: 'site.domain.rollback.fixture', runId: 'init' }, async (tx) => {
      for (const [idx, tid] of [TENANT_A, TENANT_B].entries()) {
        await tx.query(
          `INSERT INTO kyb_case (
             tenant_id, status, registration_country, registration_no, legal_name,
             legal_representative, registered_address, submitted_at, decided_at, approved_at
           ) VALUES ($1, 'APPROVED', 'CN', $2, 'Verified Factory', 'Rep', 'Addr', now(), now(), now())`,
          [tid, `914400009999000${idx + 1}`],
        )
        await tx.query(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = $1`, [tid])
      }

      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'sales-a@domain-rb.example', '外贸业务员')`, [SALES_A])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')`, [TENANT_A, SALES_A])

      const siteARes = await tx.query<{ id: string }>(
        `INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en', 'zh-CN']) RETURNING id`,
        [TENANT_A],
      )
      siteAId = siteARes.rows[0]?.id ?? ''
      await tx.query(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])`, [TENANT_B])
      await tx.query(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])`, [TENANT_T0])
    })

    const draftFact = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'factory_area_sqm',
      value: { t: 'number', n: 18000, unit: 'sqm' },
      origin: 'OWNER_INPUT',
    })
    confirmedFactAId = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: draftFact.id })).confirmed.id
  }, 180_000)

  afterAll(async () => {
    await t?.close()
    if (tempStaticRoot) {
      await rm(tempStaticRoot, { recursive: true, force: true })
    }
  }, 60_000)

  it('①-a 非法格式、IP/localhost、保留后缀与平台控制面/托管子域名一律拒绝且零入库', async () => {
    const illegalCandidates = [
      '',
      '   ',
      'localhost',
      '127.0.0.1',
      '192.168.10.5',
      '::1',
      '[::1]',
      'https://www.alpha-lighting.example/path',
      'www.alpha-lighting.example:8443',
      'singlelabel',
      'bad_host.example.com',
      'a..b.example.com',
      '-leading.example.com',
      'trailing-.example.com',
      'printer.local',
      'dev.localhost',
      'svc.internal',
      'broken.invalid',
      'preview.pages.dev',
      'hook.workers.dev',
      'sites.neutral-host.test',
      'stolen.sites.neutral-host.test',
      'admin.neutral-host.test',
      'edge.trade-platform.example',
      'sub.trade-platform.example',
    ]

    for (const bad of illegalCandidates) {
      expect(() => assertValidCustomDomainHostname(bad), `应当拒绝非法或保留域名: ${bad}`).toThrow(AppError)
      await expectAppError(
        bindSiteCustomDomainInDb(t.db, {
          tenantId: TENANT_A,
          userId: OWNER_A,
          hostname: bad,
        }),
        'invalid_input',
      )
    }

    const listed = await listSiteCustomDomainsFromDb(t.db, { tenantId: TENANT_A, userId: OWNER_A })
    expect(listed.domains).toHaveLength(0)
  })

  it('①-b 自定义域名绑定、权限/T0/跨租户隔离与 DNS TXT/CNAME 校验状态（待校验/失败原因/签发中/通过激活）持久化', async () => {
    const adminOnlyDb = createEntryDb(t.appDriver, 'admin')
    const workerDb = createEntryDb(t.appDriver, 'worker')

    // 无 domain.manage 权限成员（SALES）拒绝写入
    await expectAppError(
      bindSiteCustomDomainInDb(adminOnlyDb, {
        tenantId: TENANT_A,
        userId: SALES_A,
        hostname: CUSTOM_HOST_A,
      }),
      'forbidden',
    )

    // T0 未过企业核验租户拒绝绑定自有域名
    await expectAppError(
      bindSiteCustomDomainInDb(adminOnlyDb, {
        tenantId: TENANT_T0,
        userId: OWNER_T0,
        hostname: 'www.gamma-t0.example',
      }),
      'forbidden',
    )

    // T1 租户 A 正常绑定首选自定义域名（规范化大小写与尾点）
    const bound = await bindSiteCustomDomainInDb(adminOnlyDb, {
      tenantId: TENANT_A,
      userId: OWNER_A,
      hostname: '  WWW.Alpha-Lighting.EXAMPLE.  ',
      isPrimary: true,
      systemDb: workerDb,
    })
    expect(bound.created).toBe(true)
    expect(bound.domain.hostname).toBe(CUSTOM_HOST_A)
    expect(bound.domain.status).toBe('PENDING_DNS')
    expect(bound.domain.isPrimary).toBe(true)
    expect(bound.domain.failureReason).toBeNull()
    expect(bound.domain.verification.txtRecordName).toBe(`_platform-verify.${CUSTOM_HOST_A}`)
    expect(bound.domain.verification.txtRecordValue).toMatch(/^platform-domain-verify=[0-9a-f]{24}$/)
    expect(bound.domain.verification.cnameTarget).toBe('edge.trade-platform.example')

    // 幂等重复绑定同一主机名不产生重复记录
    const replayed = await bindSiteCustomDomainInDb(adminOnlyDb, {
      tenantId: TENANT_A,
      userId: OWNER_A,
      hostname: CUSTOM_HOST_A,
      isPrimary: true,
      systemDb: workerDb,
    })
    expect(replayed.created).toBe(false)
    expect(replayed.domain.id).toBe(bound.domain.id)

    // 跨租户抢注同一未解绑域名 -> conflict
    await expectAppError(
      bindSiteCustomDomainInDb(adminOnlyDb, {
        tenantId: TENANT_B,
        userId: OWNER_B,
        hostname: CUSTOM_HOST_A,
        systemDb: workerDb,
      }),
      'conflict',
    )

    // 1) 未接入实时探测通道（probeAvailable: false）-> 诚实保持 PENDING_DNS，绝不伪造已生效
    const unprobed = await verifySiteCustomDomainDnsInDb(adminOnlyDb, {
      tenantId: TENANT_A,
      userId: OWNER_A,
      domainId: bound.domain.id,
      systemDb: workerDb,
      staticRootDir: tempStaticRoot,
      resolver: async () => ({ probeAvailable: false }),
    })
    expect(unprobed.probeExecuted).toBe(false)
    expect(unprobed.verificationState).toBe('PENDING_PROBE')
    expect(unprobed.domain.status).toBe('PENDING_DNS')
    expect(unprobed.domain.activatedAt).toBeNull()

    // 2) TXT / CNAME 记录不匹配 -> 持久化 FAILED 与 DNS_RECORD_MISMATCH 到 site_domain 和 domain_check
    const mismatched = await verifySiteCustomDomainDnsInDb(adminOnlyDb, {
      tenantId: TENANT_A,
      userId: OWNER_A,
      domainId: bound.domain.id,
      systemDb: workerDb,
      staticRootDir: tempStaticRoot,
      resolver: async () => ({
        probeAvailable: true,
        txtRecords: ['platform-domain-verify=wrong000000000000000000'],
        cnameRecords: ['wrong-origin.example.net'],
      }),
    })
    expect(mismatched.probeExecuted).toBe(true)
    expect(mismatched.verificationState).toBe('FAILED')
    expect(mismatched.domain.status).toBe('FAILED')
    expect(mismatched.domain.failureReason).toBe('DNS_RECORD_MISMATCH')
    expect(mismatched.domain.latestTxtCheck).toMatchObject({
      kind: 'OWNERSHIP_TXT',
      result: 'FAIL',
      failureReason: 'DNS_RECORD_MISMATCH',
    })
    expect(mismatched.domain.latestCnameCheck).toMatchObject({
      kind: 'CNAME',
      result: 'FAIL',
      failureReason: 'DNS_RECORD_MISMATCH',
    })
    expect(await readDiskRoutePointer(tempStaticRoot, CUSTOM_HOST_A)).toBeNull()

    // 3) CAA 限制阻断签发 -> 持久化 FAILED 与 CAA_RESTRICTED
    const caaBlocked = await verifySiteCustomDomainDnsInDb(adminOnlyDb, {
      tenantId: TENANT_A,
      userId: OWNER_A,
      domainId: bound.domain.id,
      systemDb: workerDb,
      staticRootDir: tempStaticRoot,
      resolver: async ({ expected }) => ({
        probeAvailable: true,
        txtRecords: [`"${expected.txtRecordValue}"`],
        cnameRecords: [`${expected.cnameTarget}.`],
        caaRestricted: true,
      }),
    })
    expect(caaBlocked.verificationState).toBe('FAILED')
    expect(caaBlocked.domain.status).toBe('FAILED')
    expect(caaBlocked.domain.failureReason).toBe('CAA_RESTRICTED')

    // 4) TXT + CNAME 均通过、证书签发中（ISSUING）-> 状态推进为 VERIFYING，清除 failureReason，记录 ownershipVerifiedAt
    const issuing = await verifySiteCustomDomainDnsInDb(adminOnlyDb, {
      tenantId: TENANT_A,
      userId: OWNER_A,
      domainId: bound.domain.id,
      systemDb: workerDb,
      staticRootDir: tempStaticRoot,
      resolver: async ({ expected }) => ({
        probeAvailable: true,
        txtRecords: [expected.txtRecordValue],
        cnameRecords: [expected.cnameTarget],
        certificateStatus: 'ISSUING',
      }),
    })
    expect(issuing.verificationState).toBe('VERIFYING')
    expect(issuing.domain.status).toBe('VERIFYING')
    expect(issuing.domain.sslStatus).toBe('ISSUING')
    expect(issuing.domain.failureReason).toBeNull()
    expect(issuing.domain.ownershipVerifiedAt).not.toBeNull()
    expect(issuing.domain.activatedAt).toBeNull()

    // 5) TXT + CNAME 均通过且证书签发完成（ACTIVE）-> 状态持久化为 ACTIVE
    const activated = await verifySiteCustomDomainDnsInDb(adminOnlyDb, {
      tenantId: TENANT_A,
      userId: OWNER_A,
      domainId: bound.domain.id,
      systemDb: workerDb,
      staticRootDir: tempStaticRoot,
      resolver: async ({ expected }) => ({
        probeAvailable: true,
        txtRecords: [expected.txtRecordValue],
        cnameRecords: [expected.cnameTarget],
        certificateStatus: 'ACTIVE',
      }),
    })
    expect(activated.verificationState).toBe('ACTIVE')
    expect(activated.domain.status).toBe('ACTIVE')
    expect(activated.domain.sslStatus).toBe('ACTIVE')
    expect(activated.domain.failureReason).toBeNull()
    expect(activated.domain.ownershipVerifiedAt).not.toBeNull()
    expect(activated.domain.activatedAt).not.toBeNull()
    expect(activated.domain.latestTxtCheck?.result).toBe('PASS')
    expect(activated.domain.latestCnameCheck?.result).toBe('PASS')

    // 跨租户隔离：租户 B 看不到租户 A 的域名与检查记录，也不能操作租户 A 的 domainId
    const listB = await listSiteCustomDomainsFromDb(adminOnlyDb, { tenantId: TENANT_B, userId: OWNER_B })
    expect(listB.domains).toHaveLength(0)
    expect(listB.recentChecks).toHaveLength(0)

    await expectAppError(
      verifySiteCustomDomainDnsInDb(adminOnlyDb, {
        tenantId: TENANT_B,
        userId: OWNER_B,
        domainId: bound.domain.id,
        systemDb: workerDb,
      }),
      'not_found',
    )
    await expectAppError(
      unbindSiteCustomDomainInDb(adminOnlyDb, {
        tenantId: TENANT_B,
        userId: OWNER_B,
        domainId: bound.domain.id,
        systemDb: workerDb,
      }),
      'not_found',
    )

    // 绑定第二个域名并随后解绑（验证软删除 REMOVED 后可由其它操作正常演进）
    const secondBound = await bindSiteCustomDomainInDb(adminOnlyDb, {
      tenantId: TENANT_A,
      userId: OWNER_A,
      hostname: CUSTOM_HOST_A2,
      isPrimary: false,
      systemDb: workerDb,
    })
    expect(secondBound.domain.status).toBe('PENDING_DNS')
    const unboundSecond = await unbindSiteCustomDomainInDb(adminOnlyDb, {
      tenantId: TENANT_A,
      userId: OWNER_A,
      domainId: secondBound.domain.id,
      confirmHostname: CUSTOM_HOST_A2,
      systemDb: workerDb,
      staticRootDir: tempStaticRoot,
    })
    expect(unboundSecond.domain.status).toBe('REMOVED')
    expect(unboundSecond.domain.removedAt).not.toBeNull()

    const listA = await listSiteCustomDomainsFromDb(adminOnlyDb, { tenantId: TENANT_A, userId: OWNER_A })
    expect(listA.domains.map((d) => d.hostname)).toEqual([CUSTOM_HOST_A])
    expect(listA.recentChecks.length).toBeGreaterThanOrEqual(6)
  })

  it('② 历史版本一键原子回滚：DB 当前发布指针、edge_route 与 STOREFRONT_STATIC_ROOT 全部活动域名路由文件同步切回目标历史版本', async () => {
    const adminOnlyDb = createEntryDb(t.appDriver, 'admin')

    // 先补齐平台子域名 edge_route 记录
    await t.db.asSystem({ workflowKey: 'site.domain.rollback.fixture', runId: 'seed-sub-route' }, async (tx) => {
      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
         VALUES ($1, $2, $3, NULL, 'NORMAL')
         ON CONFLICT (hostname) DO NOTHING`,
        [SUBDOMAIN_A, TENANT_A, siteAId],
      )
    })

    // 发布 V1
    const v1 = await repos.publishSiteReleaseInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
      specJson: {
        schemaVersion: '1.0',
        pages: [{ route: '/', headline: 'Alpha Factory V1', area: { $fact: confirmedFactAId } }],
      },
      factCheckJson: { ok: true },
      storagePrefix: `releases/${TENANT_A}/rel-v1`,
    })
    await writeStaticReleaseFixture({
      staticRootDir: tempStaticRoot,
      tenantId: TENANT_A,
      releaseId: v1.releaseId,
      storagePrefix: v1.storagePrefix ?? `releases/${TENANT_A}/rel-v1/`,
      hostnames: [SUBDOMAIN_A, CUSTOM_HOST_A],
      files: {
        'index.html': { content: '<!doctype html><html><body><h1>Alpha Factory V1</h1></body></html>', contentType: 'text/html; charset=utf-8' },
        'products/index.html': { content: '<!doctype html><html><body>Catalog V1</body></html>', contentType: 'text/html; charset=utf-8' },
      },
    })

    // 发布 V2（当前线上版本变成 V2，V1 变成 SUPERSEDED）
    const v2 = await repos.publishSiteReleaseInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
      specJson: {
        schemaVersion: '1.0',
        pages: [{ route: '/', headline: 'Alpha Factory V2', area: { $fact: confirmedFactAId } }],
      },
      factCheckJson: { ok: true },
      storagePrefix: `releases/${TENANT_A}/rel-v2`,
    })
    await writeStaticReleaseFixture({
      staticRootDir: tempStaticRoot,
      tenantId: TENANT_A,
      releaseId: v2.releaseId,
      storagePrefix: v2.storagePrefix ?? `releases/${TENANT_A}/rel-v2/`,
      hostnames: [SUBDOMAIN_A, CUSTOM_HOST_A],
      files: {
        'index.html': { content: '<!doctype html><html><body><h1>Alpha Factory V2</h1></body></html>', contentType: 'text/html; charset=utf-8' },
        'products/index.html': { content: '<!doctype html><html><body>Catalog V2</body></html>', contentType: 'text/html; charset=utf-8' },
      },
    })

    expect((await readDiskRoutePointer(tempStaticRoot, SUBDOMAIN_A))?.releaseId).toBe(v2.releaseId)
    expect((await readDiskRoutePointer(tempStaticRoot, CUSTOM_HOST_A))?.releaseId).toBe(v2.releaseId)

    // 在纯 DB_ENTRY=admin（仅 app_user）下执行一键原子回滚至历史版本 V1
    const rb = await rollbackSiteReleaseAtomicInDb(adminOnlyDb, {
      tenantId: TENANT_A,
      userId: OWNER_A,
      targetReleaseId: v1.releaseId,
      staticRootDir: tempStaticRoot,
      reason: '回滚至已验收的 V1 稳定展厅版本',
    })
    expect(rb.ok).toBe(true)
    if (!rb.ok) throw new Error('Expected rollback to V1 to succeed')

    expect(rb.previousReleaseId).toBe(v2.releaseId)
    expect(rb.rolledBackToReleaseId).toBe(v1.releaseId)
    expect(rb.storagePrefix).toBe(`releases/${TENANT_A}/rel-v1/`)
    expect(rb.switchedHostnames).toEqual([SUBDOMAIN_A, CUSTOM_HOST_A].sort())

    // 验证 DB 指针（site.current_release_id + edge_route 两条域名 + site_release 状态 + audit_log）一致性
    const dbTruth = await t.db.asSystem({ workflowKey: 'site.domain.rollback.verify', runId: 'after-rb' }, async (tx) => {
      const site = (await tx.query<{ current_release_id: string }>('SELECT current_release_id FROM site WHERE id = $1', [siteAId])).rows[0]
      const routes = (
        await tx.query<{ hostname: string; release_id: string }>('SELECT hostname, release_id FROM edge_route WHERE site_id = $1 ORDER BY hostname ASC', [
          siteAId,
        ])
      ).rows
      const v2Row = (await tx.query<{ status: string }>('SELECT status FROM site_release WHERE id = $1', [v2.releaseId])).rows[0]
      const newRow = (
        await tx.query<{ status: string; rollback_of_id: string; storage_prefix: string }>(
          'SELECT status, rollback_of_id, storage_prefix FROM site_release WHERE id = $1',
          [rb.newReleaseId],
        )
      ).rows[0]
      const auditCount = (
        await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'release.rollback' AND target_id = $2`, [
          TENANT_A,
          rb.newReleaseId,
        ])
      ).rows[0]?.n
      return { site, routes, v2Row, newRow, auditCount }
    })

    expect(dbTruth.site?.current_release_id).toBe(rb.newReleaseId)
    expect(dbTruth.v2Row?.status).toBe('SUPERSEDED')
    expect(dbTruth.newRow).toEqual({
      status: 'LIVE',
      rollback_of_id: v1.releaseId,
      storage_prefix: `releases/${TENANT_A}/rel-v1/`,
    })
    expect(dbTruth.routes).toEqual([
      { hostname: SUBDOMAIN_A, release_id: rb.newReleaseId },
      { hostname: CUSTOM_HOST_A, release_id: rb.newReleaseId },
    ])
    expect(dbTruth.auditCount).toBe(1)

    // 验证 STOREFRONT_STATIC_ROOT 下全部域名路由文件已原子切回 V1 产物前缀且 releaseId 与 DB 新指针严格一致
    for (const host of [SUBDOMAIN_A, CUSTOM_HOST_A]) {
      expect(await readDiskRoutePointer(tempStaticRoot, host)).toEqual({
        hostname: host,
        tenantId: TENANT_A,
        releaseId: rb.newReleaseId,
        storagePrefix: `releases/${TENANT_A}/rel-v1`,
      })
    }
  })

  it('③ 原子性失败回滚保证：跨租户/不存在/未发布/当前在线版本拒绝；产物篡改、符号链接或中途路由切换故障时 DB 与磁盘零脏写', async () => {
    const adminOnlyDb = createEntryDb(t.appDriver, 'admin')

    const snapshotBefore = await listSiteReleasesForRollbackFromDb(adminOnlyDb, { tenantId: TENANT_A, userId: OWNER_A })
    const currentLiveId = snapshotBefore.site?.currentReleaseId ?? ''
    expect(currentLiveId).not.toBe('')
    const v2Historical = snapshotBefore.releases.find((r) => r.storagePrefix === `releases/${TENANT_A}/rel-v2/`)
    expect(v2Historical).toBeDefined()
    if (!v2Historical) throw new Error('Expected superseded V2 release in history')

    // 准备一个租户 B 的已发布版本与一个租户 A 的未发布 BUILDING 候选版本
    const releaseB = await repos.publishSiteReleaseInDb({
      tenantId: TENANT_B,
      userId: OWNER_B,
      defaultLocale: 'en',
      locales: ['en'],
      specJson: { schemaVersion: '1.0', pages: [{ route: '/' }] },
      factCheckJson: { ok: true },
      storagePrefix: `releases/${TENANT_B}/rel-b1`,
    })
    const unpublishedAId = await adminOnlyDb.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      const specId = (await tx.query<{ id: string }>('SELECT id FROM site_spec_version WHERE site_id = $1 LIMIT 1', [siteAId])).rows[0]?.id
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO site_release (tenant_id, site_id, spec_version_id, status, storage_prefix, published_by)
         VALUES ($1, $2, $3, 'BUILDING', $4, $5) RETURNING id`,
        [TENANT_A, siteAId, specId, `releases/${TENANT_A}/rel-building/`, OWNER_A],
      )
      return ins.rows[0]?.id ?? ''
    })

    // 1) 无权限成员（SALES）、不存在版本、跨租户版本、未发布版本、已是当前 LIVE 版本 -> 明确错误且零改动
    await expectAppError(
      rollbackSiteReleaseAtomicInDb(adminOnlyDb, {
        tenantId: TENANT_A,
        userId: SALES_A,
        targetReleaseId: v2Historical.id,
        staticRootDir: tempStaticRoot,
      }),
      'forbidden',
    )
    await expectAppError(
      rollbackSiteReleaseAtomicInDb(adminOnlyDb, {
        tenantId: TENANT_A,
        userId: OWNER_A,
        targetReleaseId: 'd8c6dead-0000-4000-8000-00000000dead',
        staticRootDir: tempStaticRoot,
      }),
      'not_found',
    )
    await expectAppError(
      rollbackSiteReleaseAtomicInDb(adminOnlyDb, {
        tenantId: TENANT_A,
        userId: OWNER_A,
        targetReleaseId: releaseB.releaseId,
        staticRootDir: tempStaticRoot,
      }),
      'not_found',
    )
    await expectAppError(
      rollbackSiteReleaseAtomicInDb(adminOnlyDb, {
        tenantId: TENANT_A,
        userId: OWNER_A,
        targetReleaseId: unpublishedAId,
        staticRootDir: tempStaticRoot,
      }),
      'conflict',
    )
    await expectAppError(
      rollbackSiteReleaseAtomicInDb(adminOnlyDb, {
        tenantId: TENANT_A,
        userId: OWNER_A,
        targetReleaseId: currentLiveId,
        staticRootDir: tempStaticRoot,
      }),
      'conflict',
    )

    // 2) 目标版本静态产物校验失败（篡改 V2 的 index.html 使其与 .__meta__.json SHA-256 不一致）-> precondition_failed，零脏写
    const v2IndexFile = path.resolve(tempStaticRoot, 'objects', 'releases', TENANT_A, 'rel-v2', 'index.html')
    const originalV2IndexBytes = await readFile(v2IndexFile)
    await writeFile(v2IndexFile, '<!doctype html><html><body>CORRUPTED PAYLOAD</body></html>')
    try {
      await expectAppError(
        rollbackSiteReleaseAtomicInDb(adminOnlyDb, {
          tenantId: TENANT_A,
          userId: OWNER_A,
          targetReleaseId: v2Historical.id,
          staticRootDir: tempStaticRoot,
        }),
        'precondition_failed',
      )
    } finally {
      await writeFile(v2IndexFile, originalV2IndexBytes)
    }

    // 3) 静态路由切换中途故障（第 1 个域名路由文件已落盘，切换到第 2 个域名时抛出 I/O 异常）-> 已切路由文件与 DB 事务双重回滚
    const subRouteBefore = await readDiskRoutePointer(tempStaticRoot, SUBDOMAIN_A)
    const customRouteBefore = await readDiskRoutePointer(tempStaticRoot, CUSTOM_HOST_A)
    const releaseCountBefore = (await listSiteReleasesForRollbackFromDb(adminOnlyDb, { tenantId: TENANT_A, userId: OWNER_A })).releases.length

    await expect(
      rollbackSiteReleaseAtomicInDb(adminOnlyDb, {
        tenantId: TENANT_A,
        userId: OWNER_A,
        targetReleaseId: v2Historical.id,
        staticRootDir: tempStaticRoot,
        onBeforeRouteSwitch: async ({ index }) => {
          if (index === 1) {
            throw new Error('Simulated disk full during second route atomic rename')
          }
        },
      }),
    ).rejects.toThrow(/Simulated disk full/)

    const snapshotAfterMidAbort = await listSiteReleasesForRollbackFromDb(adminOnlyDb, { tenantId: TENANT_A, userId: OWNER_A })
    expect(snapshotAfterMidAbort.site?.currentReleaseId).toBe(currentLiveId)
    expect(snapshotAfterMidAbort.releases).toHaveLength(releaseCountBefore)
    expect(await readDiskRoutePointer(tempStaticRoot, SUBDOMAIN_A)).toEqual(subRouteBefore)
    expect(await readDiskRoutePointer(tempStaticRoot, CUSTOM_HOST_A)).toEqual(customRouteBefore)

    // 4) 符号链接越界防护：若目标路由文件被篡改为符号链接，拒绝切换并保持 DB 指针不变
    const customRoutePath = path.resolve(tempStaticRoot, 'routes', `${encodeURIComponent(CUSTOM_HOST_A)}.json`)
    const customRouteBackup = await readFile(customRoutePath)
    const outsideTarget = path.join(os.tmpdir(), `outside-route-${TENANT_A}.json`)
    await writeFile(outsideTarget, '{}')
    await unlink(customRoutePath)
    await symlink(outsideTarget, customRoutePath)
    try {
      await expectAppError(
        rollbackSiteReleaseAtomicInDb(adminOnlyDb, {
          tenantId: TENANT_A,
          userId: OWNER_A,
          targetReleaseId: v2Historical.id,
          staticRootDir: tempStaticRoot,
        }),
        'precondition_failed',
      )
      const afterSymlinkReject = await listSiteReleasesForRollbackFromDb(adminOnlyDb, { tenantId: TENANT_A, userId: OWNER_A })
      expect(afterSymlinkReject.site?.currentReleaseId).toBe(currentLiveId)
    } finally {
      await unlink(customRoutePath)
      await unlink(outsideTarget).catch(() => {})
      await writeFile(customRoutePath, customRouteBackup)
    }
  })
})
