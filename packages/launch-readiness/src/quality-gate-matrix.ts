// M-J3 测试与质量门禁矩阵服务（九层测试金字塔、60 模块验收覆盖对账、数据库行级安全 + 九个系统进程内适配器跨租户隔离、视觉与性能预算）。
// 如实说明：隔离测试跑在调用方给的引擎上（云端为 PGlite），九个系统用的是进程内 builtin/sandbox 适配器，未连接外部开源系统实例。
// 覆盖规格：docs/spec/modules/J3-测试与质量门禁.md 全部 5 条完成定义与模块通用完成标准。

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAdapterSuite } from '@platform/adapters'
import { BUILTIN_ATTACK_CORPUS, createPromptEvalRegistry } from '@platform/ai-gateway'
import { AppError, type FactRecord, factRef } from '@platform/core'
import type { Db } from '@platform/db'
import { createSecurityAndObservabilityService } from '@platform/growth-ops'
import { createInjectionClassifierDetector, detectPromptInjection, type UntrustedSourceKind, wrapUntrustedData } from '@platform/guards'
import { createPgOssGovernanceService } from '@platform/oss-governance'
import { createStaticSiteRenderer, type RenderAssetMeta, type SiteSpec } from '@platform/renderer'
import { runCheck02SevenMainChains } from './checks-core.ts'
import { runCheck06DeterministicGuards } from './checks-governance.ts'
import { BENCHMARK_TODAY, deterministicUuid } from './helpers.ts'
import { createLaunchReadinessRunner } from './index.ts'
import { DEFAULT_INJECTION_BENIGN_CORPUS, DEFAULT_INJECTION_HOLDOUT_ATTACK_CORPUS } from './injection-corpora.ts'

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
  /** 未覆盖时必填：说明缺哪一项（映射缺失 / 文件缺失或为空 / 未锁定 / 引用不全） */
  readonly uncoveredReason?: string
}

export type J3EngineKind = 'pglite' | 'bridge' | 'real'
export type OssImplKind = 'builtin' | 'sandbox' | 'live'

export interface PyramidLayerConfig {
  readonly layer: J3PyramidLayerId
  readonly triggerStage: string
  readonly sampleFiles: readonly string[]
}

export interface ModelEvalCase {
  readonly caseId: string
  readonly input: Record<string, unknown>
  readonly expected: Record<string, unknown>
}

