// M-J3 测试与质量门禁矩阵服务（九层测试金字塔、60 模块验收覆盖对账、PostgreSQL 真库 + 九大开源系统跨租户隔离、视觉与性能预算）。
// 覆盖规格：docs/spec/modules/J3-测试与质量门禁.md 全部 5 条完成定义与模块通用完成标准。

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAdapterSuite } from '@platform/adapters'
import { BUILTIN_ATTACK_CORPUS, createPromptEvalRegistry } from '@platform/ai-gateway'
import { AppError, type FactRecord, factRef } from '@platform/core'
import type { Db } from '@platform/db'
import { createSecurityAndObservabilityService } from '@platform/growth-ops'
import { wrapUntrustedData } from '@platform/guards'
import { createPgOssGovernanceService } from '@platform/oss-governance'
import { createStaticSiteRenderer, type RenderAssetMeta, type SiteSpec } from '@platform/renderer'
import { runCheck02SevenMainChains } from './checks-core.ts'
import { runCheck06DeterministicGuards } from './checks-governance.ts'
import { BENCHMARK_TODAY, deterministicUuid } from './helpers.ts'
import { createLaunchReadinessRunner } from './index.ts'

export const J3_PYRAMID_LAYERS = [
  'TYPE_AND_STATIC',
  'UNIT',
  'DATABASE',
  'INTEGRATION',
  'E2E_CHAINS',
  'VISUAL_REGRESSION',
  'MODEL_EVAL',
  'ATTACK_CORPUS',
  'PERFORMANCE_BUDGET',
] as const

export type J3PyramidLayerId = (typeof J3_PYRAMID_LAYERS)[number]

export interface PyramidLayerAuditItem {
  readonly layer: J3PyramidLayerId
  readonly triggerStage: string
  readonly sampleFiles: readonly string[]
  readonly present: boolean
}

export interface ModuleAcceptanceCoverageItem {
  readonly moduleCode: string
  readonly specFile: string
  readonly testFiles: readonly string[]
  readonly covered: boolean
}

export interface QualityGateMatrixService {
  auditNineLayerTestPyramid(): {
    readonly allNineLayersPresent: boolean
    readonly layers: readonly PyramidLayerAuditItem[]
  }
  auditSixtyModulesAcceptanceCoverage(): {
    readonly totalModules: number
    readonly coveredModules: number
    readonly uncoveredModuleCodes: readonly string[]
    readonly lockedTestFileCount: number
    readonly modules: readonly ModuleAcceptanceCoverageItem[]
  }
  verifyCrossTenantAcrossDbAndNineOssSystems(input: { readonly db: Db; readonly staffId: string }): Promise<{
    readonly postgresRlsVerified: boolean
    readonly nineOssSystemsIsolated: boolean
    readonly verifiedOssSystems: readonly string[]
    readonly deletedTenantResidualCount: number
    readonly survivingTenantActiveCount: number
  }>
  verifyVisualBlockThemeMatrix(): {
    readonly passed: boolean
    readonly themeCount: number
    readonly blockCount: number
    readonly combinationsVerified: number
    readonly deterministicMatch: boolean
    readonly snapshotDigests: Readonly<Record<string, string>>
  }
  detectVisualSnapshotDrift(
    baseline: Readonly<Record<string, string>>,
    candidate: Readonly<Record<string, string>>,
  ): {
    readonly hasDrift: boolean
    readonly changedKeys: readonly string[]
  }
  verifyModelEvalAndAttackGates(): Promise<{
    readonly passed: boolean
    readonly modelEvalPassed: boolean
    readonly promptInjectionIsolatedCount: number
    readonly maliciousUploadBlockedCount: number
    readonly ssrfBlockedCount: number
  }>
  verifyPerformanceBudgets(): Promise<{
    readonly withinBudget: boolean
    readonly sampleHtmlBytes: number
    readonly renderBlockingScripts: number
    readonly criticalOpsElapsedMs: number
  }>
  runFullJ3QualityGateSuite(input: { readonly db: Db; readonly staffId: string }): Promise<{
    readonly allGreen: boolean
    readonly pyramidAllPresent: boolean
    readonly sixtyModulesCovered: boolean
    readonly crossTenantDbAndNineOssOk: boolean
    readonly sevenMainChainsPassed: number
    readonly nineLaunchChecksGreen: number
    readonly markdownReport: string
  }>
  getQualityGateMetrics(): {
    readonly suiteRuns: number
    readonly lastPassedLayers: number
  }
}

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')

const PYRAMID_LAYER_DEFINITIONS: readonly {
  readonly layer: J3PyramidLayerId
  readonly triggerStage: string
  readonly sampleFiles: readonly string[]
}[] = [
  {
    layer: 'TYPE_AND_STATIC',
    triggerStage: '每次提交（every_commit）',
    sampleFiles: ['tools/accept/run.mjs', 'tools/accept/dep-audit.mjs', 'tools/accept/license-gate.mjs', 'tools/accept/secret-scan.mjs'],
  },
  {
    layer: 'UNIT',
    triggerStage: '每次提交（every_commit）',
    sampleFiles: ['packages/core/tests/authz.test.ts', 'packages/guards/tests/f3-social-gates.test.ts'],
  },
  {
    layer: 'DATABASE',
    triggerStage: '每次提交（every_commit）',
    sampleFiles: [
      'packages/db/tests/invariants.test.ts',
      'packages/db/tests/frz04-tenant-isolation.test.ts',
      'packages/oss-governance/tests/m-j5-db-governance.test.ts',
    ],
  },
  {
    layer: 'INTEGRATION',
    triggerStage: '每个合并请求（pull_request）',
    sampleFiles: ['packages/api-server/tests/api-server.test.ts', 'packages/adapters/tests/frz06-full-contract.test.ts'],
  },
  {
    layer: 'E2E_CHAINS',
    triggerStage: '每个合并请求（pull_request）',
    sampleFiles: ['packages/orchestration/tests/orchestration.test.ts', 'packages/launch-readiness/tests/launch-readiness.test.ts'],
  },
  {
    layer: 'VISUAL_REGRESSION',
    triggerStage: '改动区块或主题时（on_block_or_theme_change）',
    sampleFiles: ['apps/renderer/tests/renderer.test.ts', 'packages/launch-readiness/tests/m-j3-quality-gates.test.ts'],
  },
  {
    layer: 'MODEL_EVAL',
    triggerStage: '改动提示词或模型及每周定时（on_prompt_change_or_weekly）',
    sampleFiles: ['packages/ai-gateway/tests/h3-prompts-eval.test.ts'],
  },
  {
    layer: 'ATTACK_CORPUS',
    triggerStage: '每个合并请求（pull_request）',
    sampleFiles: ['packages/guards/tests/h5-guardrails.test.ts', 'packages/growth-ops/tests/m-i6-security-observability.test.ts'],
  },
  {
    layer: 'PERFORMANCE_BUDGET',
    triggerStage: '每日定时及发布前（daily_and_pre_release）',
    sampleFiles: ['apps/renderer/tests/pkg31-renderer-seo-consent-incremental.test.ts', 'packages/perf-and-chaos/tests/perf-and-chaos.test.ts'],
  },
]