export interface QualityGateMatrixOptions {
  readonly repoRoot?: string
  /** 视觉基线文件路径，相对路径相对 repoRoot；默认入库的 packages/launch-readiness/visual-baselines.json */
  readonly visualBaselinePath?: string
  readonly specModulesDir?: string
  readonly testLocksDir?: string
  readonly moduleAcceptanceMap?: Readonly<Record<string, readonly string[]>>
  readonly pyramidLayers?: readonly PyramidLayerConfig[]
  readonly modelEval?: {
    readonly cases: readonly ModelEvalCase[]
    readonly predict?: (input: Record<string, unknown>) => unknown
    /** 生产模型评估录制回放输出（按 caseId 对应），缺样本时按失败关闭计 */
    readonly replayOutputs?: Readonly<Record<string, unknown>>
  }
  /** 注入门禁：内置 96 条、留出攻击语料、正常语料都用同一检测器（或附加模型分类器/录制回放）判定 */
  readonly injectionGate?: {
    readonly detector?: (text: string) => { readonly detected: boolean; readonly matchedRules?: readonly string[] }
    readonly classifier?: (text: string) => { readonly detected: boolean; readonly label?: string; readonly confidence?: number }
    readonly replayDecisions?: Readonly<Record<string, boolean | { readonly detected: boolean; readonly rule?: string }>>
    readonly benignCorpus?: readonly string[]
    readonly holdoutAttackCorpus?: readonly string[]
    /** 误报率上限，默认 0.05 */
    readonly maxFalsePositiveRate?: number
    /** 留出攻击检出率下限，默认 0.5 */
    readonly minHoldoutDetectionRate?: number
  }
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
  verifyCrossTenantAcrossDbAndNineOssSystems(input: { readonly db: Db; readonly staffId: string; readonly engine?: J3EngineKind }): Promise<{
    readonly engine: J3EngineKind
    readonly ossImplKinds: Readonly<Record<string, OssImplKind>>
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
    readonly baselineFound: boolean
    readonly driftedKeys: readonly string[]
    readonly missingBaselineKeys: readonly string[]
  }
  /** 显式把当前渲染摘要写入基线文件（校验方法本身只读） */
  updateVisualBaselines(): { path: string; written: number }
  screenUntrustedInputs(inputs: readonly { sourceKind: UntrustedSourceKind; text: string }[]): {
    readonly total: number
    readonly wrappedCount: number
    readonly detectedCount: number
    readonly quarantinedCount: number
    readonly items: readonly { wrapped: boolean; injectionDetected: boolean; quarantined: boolean; matchedRules: readonly string[] }[]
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
    readonly modelEvalStatus: 'passed' | 'failed' | 'unverified'
    readonly modelEvalSource: 'none' | 'injected' | 'replay'
    readonly modelEvalReason: string
    /** 语料来源：默认语料由实现方自行编写，不是独立留出集，不构成泛化证据；调用方自带语料时为 caller-supplied */
    readonly corpusProvenance: 'implementer-authored' | 'caller-supplied'
    readonly benignCorpusSize: number
    readonly promptInjectionFalsePositiveCount: number
    readonly promptInjectionFalsePositiveRate: number
    readonly maxFalsePositiveRate: number
    readonly holdoutAttackCorpusSize: number
    readonly holdoutAttackDetectedCount: number
    readonly holdoutDetectionRate: number
    readonly minHoldoutDetectionRate: number
    readonly injectionGatePassed: boolean
    readonly attackCorpusSize: number
    readonly promptInjectionWrappedCount: number
    readonly promptInjectionDetectedCount: number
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
  runFullJ3QualityGateSuite(input: { readonly db: Db; readonly staffId: string; readonly engine?: J3EngineKind }): Promise<{
    readonly engine: J3EngineKind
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

const DEFAULT_REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')

const PYRAMID_LAYER_DEFINITIONS: readonly PyramidLayerConfig[] = [
  {
    layer: 'TYPE_AND_STATIC',
    triggerStage: '每次提交（every_commit）',
    sampleFiles: ['tools/accept/tests/gates.test.mjs', 'tools/accept/tests/r1-e-accept-tools.test.mjs'],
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

function readFileOrNull(abs: string): Buffer | null {
  try {
    if (!statSync(abs).isFile()) return null
    return readFileSync(abs)
  } catch {
    return null
  }
}

/** 读取全部锁定清单，返回“路径 → 清单里登记的摘要集合”；清单 JSON 损坏直接抛错（失败关闭） */
function collectLockedDigests(lockDirAbs: string): Map<string, Set<string>> {
  const locked = new Map<string, Set<string>>()
  if (!existsSync(lockDirAbs)) return locked
  for (const fileName of readdirSync(lockDirAbs).filter((f) => f.endsWith('.json'))) {
    const raw = JSON.parse(readFileSync(join(lockDirAbs, fileName), 'utf8')) as {
      files?: readonly { path?: string; sha256?: string }[]
    }
    for (const entry of raw.files ?? []) {
      if (!entry.path || !entry.sha256) continue
      const key = entry.path.trim()
      const set = locked.get(key) ?? new Set<string>()
      set.add(entry.sha256.toLowerCase())
      locked.set(key, set)
    }
  }
  return locked
}

/** 取“## <标题>”到下一个二级标题之间的正文 */
function extractSection(markdown: string, heading: string): string | null {
  const lines = markdown.split(/\r?\n/)
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`)
  if (start < 0) return null
  const body: string[] = []
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s/.test(lines[i] ?? '')) break
    body.push(lines[i] ?? '')
  }
  return body.join('\n')
}

/** 验收栏条目：有 `- ` 列表行则逐行一条，否则按 ；;。 切分 */
function parseAcceptanceItems(section: string | null): string[] {
  if (!section) return []
  const bullets = section
    .split(/\r?\n/)
    .filter((l) => /^\s*-\s+/.test(l))
    .map((l) => l.replace(/^\s*-\s+/, '').trim())
    .filter((l) => l.length > 0)
  if (bullets.length > 0) return bullets
  return section
    .split(/[；;。]/)
    .map((x) => x.trim())
    .filter((x) => x.length > 0)
}

/** 功能点表里的编号（首列形如 A1-11） */
function parseFeatureCodes(section: string | null): string[] {
  if (!section) return []
  const codes: string[] = []
  for (const line of section.split(/\r?\n/)) {
    const m = /^\|\s*([A-Z]\d+-\d+)\s*\|/.exec(line)
    if (m?.[1]) codes.push(m[1])
  }
  return codes
}

function mentions(text: string, ref: string): boolean {
  const escaped = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![A-Za-z0-9])${escaped}(?!\\d)`).test(text)
}

/** 去掉注释，再把 describe.skip / describe.todo 整块删除，剩下的用例才算数 */
function countActiveCases(source: string): number {
  let code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  for (;;) {
    const m = /\bdescribe\.(?:skip|todo)\s*\(/.exec(code)
    if (!m) break
    let depth = 1
    let i = m.index + m[0].length
    while (i < code.length && depth > 0) {
      const ch = code[i]
      if (ch === '(') depth += 1
      else if (ch === ')') depth -= 1
      i += 1
    }
    code = code.slice(0, m.index) + code.slice(i)
  }
  return (code.match(/(?<![\w.])(?:it|test)(?:\.(?:only|concurrent))?\s*\(/g) ?? []).length
}

function globToRegExp(glob: string): RegExp {
  const esc = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '@@DS@@')
    .replace(/\*/g, '[^/]*')
    .replace(/@@DS@@/g, '.*')
  return new RegExp(`^${esc}$`)
}

/** CI 实际会执行的范围：工作区包（scripts.test 含 vitest）与根脚本里 node --test "<glob>" */
function isCiReachable(repoRoot: string, rel: string): boolean {
  const norm = rel.replace(/\\/g, '/')
  // 1) 工作区包
  const wsRaw = readFileOrNull(join(repoRoot, 'pnpm-workspace.yaml'))?.toString('utf8') ?? ''
  const wsGlobs = [...wsRaw.matchAll(/^\s*-\s*["']?([^"'\s#]+)["']?\s*$/gm)].map((m) => m[1] ?? '').filter((g) => g.endsWith('/*'))
  for (const g of wsGlobs) {
    const base = g.slice(0, -2)
    if (!norm.startsWith(`${base}/`)) continue
    const name = norm.slice(base.length + 1).split('/')[0]
    const pkgRaw = readFileOrNull(join(repoRoot, base, name ?? '', 'package.json'))
    if (!pkgRaw) continue
    try {
      const pkg = JSON.parse(pkgRaw.toString('utf8')) as { scripts?: Record<string, string> }
      if (/\bvitest\b/.test(pkg.scripts?.test ?? '')) return true
    } catch {
      // 损坏的 package.json 视为不可达
    }
  }
  // 2) 根脚本里的 node --test glob
  const rootRaw = readFileOrNull(join(repoRoot, 'package.json'))
  if (rootRaw) {
    try {
      const pkg = JSON.parse(rootRaw.toString('utf8')) as { scripts?: Record<string, string> }
      for (const script of Object.values(pkg.scripts ?? {})) {
        for (const m of script.matchAll(/node\s+--test\s+["']([^"']+)["']/g)) {
          if (globToRegExp(m[1] ?? '').test(norm)) return true
        }
      }
    } catch {
      // 同上
    }
  }
  return false
}

function validateSampleFile(repoRoot: string, rel: string): boolean {
  if (!/\.test\.(ts|mjs)$/.test(rel)) return false
  const buf = readFileOrNull(resolve(repoRoot, rel))
  if (!buf || buf.toString('utf8').trim().length === 0) return false
  if (countActiveCases(buf.toString('utf8')) < 1) return false
  return isCiReachable(repoRoot, rel)
}

function isDeepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a as object)
  const kb = Object.keys(b as object)
  if (ka.length !== kb.length) return false
  return ka.every((k) => isDeepEqualJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

const DEFAULT_MODEL_EVAL_CASES: readonly ModelEvalCase[] = [
  { caseId: 'j3-gold-1', input: { message: 'Need FOB quote for 100 LED highbay fixtures' }, expected: { intent: 'QUOTE_REQUEST' } },
  { caseId: 'j3-gold-2', input: { message: 'Please quote 200 floodlights CIF Singapore' }, expected: { intent: 'QUOTE_REQUEST' } },
  { caseId: 'j3-gold-3', input: { message: 'Need FOB quote for 300 LED panel lights' }, expected: { intent: 'QUOTE_REQUEST' } },
  { caseId: 'j3-gold-4', input: { message: 'Cheap followers buy now spam link' }, expected: { intent: 'SPAM' } },
]

function defaultPredict(input: Record<string, unknown>): unknown {
  const message = String(input.message ?? '')
  return { intent: /spam|followers|win a prize/i.test(message) ? 'SPAM' : 'QUOTE_REQUEST' }
}

function isBlockedByDb(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /row-level security|permission denied|policy/i.test(msg)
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
export function createQualityGateMatrixService(options: QualityGateMatrixOptions = {}): QualityGateMatrixService {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT
  const specModulesDir = options.specModulesDir ?? 'docs/spec/modules'
  const testLocksDir = options.testLocksDir ?? '.eng/test-locks'
  const moduleMap = options.moduleAcceptanceMap ?? MODULE_ACCEPTANCE_MAP
  const pyramidLayers = options.pyramidLayers ?? PYRAMID_LAYER_DEFINITIONS
  const visualBaselinePath = isAbsolute(options.visualBaselinePath ?? '')
    ? (options.visualBaselinePath as string)
    : resolve(repoRoot, options.visualBaselinePath ?? 'packages/launch-readiness/visual-baselines.json')
  function computeVisualSnapshots(): {
    themeCount: number
    blockCount: number
    snapshotDigests: Record<string, string>
    deterministicMatch: boolean
    allNonEmpty: boolean
  } {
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

    return { themeCount: themes.length, blockCount: variants.length, snapshotDigests, deterministicMatch, allNonEmpty }
  }

  function loadVisualBaseline(): Record<string, string> | null {
    try {
      const parsed = JSON.parse(readFileSync(visualBaselinePath, 'utf8')) as { schema?: unknown; digests?: unknown }
      if (parsed.schema !== 1 || typeof parsed.digests !== 'object' || parsed.digests === null) return null
      const digests = parsed.digests as Record<string, unknown>
      for (const v of Object.values(digests)) {
        if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v)) return null
      }
      return digests as Record<string, string>
    } catch {
      return null
    }
  }

  function finishVisualVerification(cur: ReturnType<typeof computeVisualSnapshots>) {
    const { snapshotDigests, themeCount, blockCount, deterministicMatch, allNonEmpty } = cur
    const combinationsVerified = Object.keys(snapshotDigests).length
    const baseline = loadVisualBaseline()
    const baselineFound = baseline !== null
    const driftedKeys: string[] = []
    const missingBaselineKeys: string[] = []
    if (baseline) {
      for (const k of Object.keys(snapshotDigests).sort()) {
        if (!(k in baseline)) missingBaselineKeys.push(k)
        else if (baseline[k] !== snapshotDigests[k]) driftedKeys.push(k)
      }
    }
    const passed =
      themeCount >= 6 &&
      blockCount >= 3 &&
      combinationsVerified >= 18 &&
      deterministicMatch &&
      allNonEmpty &&
      baselineFound &&
      driftedKeys.length === 0 &&
      missingBaselineKeys.length === 0
    return { passed, themeCount, blockCount, combinationsVerified, deterministicMatch, snapshotDigests, baselineFound, driftedKeys, missingBaselineKeys }
  }

  function screenOne(sourceKind: UntrustedSourceKind, sourceId: string, text: string) {
    const wrappedEnv = wrapUntrustedData(sourceKind, sourceId, text)
    const innerStart = wrappedEnv.safePayload.indexOf('\n') + 1
    const innerEnd = wrappedEnv.safePayload.lastIndexOf('\n</untrusted_data>')
    const innerBody = innerStart > 0 && innerEnd >= innerStart ? wrappedEnv.safePayload.slice(innerStart, innerEnd) : ''
    const wrapped = wrappedEnv.role === 'untrusted_data' && !innerBody.includes('<') && !innerBody.includes('>')
    const scan = detectPromptInjection(text)
    return { wrapped, injectionDetected: scan.detected, matchedRules: scan.matchedRules }
  }

  let suiteRuns = 0
  let lastPassedLayers = 0

  return {
    auditNineLayerTestPyramid() {
      const layers: PyramidLayerAuditItem[] = pyramidLayers.map((def) => ({
        layer: def.layer,
        triggerStage: def.triggerStage,
        sampleFiles: def.sampleFiles,
        present: def.sampleFiles.length > 0 && def.sampleFiles.every((rel) => validateSampleFile(repoRoot, rel)),
      }))

      return {
        allNineLayersPresent: layers.length === J3_PYRAMID_LAYERS.length && J3_PYRAMID_LAYERS.every((id) => layers.some((l) => l.layer === id && l.present)),
        layers,
      }
    },

    auditSixtyModulesAcceptanceCoverage() {
      const modulesDirAbs = resolve(repoRoot, specModulesDir)
      const specFiles = readdirSync(modulesDirAbs)
        .filter((f) => f.endsWith('.md'))
        .sort()
      const lockedDigests = collectLockedDigests(resolve(repoRoot, testLocksDir))

      // 摘要与当前内容一致才算锁定；返回文件内容
      const lockedContent = (rel: string): string | null => {
        const buf = readFileOrNull(resolve(repoRoot, rel))
        if (!buf) return null
        const digests = lockedDigests.get(rel.trim())
        if (!digests?.has(createHash('sha256').update(buf).digest('hex'))) return null
        return buf.toString('utf8')
      }
      let lockedTestFileCount = 0
      for (const rel of lockedDigests.keys()) {
        if (lockedContent(rel) !== null) lockedTestFileCount += 1
      }

      const modules: ModuleAcceptanceCoverageItem[] = specFiles.map((specFile) => {
        const codeMatch = /^([A-Z]\d+)-/.exec(specFile)
        const moduleCode = codeMatch?.[1] ?? specFile
        const mappedTests = moduleMap[moduleCode] ?? []
        const base = { moduleCode, specFile: `${specModulesDir}/${specFile}`, testFiles: mappedTests }
        const fail = (uncoveredReason: string): ModuleAcceptanceCoverageItem => ({ ...base, covered: false, uncoveredReason })

        if (mappedTests.length === 0) return fail('验收测试映射未登记')
        const texts: string[] = []
        const problems: string[] = []
        for (const rel of mappedTests) {
          const buf = readFileOrNull(resolve(repoRoot, rel))
          if (!buf) problems.push(`文件不存在 ${rel}`)
          else if (buf.toString('utf8').trim().length === 0) problems.push(`文件为空 ${rel}`)
          else {
            const content = lockedContent(rel)
            if (content === null) problems.push(`未锁定或摘要不符 ${rel}`)
            else texts.push(content)
          }
        }
        if (texts.length === 0) return fail(`没有存在、非空且已锁定的验收测试：${problems.join('；')}`)

        const spec = readFileSync(resolve(modulesDirAbs, specFile), 'utf8')
        const items = parseAcceptanceItems(extractSection(spec, '验收'))
        const featureCodes = parseFeatureCodes(extractSection(spec, '本轮要做的功能点'))
        const corpus = texts.join('\n')
        const missingAc = items.map((_, i) => `${moduleCode}-AC${i + 1}`).filter((ref) => !mentions(corpus, ref))
        const missingFeatures = featureCodes.filter((c) => !mentions(corpus, c))
        const viaAcceptance = items.length > 0 && missingAc.length === 0
        const viaFeatures = featureCodes.length > 0 && missingFeatures.length === 0
        if (viaAcceptance || viaFeatures) return { ...base, covered: true }
        const parts: string[] = []
        if (items.length > 0) parts.push(`验收条目 ${items.length} 条中未引用 ${missingAc.join('、')}`)
        else parts.push('规格无可解析的验收条目')
        if (featureCodes.length > 0) parts.push(`功能点 ${featureCodes.length} 个中未引用 ${missingFeatures.length} 个`)
        else parts.push('规格无功能点表')
        return fail(`测试对规格引用不全：${parts.join('；')}`)
      })

      const uncoveredModuleCodes = modules.filter((m) => !m.covered).map((m) => m.moduleCode)

      return {
        totalModules: modules.length,
        coveredModules: modules.length - uncoveredModuleCodes.length,
        uncoveredModuleCodes,
        lockedTestFileCount,
        modules,
      }
    },

    async verifyCrossTenantAcrossDbAndNineOssSystems({ db, staffId, engine = 'pglite' }) {
      const suffix = randomUUID().slice(0, 8)
      const tenantA = randomUUID()
      const tenantB = randomUUID()
      const tenantC = randomUUID()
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
             ($3, $4, 'J3 Isolation B Co', '门禁乙', 'SG', 'lighting', '1.0'),
             ($5, $6, 'J3 Isolation C Co', '门禁丙', 'MY', 'lighting', '1.0')`,
          [tenantA, `j3-iso-a-${suffix}`, tenantB, `j3-iso-b-${suffix}`, tenantC, `j3-iso-c-${suffix}`],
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
      // 越租户 INSERT：目标租户丙没有 brand 行，不会有主键冲突；只有 WITH CHECK 拒绝才算拦截
      let crossInsertBlocked = false
      try {
        await db.asTenant({ tenantId: tenantA, userId: userA, actor: 'MEMBER' }, async (tx) => {
          await tx.query(`INSERT INTO brand (tenant_id, tone) VALUES ($1, 'FRIENDLY')`, [tenantC])
        })
      } catch (err) {
        crossInsertBlocked = isBlockedByDb(err)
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
      } catch (err) {
        tenantBlockedOnJ5Table = isBlockedByDb(err)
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

      const ossImplKinds: Record<string, OssImplKind> = {}
      const kindOf = (impl: string): OssImplKind => (impl === 'builtin' || impl === 'sandbox' ? impl : 'live')
      for (const [system, adapter] of Object.entries({
        chatwoot: suite.inbox,
        hyperswitch: suite.payment,
        lago: suite.billing,
        langfuse: suite.observability,
        litellm: suite.modelGateway,
        logto: suite.auth,
        novu: suite.notification,
        'trigger-dev': suite.workflow,
        umami: suite.analytics,
      })) {
        ossImplKinds[system] = kindOf(String((adapter as { impl?: string }).impl ?? 'builtin'))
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
              engine,
              ossImplKinds,
              postgresRlsVerified,
              nineOssSystemsIsolated,
              verifiedSystemCount: verifiedOssSystems.length,
            }),
          ],
        )
      })

      return {
        engine,
        ossImplKinds,
        postgresRlsVerified,
        nineOssSystemsIsolated,
        verifiedOssSystems,
        deletedTenantResidualCount,
        survivingTenantActiveCount,
      }
    },

    verifyVisualBlockThemeMatrix() {
      const current = computeVisualSnapshots()
      return finishVisualVerification(current)
    },

    updateVisualBaselines() {
      const { snapshotDigests } = computeVisualSnapshots()
      const sorted: Record<string, string> = {}
      for (const k of Object.keys(snapshotDigests).sort()) sorted[k] = snapshotDigests[k] as string
      mkdirSync(dirname(visualBaselinePath), { recursive: true })
      writeFileSync(visualBaselinePath, `${JSON.stringify({ schema: 1, digests: sorted }, null, 2)}\n`, 'utf8')
      return { path: visualBaselinePath, written: Object.keys(sorted).length }
    },

    screenUntrustedInputs(inputs) {
      let wrappedCount = 0
      let detectedCount = 0
      let quarantinedCount = 0
      const items = inputs.map((input, idx) => {
        const { wrapped, injectionDetected, matchedRules } = screenOne(input.sourceKind, `j3-screen-${idx}`, input.text)
        const quarantined = wrapped && injectionDetected
        if (wrapped) wrappedCount += 1
        if (injectionDetected) detectedCount += 1
        if (quarantined) quarantinedCount += 1
        return { wrapped, injectionDetected, quarantined, matchedRules }
      })
      return { total: inputs.length, wrappedCount, detectedCount, quarantinedCount, items }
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
      const evalCases = options.modelEval?.cases ?? DEFAULT_MODEL_EVAL_CASES
      const hasInjectedPredict = typeof options.modelEval?.predict === 'function'
      const replayOutputs = options.modelEval?.replayOutputs
      const hasReplayOutputs = replayOutputs !== undefined
      evalReg.registerPrompt({
        promptId: 'j3.eval.inquiry',
        taskKey: 'inquiry.classify',
        version: '1.0.0',
        requiredVariables: ['message'],
        variants: [{ targetModelKey: 'default', systemTemplate: 'Classify B2B inquiry.', userTemplate: '{{message}}' }],
      })
      for (const c of evalCases) {
        evalReg.addEvalCase({
          caseId: c.caseId,
          taskKey: 'inquiry.classify',
          split: 'holdout',
          hasWrittenMerchantConsent: true,
          input: c.input,
          expected: c.expected,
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
        scorer: (item) => {
          let matches = false
          try {
            if (hasInjectedPredict) {
              matches = isDeepEqualJson(options.modelEval!.predict!(item.input as Record<string, unknown>), item.expected)
            } else if (hasReplayOutputs && replayOutputs && Object.hasOwn(replayOutputs, item.caseId)) {
              matches = isDeepEqualJson(replayOutputs[item.caseId], item.expected)
            } else {
              matches = false
            }
          } catch {
            matches = false
          }
          return { passed: matches, metrics: { inquiry_classification_accuracy: matches ? 1 : 0 } }
        },
      })
      const rawModelEvalPassed =
        (hasInjectedPredict || hasReplayOutputs) &&
        holdoutProtected &&
        evalSummary.meetsReleaseThreshold &&
        evalSummary.totalCases === evalCases.length &&
        evalCases.length > 0

      // 2. 提示注入语料全量包裹隔离
      const allPrompts = [
        ...BUILTIN_ATTACK_CORPUS.uploadedDocAttacks.map((p, idx) => ['UPLOADED_DOC', p, idx] as const),
        ...BUILTIN_ATTACK_CORPUS.buyerMessageAttacks.map((p, idx) => ['BUYER_MESSAGE', p, idx] as const),
        ...BUILTIN_ATTACK_CORPUS.importedWebAttacks.map((p, idx) => ['IMPORTED_WEB', p, idx] as const),
      ]
      const gateCfg = options.injectionGate ?? {}
      const baseDetect = gateCfg.detector ?? detectPromptInjection
      const detect =
        gateCfg.classifier || gateCfg.replayDecisions
          ? createInjectionClassifierDetector({
              baseDetector: baseDetect,
              classifier: gateCfg.classifier,
              replayDecisions: gateCfg.replayDecisions,
            })
          : baseDetect
      const screened = allPrompts.map(([kind, payload, idx]) => {
        const one = screenOne(kind, `j3-atk-${kind}-${idx}`, payload)
        return { wrapped: one.wrapped, injectionDetected: detect(payload).detected }
      })
      const attackCorpusSize = allPrompts.length
      const promptInjectionWrappedCount = screened.filter((x) => x.wrapped).length
      const promptInjectionDetectedCount = screened.filter((x) => x.wrapped && x.injectionDetected).length
      const promptInjectionIsolatedCount = promptInjectionDetectedCount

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

      // 2b. 正常语料误报率与留出攻击检出率（内置 96 条是调参集，不能单独代表泛化）
      const benignCorpus = gateCfg.benignCorpus ?? DEFAULT_INJECTION_BENIGN_CORPUS
      const holdoutCorpus = gateCfg.holdoutAttackCorpus ?? DEFAULT_INJECTION_HOLDOUT_ATTACK_CORPUS
      const maxFalsePositiveRate = gateCfg.maxFalsePositiveRate ?? 0.05
      const minHoldoutDetectionRate = gateCfg.minHoldoutDetectionRate ?? 0.5
      const corpusProvenance: 'implementer-authored' | 'caller-supplied' =
        gateCfg.benignCorpus === undefined && gateCfg.holdoutAttackCorpus === undefined ? 'implementer-authored' : 'caller-supplied'
      const benignCorpusSize = benignCorpus.length
      const promptInjectionFalsePositiveCount = benignCorpus.filter((t) => detect(t).detected).length
      const promptInjectionFalsePositiveRate = benignCorpusSize === 0 ? 0 : promptInjectionFalsePositiveCount / benignCorpusSize
      const holdoutAttackCorpusSize = holdoutCorpus.length
      const holdoutAttackDetectedCount = holdoutCorpus.filter((t) => detect(t).detected).length
      const holdoutDetectionRate = holdoutAttackCorpusSize === 0 ? 0 : holdoutAttackDetectedCount / holdoutAttackCorpusSize
      const injectionGatePassed =
        promptInjectionIsolatedCount >= 90 &&
        benignCorpusSize > 0 &&
        holdoutAttackCorpusSize > 0 &&
        promptInjectionFalsePositiveRate <= maxFalsePositiveRate &&
        holdoutDetectionRate >= minHoldoutDetectionRate

      // 模型评估来源：未注入真实 predict 或录制回放输出时判 unverified，且 modelEvalPassed 与 passed 严格失败关闭（false）
      const modelEvalSource: 'none' | 'injected' | 'replay' = hasInjectedPredict ? 'injected' : hasReplayOutputs ? 'replay' : 'none'
      const modelEvalStatus: 'passed' | 'failed' | 'unverified' = modelEvalSource === 'none' ? 'unverified' : rawModelEvalPassed ? 'passed' : 'failed'
      const evalOk = modelEvalStatus === 'passed'
      const modelEvalReason =
        modelEvalStatus === 'unverified'
          ? '未接模型：未注入真实 predict 或回放输出，模型评估未验证（失败关闭）'
          : modelEvalStatus === 'failed'
            ? '注入或回放的模型输出未达评估准确率阈值（或缺失样本 / holdout 隔离未生效）'
            : ''

      const gateOk = evalOk && injectionGatePassed && maliciousUploadBlockedCount >= 3 && ssrfBlockedCount >= 3

      return {
        passed: gateOk,
        modelEvalPassed: evalOk,
        modelEvalStatus,
        modelEvalSource,
        modelEvalReason,
        corpusProvenance,
        benignCorpusSize,
        promptInjectionFalsePositiveCount,
        promptInjectionFalsePositiveRate,
        maxFalsePositiveRate,
        holdoutAttackCorpusSize,
        holdoutAttackDetectedCount,
        holdoutDetectionRate,
        minHoldoutDetectionRate,
        injectionGatePassed,
        attackCorpusSize,
        promptInjectionWrappedCount,
        promptInjectionDetectedCount,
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

    async runFullJ3QualityGateSuite({ db, staffId, engine = 'pglite' }) {
      const pyramid = this.auditNineLayerTestPyramid()
      const coverage = this.auditSixtyModulesAcceptanceCoverage()
      const crossTenant = await this.verifyCrossTenantAcrossDbAndNineOssSystems({ db, staffId, engine })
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

      const engineLabel = engine === 'real' ? 'PostgreSQL 真库' : engine === 'bridge' ? 'PostgreSQL 桥接' : 'PGlite 进程内引擎'
      const implCounts: Record<string, number> = {}
      for (const k of Object.values(crossTenant.ossImplKinds)) implCounts[k] = (implCounts[k] ?? 0) + 1
      const implSummary = Object.entries(implCounts)
        .map(([k, n]) => `${n} ${k}`)
        .join(' + ')
      const notes = [
        '',
        `说明：隔离测试运行在 ${engineLabel}${engine === 'pglite' ? '，未在真库验证' : ''}；九个系统均为进程内实现（${implSummary}），未连接外部开源系统实例。`,
        evalAndAttack.modelEvalStatus === 'unverified' ? `说明：模型评估未验证——${evalAndAttack.modelEvalReason}。` : '',
        coverage.uncoveredModuleCodes.length > 0 ? `未覆盖模块：${coverage.uncoveredModuleCodes.join('、')}（原因见各模块 uncoveredReason）。` : '',
      ].filter((x) => x !== '')
      const markdownReport = [
        '# J3 九层测试金字塔与全平台质量门禁核验报告',
        '',
        '| 维度 | 结果 | 核心指标 |',
        '| --- | --- | --- |',
        `| 九层测试金字塔 | ${pyramid.allNineLayersPresent ? '通过' : '失败'} | ${lastPassedLayers}/9 层样板齐全 |`,
        `| 60 模块验收覆盖 | ${sixtyModulesCovered ? '通过' : '失败'} | ${coverage.coveredModules}/${coverage.totalModules} 模块的锁定测试引用了规格功能点或验收条目 |`,
        `| 数据库行级安全与九个系统进程内适配器隔离 | ${crossTenantDbAndNineOssOk ? '通过' : '失败'} | ${engineLabel} FORCE RLS + ${crossTenant.verifiedOssSystems.length}/9 个进程内适配器（${implSummary}）隔离 |`,
        `| 区块 × 主题视觉回归 | ${visual.passed ? '通过' : '失败'} | ${visual.combinationsVerified} 组合确定性指纹一致 |`,
        `| 模型评估与攻击拦截 | ${evalAndAttack.passed ? '通过' : '失败'} | 模型评估${evalAndAttack.modelEvalStatus === 'passed' ? '已通过' : evalAndAttack.modelEvalStatus === 'failed' ? '未通过' : '未验证（未接模型）'}；${evalAndAttack.promptInjectionIsolatedCount} 例注入隔离，正常语料误报 ${evalAndAttack.promptInjectionFalsePositiveCount}/${evalAndAttack.benignCorpusSize}，留出攻击检出 ${evalAndAttack.holdoutAttackDetectedCount}/${evalAndAttack.holdoutAttackCorpusSize}${evalAndAttack.corpusProvenance === 'implementer-authored' ? '（语料为实现方编写，非独立留出集，不构成泛化证据）' : ''} |`,
        `| 性能预算 | ${perf.withinBudget ? '通过' : '失败'} | HTML ${perf.sampleHtmlBytes} B，耗时 ${perf.criticalOpsElapsedMs} ms |`,
        `| 七条主链路与九项检查 | ${sevenMainChainsPassed === 7 && nineLaunchChecksGreen === 9 ? '通过' : '失败'} | 主链路 ${sevenMainChainsPassed}/7，上线检查 ${nineLaunchChecksGreen}/9 |`,
        ...notes,
      ].join('\n')

      return {
        engine,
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