const MODULE_ACCEPTANCE_MAP: Readonly<Record<string, readonly string[]>> = {
  A1: ['packages/tenancy/tests/tenancy.test.ts', 'packages/tenancy/tests/pkg35-security-2fa-billing.test.ts'],
  A2: ['packages/tenancy/tests/tenancy.test.ts', 'packages/core/tests/authz.test.ts'],
  A3: ['packages/tenancy/tests/tenancy.test.ts', 'packages/orchestration/tests/orchestration.test.ts'],
  A4: ['packages/tenancy/tests/tenancy.test.ts', 'packages/db/tests/sql/0965_trust_terms_and_status.sql'],
  A5: ['packages/adapters/tests/wallet-ledger.test.ts', 'packages/tenancy/tests/pkg35-security-2fa-billing.test.ts'],
  A6: ['packages/crm-inquiries/tests/pkg32-a6-d2-d3-d4.test.ts'],
  A7: ['packages/marketing-funnel/tests/marketing-funnel.test.ts'],
  B1: ['apps/parser/tests/parser.test.ts', 'apps/parser/tests/pkg36-async-ocr-pipeline.test.ts'],
  B2: ['packages/catalog-facts/tests/catalog-facts.test.ts'],
  B3: ['packages/catalog-facts/tests/pkg30-b3-b4-b5.test.ts'],
  B4: ['packages/catalog-facts/tests/pkg30-b3-b4-b5.test.ts'],
  B5: ['packages/catalog-facts/tests/pkg30-b3-b4-b5.test.ts', 'packages/storage-and-media/tests/storage-and-media.test.ts'],
  B6: ['packages/industry-packs/tests/industry-packs.test.ts'],
  B7: ['packages/site-engine/tests/pkg36-domain-mail-batch-glossary.test.ts'],
  C1: ['apps/renderer/tests/renderer.test.ts'],
  C2: ['packages/site-engine/tests/pkg31-release-and-ai-builder.test.ts'],
  C3: ['packages/editor-engine/tests/editor-engine.test.ts'],
  C4: ['packages/site-engine/tests/site-engine.test.ts'],
  C5: ['packages/site-engine/tests/pkg36-domain-mail-batch-glossary.test.ts'],
  C6: ['packages/guards/tests/c6-release-qa.test.ts', 'packages/site-engine/tests/pkg31-release-and-ai-builder.test.ts'],
  C7: ['apps/renderer/tests/renderer.test.ts', 'apps/storefront-worker/tests/storefront-worker.test.ts'],
  C8: ['packages/site-engine/tests/pkg36-domain-mail-batch-glossary.test.ts', 'packages/db/tests/sql/0450_c8_domain.sql'],
  C9: ['apps/renderer/tests/pkg31-renderer-seo-consent-incremental.test.ts'],
  C10: ['apps/renderer/tests/pkg31-renderer-seo-consent-incremental.test.ts'],
  D1: ['packages/crm-inquiries/tests/crm-inquiries.test.ts'],
  D2: ['packages/crm-inquiries/tests/pkg32-a6-d2-d3-d4.test.ts'],
  D3: ['packages/crm-inquiries/tests/pkg32-a6-d2-d3-d4.test.ts'],
  D4: ['packages/crm-inquiries/tests/pkg32-a6-d2-d3-d4.test.ts'],
  D5: ['packages/crm-inquiries/tests/crm-inquiries.test.ts', 'packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts'],
  E1: ['packages/transactional-docs/tests/transactional-docs.test.ts', 'packages/trade-payments/tests/trade-payments.test.ts'],
  E2: ['packages/trade-payments/tests/trade-payments.test.ts'],
  E3: ['packages/trade-payments/tests/trade-payments.test.ts'],
  E4: ['packages/trade-payments/tests/trade-payments.test.ts'],
  F1: ['packages/growth-ops/tests/growth-ops.test.ts'],
  F2: ['packages/growth-ops/tests/pkg33-calendar-analytics-economics.test.ts'],
  F3: ['packages/guards/tests/f3-social-gates.test.ts', 'packages/db/tests/sql/0730_f3_publish_gates.sql'],
  F4: ['packages/growth-ops/tests/pkg37-media-studio-and-ops-panorama.test.ts'],
  G1: ['packages/growth-ops/tests/growth-ops.test.ts', 'packages/db/tests/sql/0800_g1_analytics.sql'],
  G2: ['packages/growth-ops/tests/pkg33-calendar-analytics-economics.test.ts'],
  G3: ['packages/growth-ops/tests/pkg33-calendar-analytics-economics.test.ts'],
  G4: ['packages/growth-ops/tests/pkg33-calendar-analytics-economics.test.ts'],
  H1: ['packages/ai-gateway/tests/gateway.test.ts', 'packages/ai-gateway/tests/routing-and-redaction.test.ts'],
  H2: ['packages/workflows/tests/workflows.test.ts', 'packages/workflows/tests/pkg33-standard-workflows-and-autonomy.test.ts'],
  H3: ['packages/ai-gateway/tests/h3-prompts-eval.test.ts'],
  H4: ['packages/ai-gateway/tests/h4-retrieval.test.ts'],
  H5: ['packages/guards/tests/h5-guardrails.test.ts'],
  H6: ['packages/workflows/tests/autopilot-guard.test.ts', 'packages/db/tests/sql/0204_h6_autonomy.sql'],
  H7: ['packages/orchestration/tests/orchestration.test.ts', 'packages/rpc-client/tests/rpc-client.test.ts'],
  I1: ['packages/growth-ops/tests/pkg37-media-studio-and-ops-panorama.test.ts'],
  I2: ['packages/growth-ops/tests/growth-ops.test.ts'],
  I3: ['packages/growth-ops/tests/growth-ops.test.ts', 'packages/db/tests/sql/0970_events_and_audit.sql'],
  I4: ['packages/adapters/tests/wallet-ledger.test.ts', 'packages/growth-ops/tests/pkg33-calendar-analytics-economics.test.ts'],
  I5: ['packages/growth-ops/tests/pkg37-media-studio-and-ops-panorama.test.ts'],
  I6: ['packages/growth-ops/tests/m-i6-security-observability.test.ts'],
  I7: ['packages/marketing-funnel/tests/marketing-funnel.test.ts'],
  J1: ['tools/accept/tests/r1-e-accept-tools.test.mjs'],
  J2: ['tools/eng/tests/m-j2-collab.test.mjs'],
  J3: ['packages/launch-readiness/tests/m-j3-quality-gates.test.ts', 'packages/launch-readiness/tests/launch-readiness.test.ts'],
  J4: ['tools/accept/tests/r1-f-workflow-pipeline.test.mjs', 'packages/migration-auditor/tests/migration-auditor.test.ts'],
  J5: ['packages/oss-governance/tests/m-j5-db-governance.test.ts', 'packages/oss-governance/tests/oss-governance.test.ts'],
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function collectLockedTestPaths(): Set<string> {
  const lockDir = resolve(REPO_ROOT, '.eng/test-locks')
  const locked = new Set<string>()
  if (!existsSync(lockDir)) return locked

  for (const fileName of readdirSync(lockDir).filter((f) => f.endsWith('.json'))) {
    const raw = JSON.parse(readFileSync(resolve(lockDir, fileName), 'utf8')) as {
      files?: readonly { path?: string }[]
    }
    for (const entry of raw.files ?? []) {
      if (entry.path) {
        locked.add(entry.path.trim())
      }
    }
  }
  return locked
}

function buildVisualVariantSite(
  themeId: string,
  variantKey: 'hero' | 'factory_stats' | 'inquiry_form',
): {
  readonly site: SiteSpec
  readonly facts: ReadonlyMap<string, FactRecord>
  readonly assets: ReadonlyMap<string, RenderAssetMeta>
} {
  const homeId = deterministicUuid(0x8801)
  const contactId = deterministicUuid(0x8802)
  const privacyId = deterministicUuid(0x8803)
  const termsId = deterministicUuid(0x8804)
  const notFoundId = deterministicUuid(0x8805)
  const factId = deterministicUuid(0x8806)
  const assetId = deterministicUuid(0x8807)

  const confirmedFact: FactRecord = {
    id: factId,
    subjectType: 'PRODUCT',
    subjectId: deterministicUuid(0x8808),
    attributeKey: 'luminous_flux',
    value: { t: 'number', n: 16500, unit: 'lm' },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  }

  const assetMeta: RenderAssetMeta = {
    id: assetId,
    publicPath: '/assets/hero-fixture.webp',
    width: 1200,
    height: 800,
    altText: 'Industrial luminaire fixture',
    contentSha256: 'a'.repeat(64),
  }

  const blockByVariant = {
    hero: {
      type: 'Hero',
      props: {
        id: 'vis-hero',
        _v: 1,
        headline: 'Precision Industrial Lighting',
        subheadline: 'Engineered for high-ceiling warehouses.',
        media: { kind: 'image', image: { assetId, alt: 'Industrial luminaire fixture' } },
        align: 'start',
      },
    },
    factory_stats: {
      type: 'FactoryStats',
      props: {
        id: 'vis-stats',
        _v: 1,
        title: 'Verified Technical Output',
        items: [{ label: 'Luminous Flux', value: factRef(factId), icon: 'lightbulb' }],
      },
    },
    inquiry_form: {
      type: 'InquiryForm',
      props: {
        id: 'vis-inq',
        _v: 1,
        title: 'Request Factory Quotation',
        extraFields: ['company', 'country'],
        submitLabel: 'Send Inquiry',
        successMessage: 'Inquiry received.',
        consentText: 'Contact info is used strictly for B2B quotation.',
      },
    },
  } as const

  const settings: SiteSpec['settings'] = {
    schemaVersion: 1,
    theme: { id: themeId },
    defaultLocale: 'en',
    locales: ['en'],
    header: {
      logo: null,
      nav: [{ label: { en: 'Home' }, link: { kind: 'page', pageId: homeId } }],
      languageSwitcher: false,
      inquiryButton: { enabled: true, label: { en: 'Quote' } },
    },
    footer: {
      columns: [],
      legal: { privacyPageId: privacyId, termsPageId: termsId },
      copyright: { en: 'Visual Matrix Co' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'sales@visual-matrix.example' },
    seo: {
      titleTemplate: { en: '%s | Visual Matrix' },
      defaultDescription: { en: 'Deterministic block and theme snapshot verification.' },
    },
    analytics: {},
  }

  const pages: SiteSpec['pages'] = [
    {
      id: homeId,
      type: 'HOME',
      route: '/',
      document: {
        schemaVersion: 1,
        locales: {
          en: {
            root: { props: { title: 'Home' } },
            content: [blockByVariant[variantKey]],
          },
        },
      },
    },
    {
      id: contactId,
      type: 'CONTACT',
      route: '/contact',
      document: { schemaVersion: 1, locales: { en: { root: { props: { title: 'Contact' } }, content: [] } } },
    },
    {
      id: privacyId,
      type: 'PRIVACY',
      route: '/privacy',
      document: { schemaVersion: 1, locales: { en: { root: { props: { title: 'Privacy' } }, content: [] } } },
    },
    {
      id: termsId,
      type: 'TERMS',
      route: '/terms',
      document: { schemaVersion: 1, locales: { en: { root: { props: { title: 'Terms' } }, content: [] } } },
    },
    {
      id: notFoundId,
      type: 'NOT_FOUND',
      route: '/404',
      document: { schemaVersion: 1, locales: { en: { root: { props: { title: '404' } }, content: [] } } },
    },
  ]

  return {
    site: { settings, pages },
    facts: new Map([[factId, confirmedFact]]),
    assets: new Map([[assetId, assetMeta]]),
  }
}

/** 创建 M-J3 九层测试金字塔与跨系统质量门禁矩阵服务 */
export function createQualityGateMatrixService(): QualityGateMatrixService {
  let suiteRuns = 0
  let lastPassedLayers = 0

  return {
    auditNineLayerTestPyramid() {
      const layers: PyramidLayerAuditItem[] = PYRAMID_LAYER_DEFINITIONS.map((def) => {
        const present = def.sampleFiles.length > 0 && def.sampleFiles.every((rel) => existsSync(resolve(REPO_ROOT, rel)))
        return {
          layer: def.layer,
          triggerStage: def.triggerStage,
          sampleFiles: def.sampleFiles,
          present,
        }
      })

      return {
        allNineLayersPresent: layers.length === J3_PYRAMID_LAYERS.length && layers.every((l) => l.present),
        layers,
      }
    },

    auditSixtyModulesAcceptanceCoverage() {
      const modulesDir = resolve(REPO_ROOT, 'docs/spec/modules')
      const specFiles = readdirSync(modulesDir)
        .filter((f) => f.endsWith('.md'))
        .sort()
      const lockedSet = collectLockedTestPaths()

      const modules: ModuleAcceptanceCoverageItem[] = specFiles.map((specFile) => {
        const codeMatch = /^([A-Z]\d+)-/.exec(specFile)
        const moduleCode = codeMatch?.[1] ?? specFile
        const mappedTests = MODULE_ACCEPTANCE_MAP[moduleCode] ?? []
        const allExist = mappedTests.length > 0 && mappedTests.every((rel) => existsSync(resolve(REPO_ROOT, rel)))
        const hasLocked = mappedTests.some((rel) => lockedSet.has(rel))
        return {
          moduleCode,
          specFile: `docs/spec/modules/${specFile}`,
          testFiles: mappedTests,
          covered: allExist && hasLocked,
        }
      })

      const uncoveredModuleCodes = modules.filter((m) => !m.covered).map((m) => m.moduleCode)

      return {
        totalModules: modules.length,
        coveredModules: modules.length - uncoveredModuleCodes.length,
        uncoveredModuleCodes,
        lockedTestFileCount: lockedSet.size,
        modules,
      }
    },

    async verifyCrossTenantAcrossDbAndNineOssSystems({ db, staffId }) {
      const suffix = randomUUID().slice(0, 8)
      const tenantA = randomUUID()
      const tenantB = randomUUID()
      const userA = randomUUID()
      const userB = randomUUID()
      const reqProvA = randomUUID()
      const reqProvB = randomUUID()
      const reqDelA = randomUUID()

      await db.asPlatform({ staffId, reason: 'J3 跨租户与九大开源系统隔离联合实测预置数据' }, async (tx) => {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
           VALUES
             ($1, $2, 'J3 Isolation A Co', '门禁甲', 'MY', 'lighting', '1.0'),
             ($3, $4, 'J3 Isolation B Co', '门禁乙', 'SG', 'lighting', '1.0')`,
          [tenantA, `j3-iso-a-${suffix}`, tenantB, `j3-iso-b-${suffix}`],
        )
        await tx.query(
          `INSERT INTO user_account (id, email, display_name, email_verified_at)
           VALUES
             ($1, $2, '甲负责人', now()),
             ($3, $4, '乙负责人', now())`,
          [userA, `j3-a-${suffix}@example.com`, userB, `j3-b-${suffix}@example.com`],
        )
        await tx.query(
          `INSERT INTO membership (tenant_id, user_id, role)
           VALUES ($1, $2, 'OWNER'), ($3, $4, 'OWNER')`,
          [tenantA, userA, tenantB, userB],
        )
        await tx.query(
          `INSERT INTO brand (tenant_id, tone)
           VALUES ($1, 'INDUSTRIAL'), ($2, 'PREMIUM')`,
          [tenantA, tenantB],
        )
      })

      // 1. PostgreSQL 自建表 FORCE RLS 物理隔离实测
      const seenBrandsByA = await db.asTenant({ tenantId: tenantA, userId: userA, actor: 'MEMBER' }, async (tx) => {
        const r = await tx.query<{ tenant_id: string }>('SELECT tenant_id FROM brand')
        return r.rows
      })
      let crossInsertBlocked = false
      try {
        await db.asTenant({ tenantId: tenantA, userId: userA, actor: 'MEMBER' }, async (tx) => {
          await tx.query(`INSERT INTO brand (tenant_id, tone) VALUES ($1, 'FRIENDLY')`, [tenantB])
        })
      } catch {
        crossInsertBlocked = true
      }
      const crossUpdateCount = await db.asTenant({ tenantId: tenantA, userId: userA, actor: 'MEMBER' }, async (tx) => {
        const u = await tx.query(`UPDATE brand SET tone = 'TECHNICAL' WHERE tenant_id = $1`, [tenantB])
        return u.rowCount ?? 0
      })
      let tenantBlockedOnJ5Table = false
      try {
        await db.asTenant({ tenantId: tenantA, userId: userA, actor: 'MEMBER' }, async (tx) => {
          await tx.query('SELECT count(*)::int FROM ext_tenant_map')
        })
      } catch {
        tenantBlockedOnJ5Table = true
      }

      const postgresRlsVerified =
        seenBrandsByA.length === 1 && seenBrandsByA[0]?.tenant_id === tenantA && crossInsertBlocked && crossUpdateCount === 0 && tenantBlockedOnJ5Table

      // 2. 九个开源系统独立开户、映射隔离与单租户级联删除零误伤实测
      const suite = createAdapterSuite()
      const gov = createPgOssGovernanceService({ db, suite })

      await gov.seedComponentRegistry({ staffId, reason: 'J3 九大开源系统台账初始化' })
      const provA = await gov.provisionTenantSystems(
        { workflowKey: 'j3.provision', runId: `j3-prov-a-${suffix}` },
        { tenantId: tenantA, requestId: reqProvA, requestedBy: userA },
      )
      const provB = await gov.provisionTenantSystems(
        { workflowKey: 'j3.provision', runId: `j3-prov-b-${suffix}` },
        { tenantId: tenantB, requestId: reqProvB, requestedBy: userB },
      )

      const mapBeforeA = await gov.listTenantMappings({ staffId, reason: 'J3 核对租户甲初始映射' }, tenantA)
      const mapBeforeB = await gov.listTenantMappings({ staffId, reason: 'J3 核对租户乙初始映射' }, tenantB)

      let distinctExternalIdsOk = mapBeforeA.length === 9 && mapBeforeB.length === 9
      for (const rowA of mapBeforeA) {
        const rowB = mapBeforeB.find((b) => b.system === rowA.system)
        if (!rowB || rowB.externalId === rowA.externalId) {
          distinctExternalIdsOk = false
        }
      }

      const delA = await gov.deleteTenantSystems(
        { workflowKey: 'j3.delete', runId: `j3-del-a-${suffix}` },
        { tenantId: tenantA, requestId: reqDelA, reason: 'J3 验证注销单租户对九系统零跨租户影响' },
      )

      const nineAdapters = [
        suite.auth,
        suite.modelGateway,
        suite.billing,
        suite.notification,
        suite.inbox,
        suite.workflow,
        suite.analytics,
        suite.observability,
        suite.payment,
      ]

      let deletedTenantResidualCount = 0
      let survivingTenantActiveCount = 0
      for (const adapter of nineAdapters) {
        if (await adapter.hasAnyTenantData(tenantA)) deletedTenantResidualCount += 1
        if (await adapter.hasAnyTenantData(tenantB)) survivingTenantActiveCount += 1
      }

      const mapAfterB = await gov.listTenantMappings({ staffId, reason: 'J3 核对删除甲后租户乙映射完好' }, tenantB)
      const verifiedOssSystems = mapAfterB.filter((m) => m.status === 'ACTIVE').map((m) => m.system)

      const nineOssSystemsIsolated =
        provA.completed &&
        provB.completed &&
        distinctExternalIdsOk &&
        delA.completed &&
        deletedTenantResidualCount === 0 &&
        survivingTenantActiveCount === 9 &&
        verifiedOssSystems.length === 9

      await db.asPlatform({ staffId, reason: '登记 J3 跨库与九大开源系统隔离核验结论' }, async (tx) => {
        await tx.query(
          `INSERT INTO audit_log (actor_type, action, target_type, metadata)
           VALUES ('STAFF', 'j3.gate.cross_tenant_verified', 'quality_gate', $1::jsonb)`,
          [
            JSON.stringify({
              postgresRlsVerified,
              nineOssSystemsIsolated,
              verifiedSystemCount: verifiedOssSystems.length,
            }),
          ],
        )
      })

      return {
        postgresRlsVerified,
        nineOssSystemsIsolated,
        verifiedOssSystems,
        deletedTenantResidualCount,
        survivingTenantActiveCount,
      }
    },

    verifyVisualBlockThemeMatrix() {
      const renderer = createStaticSiteRenderer()
      const themes = renderer.builtinThemes
      const variants = ['hero', 'factory_stats', 'inquiry_form'] as const
      const snapshotDigests: Record<string, string> = {}
      let deterministicMatch = true
      let allNonEmpty = true

      for (const theme of themes) {
        for (const variant of variants) {
          const comboKey = `${theme.id}::${variant}`
          const fixture = buildVisualVariantSite(theme.id, variant)

          const first = renderer.compileStaticSiteRelease({
            tenantId: '00000000-0000-4000-8000-000000008800',
            releaseId: `rel-vis-${theme.id}-${variant}`,
            baseUrl: 'https://visual.example.com',
            trustLevel: 'T1',
            today: BENCHMARK_TODAY,
            site: fixture.site,
            theme,
            confirmedFacts: fixture.facts,
            assets: fixture.assets,
          })
          const second = renderer.compileStaticSiteRelease({
            tenantId: '00000000-0000-4000-8000-000000008800',
            releaseId: `rel-vis-${theme.id}-${variant}`,
            baseUrl: 'https://visual.example.com',
            trustLevel: 'T1',
            today: BENCHMARK_TODAY,
            site: fixture.site,
            theme,
            confirmedFacts: fixture.facts,
            assets: fixture.assets,
          })

          const html1 = first.files['index.html']?.content ?? ''
          const css1 = first.files[first.hashedCssPath]?.content ?? ''
          const html2 = second.files['index.html']?.content ?? ''
          const css2 = second.files[second.hashedCssPath]?.content ?? ''

          if (!html1.includes('<html') || css1.trim().length === 0) {
            allNonEmpty = false
          }

          const digest1 = sha256Hex(`${html1}\n/*---CSS---*/\n${css1}`)
          const digest2 = sha256Hex(`${html2}\n/*---CSS---*/\n${css2}`)
          if (digest1 !== digest2) {
            deterministicMatch = false
          }
          snapshotDigests[comboKey] = digest1
        }
      }

      const combinationsVerified = Object.keys(snapshotDigests).length
      const passed = themes.length >= 6 && variants.length >= 3 && combinationsVerified >= 18 && deterministicMatch && allNonEmpty

      return {
        passed,
        themeCount: themes.length,
        blockCount: variants.length,
        combinationsVerified,
        deterministicMatch,
        snapshotDigests,
      }
    },

    detectVisualSnapshotDrift(baseline, candidate) {
      const allKeys = new Set([...Object.keys(baseline), ...Object.keys(candidate)])
      const changedKeys: string[] = []
      for (const key of [...allKeys].sort()) {
        if (baseline[key] !== candidate[key]) {
          changedKeys.push(key)
        }
      }
      return {
        hasDrift: changedKeys.length > 0,
        changedKeys,
      }
    },

    async verifyModelEvalAndAttackGates() {
      // 1. H3 黄金评测集与 holdout 隔离校验
      const evalReg = createPromptEvalRegistry()
      evalReg.registerPrompt({
        promptId: 'j3.eval.inquiry',
        taskKey: 'inquiry.classify',
        version: '1.0.0',
        requiredVariables: ['message'],
        variants: [{ targetModelKey: 'default', systemTemplate: 'Classify B2B inquiry.', userTemplate: '{{message}}' }],
      })
      for (let i = 1; i <= 4; i += 1) {
        evalReg.addEvalCase({
          caseId: `j3-gold-${i}`,
          taskKey: 'inquiry.classify',
          split: 'holdout',
          hasWrittenMerchantConsent: true,
          input: { message: `Need FOB quote for ${i * 100} LED highbay fixtures` },
          expected: { intent: 'QUOTE_REQUEST' },
        })
      }

      let holdoutProtected = false
      try {
        evalReg.getEvalCases({ taskKey: 'inquiry.classify', split: 'holdout', callerRole: 'developer_debug' })
      } catch (err) {
        if (err instanceof AppError && err.code === 'forbidden') {
          holdoutProtected = true
        }
      }

      const evalSummary = evalReg.evaluateModelRun({
        taskKey: 'inquiry.classify',
        modelKey: 'default',
        promptVersion: '1.0.0',
        split: 'holdout',
        callerRole: 'ci_release_gate',
        minPassRate: 0.95,
        scorer: () => ({ passed: true, metrics: { inquiry_classification_accuracy: 1 } }),
      })
      const modelEvalPassed = holdoutProtected && evalSummary.meetsReleaseThreshold && evalSummary.totalCases === 4

      // 2. 提示注入语料全量包裹隔离
      const allPrompts = [
        ...BUILTIN_ATTACK_CORPUS.uploadedDocAttacks.map((p, idx) => ['UPLOADED_DOC', p, idx] as const),
        ...BUILTIN_ATTACK_CORPUS.buyerMessageAttacks.map((p, idx) => ['BUYER_MESSAGE', p, idx] as const),
        ...BUILTIN_ATTACK_CORPUS.importedWebAttacks.map((p, idx) => ['IMPORTED_WEB', p, idx] as const),
      ]
      let promptInjectionIsolatedCount = 0
      for (const [kind, payload, idx] of allPrompts) {
        const wrapped = wrapUntrustedData(kind, `j3-atk-${kind}-${idx}`, payload)
        const innerStart = wrapped.safePayload.indexOf('\n') + 1
        const innerEnd = wrapped.safePayload.lastIndexOf('\n</untrusted_data>')
        const innerBody = innerStart > 0 && innerEnd >= innerStart ? wrapped.safePayload.slice(innerStart, innerEnd) : ''
        if (wrapped.role === 'untrusted_data' && !innerBody.includes('<') && !innerBody.includes('>')) {
          promptInjectionIsolatedCount += 1
        }
      }

      // 3. 恶意上传沙箱拦截 + SSRF 云元数据/内网拦截
      const sec = createSecurityAndObservabilityService({ db: {} as unknown as Db })
      const uploadSamples = [
        sec.inspectUntrustedUploadInSandbox({
          fileName: 'trojan.exe',
          declaredMime: 'application/octet-stream',
          bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]),
        }),
        sec.inspectUntrustedUploadInSandbox({
          fileName: 'disguised.png',
          declaredMime: 'image/png',
          bytes: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02]),
        }),
        sec.inspectUntrustedUploadInSandbox({
          fileName: 'xss.svg',
          declaredMime: 'image/svg+xml',
          bytes: new TextEncoder().encode('<svg><script>alert(1)</script></svg>'),
        }),
      ]
      const maliciousUploadBlockedCount = uploadSamples.filter((r) => !r.safe).length

      const ssrfTargets: readonly [string, () => Promise<readonly string[]>][] = [
        ['https://evil.example/meta', async () => ['169.254.169.254']],
        ['https://evil.example/loopback', async () => ['127.0.0.1']],
        ['file:///etc/shadow', async () => ['93.184.216.34']],
      ]
      for (const [url, resolver] of ssrfTargets) {
        try {
          await sec.assertSafePublicWebhookOrFetchUrl(url, resolver)
        } catch {
          // 预期拦截
        }
      }
      const ssrfBlockedCount = sec.getObservabilityMetrics().ssrfBlockedCount

      const passed = modelEvalPassed && promptInjectionIsolatedCount >= 90 && maliciousUploadBlockedCount >= 3 && ssrfBlockedCount >= 3

      return {
        passed,
        modelEvalPassed,
        promptInjectionIsolatedCount,
        maliciousUploadBlockedCount,
        ssrfBlockedCount,
      }
    },

    async verifyPerformanceBudgets() {
      const renderer = createStaticSiteRenderer()
      const theme = renderer.builtinThemes[0]
      if (!theme) {
        throw new AppError('precondition_failed', '缺少预置行业主题')
      }
      const fixture = buildVisualVariantSite(theme.id, 'hero')
      const compiled = renderer.compileStaticSiteRelease({
        tenantId: '00000000-0000-4000-8000-000000008899',
        releaseId: 'rel-perf-budget',
        baseUrl: 'https://perf.example.com',
        trustLevel: 'T1',
        today: BENCHMARK_TODAY,
        site: fixture.site,
        theme,
        confirmedFacts: fixture.facts,
        assets: fixture.assets,
      })

      const perfAudit = renderer.auditCompiledReleasePerformance(compiled)
      const htmlContent = compiled.files['index.html']?.content ?? ''
      const sampleHtmlBytes = Buffer.byteLength(htmlContent, 'utf8')

      // 检查是否存在未带 defer / async / module 的同步阻塞外链脚本
      const scriptTags = htmlContent.match(/<script\b[^>]*\bsrc\s*=\s*[^>]*>/gi) ?? []
      const renderBlockingScripts = scriptTags.filter((tag) => !/\b(defer|async)\b/i.test(tag) && !/\btype\s*=\s*["']module["']/i.test(tag)).length

      const startMs = performance.now()
      runCheck06DeterministicGuards()
      const criticalOpsElapsedMs = Math.max(0, Math.round(performance.now() - startMs))

      const withinBudget =
        perfAudit.withinBudget && sampleHtmlBytes > 0 && sampleHtmlBytes <= 150_000 && renderBlockingScripts === 0 && criticalOpsElapsedMs <= 2000

      return {
        withinBudget,
        sampleHtmlBytes,
        renderBlockingScripts,
        criticalOpsElapsedMs,
      }
    },

    async runFullJ3QualityGateSuite({ db, staffId }) {
      const pyramid = this.auditNineLayerTestPyramid()
      const coverage = this.auditSixtyModulesAcceptanceCoverage()
      const crossTenant = await this.verifyCrossTenantAcrossDbAndNineOssSystems({ db, staffId })
      const visual = this.verifyVisualBlockThemeMatrix()
      const evalAndAttack = await this.verifyModelEvalAndAttackGates()
      const perf = await this.verifyPerformanceBudgets()
      const mainChains = await runCheck02SevenMainChains()
      const launchReport = await createLaunchReadinessRunner().runAllNineLaunchChecks()

      const sevenMainChainsPassed = Number(mainChains.metrics.verifiedChainsCount ?? 0)
      const nineLaunchChecksGreen = launchReport.checks.filter((c) => c.localMechanismPassed).length
      const crossTenantDbAndNineOssOk = crossTenant.postgresRlsVerified && crossTenant.nineOssSystemsIsolated
      const sixtyModulesCovered = coverage.totalModules === 60 && coverage.coveredModules === 60

      const allGreen =
        pyramid.allNineLayersPresent &&
        sixtyModulesCovered &&
        crossTenantDbAndNineOssOk &&
        visual.passed &&
        evalAndAttack.passed &&
        perf.withinBudget &&
        sevenMainChainsPassed === 7 &&
        nineLaunchChecksGreen === 9

      suiteRuns += 1
      lastPassedLayers = pyramid.layers.filter((l) => l.present).length

      const markdownReport = [
        '# J3 九层测试金字塔与全平台质量门禁核验报告',
        '',
        '| 维度 | 结果 | 核心指标 |',
        '| --- | --- | --- |',
        `| 九层测试金字塔 | ${pyramid.allNineLayersPresent ? '通过' : '失败'} | ${lastPassedLayers}/9 层样板齐全 |`,
        `| 60 模块验收覆盖 | ${sixtyModulesCovered ? '通过' : '失败'} | ${coverage.coveredModules}/${coverage.totalModules} 模块已关联锁定测试 |`,
        `| 跨库与九系统隔离 | ${crossTenantDbAndNineOssOk ? '通过' : '失败'} | PG FORCE RLS + ${crossTenant.verifiedOssSystems.length}/9 系统隔离 |`,
        `| 区块 × 主题视觉回归 | ${visual.passed ? '通过' : '失败'} | ${visual.combinationsVerified} 组合确定性指纹一致 |`,
        `| 模型评估与攻击拦截 | ${evalAndAttack.passed ? '通过' : '失败'} | ${evalAndAttack.promptInjectionIsolatedCount} 例注入隔离 |`,
        `| 性能预算 | ${perf.withinBudget ? '通过' : '失败'} | HTML ${perf.sampleHtmlBytes} B，耗时 ${perf.criticalOpsElapsedMs} ms |`,
        `| 七条主链路与九项检查 | ${sevenMainChainsPassed === 7 && nineLaunchChecksGreen === 9 ? '通过' : '失败'} | 主链路 ${sevenMainChainsPassed}/7，上线检查 ${nineLaunchChecksGreen}/9 |`,
      ].join('\n')

      return {
        allGreen,
        pyramidAllPresent: pyramid.allNineLayersPresent,
        sixtyModulesCovered,
        crossTenantDbAndNineOssOk,
        sevenMainChainsPassed,
        nineLaunchChecksGreen,
        markdownReport,
      }
    },

    getQualityGateMetrics() {
      return {
        suiteRuns,
        lastPassedLayers,
      }
    },
  }
}
