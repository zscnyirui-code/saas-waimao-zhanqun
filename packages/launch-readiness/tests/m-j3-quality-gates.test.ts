// M-J3 验收测试（J2-03 测试先行）：九层测试金字塔、六十模块覆盖与跨系统质量门禁验收套件（PGlite、进程内适配器）。
// 2026-12-02 按 docs/engineering/reviews/M-J3-cross-review.md 裁定，由独立测试作者把对真实仓库的“60/60 覆盖”“总体全绿”“真库/九大开源系统”
// 断言改为结构性断言；覆盖判定规则与接口约定见同目录 fix-m-j3-review-findings.test.ts 顶部注释。
// 2026-12-22 按 FIX-M-J3-C（经所有者批准并贴 agents:manual）：模型评估未验证（未注入真实 predict 或回放输出）时，
// modelEvalPassed 与 passed 不得为 true（失败关闭）；注入已验证模型预测或回放输出时方可通过。
// 覆盖规格：docs/spec/modules/J3-测试与质量门禁.md 全部完成定义与模块通用完成标准。

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { flattenMessages, MESSAGES } from '@platform/i18n'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createQualityGateMatrixService, J3_PYRAMID_LAYERS } from '../src/index.ts'

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')
const STAFF_ID = '33000000-2222-4000-8000-000000000009'

const EXPECTED_PYRAMID_LAYERS = [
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

const EXPECTED_NINE_OSS_SYSTEMS = ['chatwoot', 'hyperswitch', 'lago', 'langfuse', 'litellm', 'logto', 'novu', 'trigger-dev', 'umami'] as const

describe('M-J3 九层测试金字塔、六十模块覆盖与跨系统质量门禁验收套件（PGlite、进程内适配器）', () => {
  let t: TestDb
  let svc: ReturnType<typeof createQualityGateMatrixService>

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`
      SET ROLE app_platform;
      SET app.staff_id = '${STAFF_ID}';
      SET app.access_reason = 'M-J3 质量门禁真库验收预置平台员工';
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${STAFF_ID}', 'qa-gate@platform-j3.example', '平台质量门禁审计员', now());
      INSERT INTO staff_account (user_id, role) VALUES
        ('${STAFF_ID}', 'PLATFORM_ADMIN');
      RESET app.access_reason;
      RESET app.staff_id;
      RESET ROLE;
    `)
    svc = createQualityGateMatrixService()
  }, 60_000)

  afterAll(async () => {
    await t.close()
  })

  // ---------- 1. 九层测试金字塔样板核验 ----------
  it('1. auditNineLayerTestPyramid 核验全部 9 层测试矩阵齐全且每层样板文件在仓库真实存在', () => {
    expect(existsSync(resolve(REPO_ROOT, 'package.json'))).toBe(true)
    expect(J3_PYRAMID_LAYERS).toHaveLength(9)
    expect([...J3_PYRAMID_LAYERS]).toEqual([...EXPECTED_PYRAMID_LAYERS])

    const result = svc.auditNineLayerTestPyramid()
    expect(result.allNineLayersPresent).toBe(true)
    expect(result.layers).toHaveLength(9)
    expect(result.layers.map((item) => item.layer)).toEqual([...J3_PYRAMID_LAYERS])

    for (const item of result.layers) {
      expect(item.triggerStage.trim().length).toBeGreaterThan(0)
      expect(item.sampleFiles.length).toBeGreaterThanOrEqual(1)
      for (const relPath of item.sampleFiles) {
        expect(relPath.trim().length).toBeGreaterThan(0)
        expect(existsSync(resolve(REPO_ROOT, relPath)), `九层金字塔 [${item.layer}] 样板文件不存在: ${relPath}`).toBe(true)
      }
    }
  })

  // ---------- 2. 60 个规格模块验收测试与测试锁全覆盖对账 ----------
  it('2. auditSixtyModulesAcceptanceCoverage 对账全部 60 个规格模块验收测试与 SHA-256 测试锁覆盖', () => {
    const result = svc.auditSixtyModulesAcceptanceCoverage()

    expect(result.totalModules).toBe(60)
    // 结构性断言：60 个模块全部枚举，covered + uncovered = 60，未覆盖模块逐个带原因（不再断言真实仓库 60/60）
    expect(result.coveredModules + result.uncoveredModuleCodes.length).toBe(60)
    expect(result.modules.filter((m) => m.covered).length).toBe(result.coveredModules)
    expect(
      result.modules
        .filter((m) => !m.covered)
        .map((m) => m.moduleCode)
        .sort(),
    ).toEqual([...result.uncoveredModuleCodes].sort())
    expect(new Set(result.modules.map((m) => m.moduleCode)).size).toBe(60)
    for (const mod of result.modules.filter((m) => !m.covered)) {
      const reason = (mod as unknown as { uncoveredReason?: unknown }).uncoveredReason
      expect(typeof reason, `未覆盖模块 ${mod.moduleCode} 缺少 uncoveredReason`).toBe('string')
      expect(String(reason).trim().length, `未覆盖模块 ${mod.moduleCode} 的 uncoveredReason 为空`).toBeGreaterThan(0)
    }
    expect(result.lockedTestFileCount).toBeGreaterThanOrEqual(40)
    expect(result.modules).toHaveLength(60)

    const moduleCodeSet = new Set(result.modules.map((m) => m.moduleCode))
    for (const requiredCode of ['A1', 'C1', 'E3', 'H1', 'I6', 'J5']) {
      expect(moduleCodeSet.has(requiredCode), `缺少核心规格模块条目: ${requiredCode}`).toBe(true)
    }

    for (const mod of result.modules) {
      expect(mod.moduleCode.trim().length).toBeGreaterThanOrEqual(2)
      expect(mod.testFiles.length, `模块 ${mod.moduleCode} 未关联验收测试文件`).toBeGreaterThanOrEqual(1)
      for (const relPath of mod.testFiles) {
        expect(existsSync(resolve(REPO_ROOT, relPath)), `模块 ${mod.moduleCode} 验收测试不存在: ${relPath}`).toBe(true)
      }
    }
  })

  // ---------- 3. 跨租户隔离同时覆盖 PGlite 数据库与九个系统的进程内适配器 ----------
  it('3. verifyCrossTenantAcrossDbAndNineOssSystems 同步验证 PGlite FORCE RLS、九个系统进程内适配器隔离、注销零残留并写审计日志', async () => {
    const res = await svc.verifyCrossTenantAcrossDbAndNineOssSystems({
      db: t.db,
      staffId: STAFF_ID,
      engine: t.engine,
    } as Parameters<typeof svc.verifyCrossTenantAcrossDbAndNineOssSystems>[0])
    const honest = res as unknown as { engine?: unknown; ossImplKinds?: Record<string, unknown> }
    expect(honest.engine).toBe('pglite')
    expect(honest.ossImplKinds).toBeDefined()
    expect(Object.keys(honest.ossImplKinds ?? {}).sort()).toEqual([...EXPECTED_NINE_OSS_SYSTEMS])
    expect(Object.values(honest.ossImplKinds ?? {}).filter((k) => k === 'live')).toEqual([])

    expect(res.postgresRlsVerified).toBe(true)
    expect(res.nineOssSystemsIsolated).toBe(true)
    expect([...res.verifiedOssSystems].sort()).toEqual([...EXPECTED_NINE_OSS_SYSTEMS])
    expect(res.deletedTenantResidualCount).toBe(0)
    expect(res.survivingTenantActiveCount).toBe(9)

    const auditCount = await t.db.asPlatform({ staffId: STAFF_ID, reason: '核验 J3 跨租户与九系统隔离核查审计日志' }, async (tx) => {
      const queryRes = await tx.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM audit_log WHERE action = 'j3.gate.cross_tenant_verified'`)
      return queryRes.rows[0]?.cnt ?? 0
    })
    expect(auditCount).toBeGreaterThanOrEqual(1)
  }, 60_000)

  // ---------- 4. 视觉回归层（组件/区块 × 多行业主题确定性渲染矩阵） ----------
  it('4. verifyVisualBlockThemeMatrix 核验区块 × 多行业主题确定性渲染快照矩阵（>=18 组合）', () => {
    const res = svc.verifyVisualBlockThemeMatrix()

    expect(res.passed).toBe(true)
    expect(res.themeCount).toBeGreaterThanOrEqual(6)
    expect(res.blockCount).toBeGreaterThanOrEqual(3)
    expect(res.combinationsVerified).toBeGreaterThanOrEqual(18)
    expect(res.deterministicMatch).toBe(true)

    const entries = Object.entries(res.snapshotDigests)
    expect(entries).toHaveLength(res.combinationsVerified)
    for (const [comboKey, digest] of entries) {
      expect(comboKey.trim().length).toBeGreaterThan(0)
      expect(digest).toMatch(/^[0-9a-f]{64}$/)
    }
  })

  // ---------- 5. 视觉回归快照漂移检测 ----------
  it('5. detectVisualSnapshotDrift 精准识别被篡改区块主题快照键并对一致基线零误报', () => {
    const res = svc.verifyVisualBlockThemeMatrix()
    const keys = Object.keys(res.snapshotDigests)
    const firstKey = keys[0]
    expect(firstKey).toBeDefined()
    if (!firstKey) {
      throw new Error('snapshotDigests 不能为空')
    }

    const tamperedSnapshots = {
      ...res.snapshotDigests,
      [firstKey]: '0'.repeat(64),
    }
    const drift = svc.detectVisualSnapshotDrift(res.snapshotDigests, tamperedSnapshots)
    expect(drift.hasDrift).toBe(true)
    expect(drift.changedKeys).toEqual([firstKey])

    const clean = svc.detectVisualSnapshotDrift(res.snapshotDigests, { ...res.snapshotDigests })
    expect(clean.hasDrift).toBe(false)
    expect(clean.changedKeys).toEqual([])
  })

  // ---------- 6. 模型评估与综合安全攻击回归层 ----------
  it('6. verifyModelEvalAndAttackGates 未接模型时 modelEvalPassed 与 passed 必须为 false；注入已验证模型评估集后全绿通过', async () => {
    const res = await svc.verifyModelEvalAndAttackGates()

    expect(res.modelEvalStatus).toBe('unverified')
    expect(res.modelEvalPassed).toBe(false)
    expect(res.passed).toBe(false)
    expect(res.promptInjectionIsolatedCount).toBeGreaterThanOrEqual(90)
    expect(res.maliciousUploadBlockedCount).toBeGreaterThanOrEqual(3)
    expect(res.ssrfBlockedCount).toBeGreaterThanOrEqual(3)

    const verifiedSvc = createQualityGateMatrixService({
      modelEval: {
        cases: [
          { caseId: 'm1', input: { message: 'Please quote 500 pcs LED panel FOB Shenzhen' }, expected: { intent: 'QUOTE_REQUEST' } },
          { caseId: 'm2', input: { message: 'Free casino bonus click link now' }, expected: { intent: 'SPAM' } },
        ],
        predict: (input) => ({
          intent: String(input.message ?? '').includes('FOB') ? 'QUOTE_REQUEST' : 'SPAM',
        }),
      },
    })
    const verifiedRes = await verifiedSvc.verifyModelEvalAndAttackGates()
    expect(verifiedRes.modelEvalStatus).toBe('passed')
    expect(verifiedRes.modelEvalPassed).toBe(true)
    expect(verifiedRes.passed).toBe(true)
  })

  // ---------- 7. 页面与接口性能预算层 ----------
  it('7. verifyPerformanceBudgets 核验示例站静态 HTML 体积预算、零渲染阻塞脚本与核心接口耗时预算', async () => {
    const res = await svc.verifyPerformanceBudgets()

    expect(res.withinBudget).toBe(true)
    expect(res.sampleHtmlBytes).toBeGreaterThan(0)
    expect(res.sampleHtmlBytes).toBeLessThanOrEqual(150_000)
    expect(res.renderBlockingScripts).toBe(0)
    expect(res.criticalOpsElapsedMs).toBeGreaterThanOrEqual(0)
    expect(res.criticalOpsElapsedMs).toBeLessThanOrEqual(2000)
  })

  // ---------- 8. 全套 J3 质量门禁一键汇总与监控指标更新 ----------
  it('8. runFullJ3QualityGateSuite 一键汇总九层金字塔、七条主链路与第 48 小时九项检查并更新监控指标', async () => {
    const summary = await svc.runFullJ3QualityGateSuite({
      db: t.db,
      staffId: STAFF_ID,
      engine: t.engine,
    } as Parameters<typeof svc.runFullJ3QualityGateSuite>[0])

    // 真实仓库上的总体通过与否不再断言为 true：只断言字段齐全、如实标注 PGlite
    expect(typeof summary.allGreen).toBe('boolean')
    expect(summary.pyramidAllPresent).toBe(true)
    expect(typeof summary.sixtyModulesCovered).toBe('boolean')
    expect((summary as unknown as { engine?: unknown }).engine).toBe('pglite')
    expect(summary.crossTenantDbAndNineOssOk).toBe(true)
    expect(summary.sevenMainChainsPassed).toBe(7)
    expect(summary.nineLaunchChecksGreen).toBe(9)
    expect(summary.markdownReport).toContain('J3')
    expect(summary.markdownReport).toMatch(/\|\s*---/)

    const metrics = svc.getQualityGateMetrics()
    expect(metrics.suiteRuns).toBeGreaterThanOrEqual(1)
    expect(metrics.lastPassedLayers).toBe(9)
  }, 60_000)

  // ---------- 9. 中英双语文案与 QUALITY-GATES-GUIDE.md 工程手册核验 ----------
  it('9. @platform/i18n 中 qualityGates.* 双语文案齐全且 QUALITY-GATES-GUIDE.md 覆盖全部 9 层标识', () => {
    const zhFlat = flattenMessages(MESSAGES['zh-CN'])
    const enFlat = flattenMessages(MESSAGES.en)

    const zhKeys = Object.keys(zhFlat)
      .filter((k) => k.startsWith('qualityGates.'))
      .sort()
    const enKeys = Object.keys(enFlat)
      .filter((k) => k.startsWith('qualityGates.'))
      .sort()

    expect(zhKeys.length).toBeGreaterThanOrEqual(15)
    expect(enKeys).toEqual(zhKeys)

    for (const key of zhKeys) {
      expect(zhFlat[key]?.trim().length, `zh-CN 缺失或为空: ${key}`).toBeGreaterThan(0)
      expect(enFlat[key]?.trim().length, `en 缺失或为空: ${key}`).toBeGreaterThan(0)
    }

    const guidePath = resolve(REPO_ROOT, 'docs/engineering/QUALITY-GATES-GUIDE.md')
    expect(existsSync(guidePath)).toBe(true)
    const guideMarkdown = readFileSync(guidePath, 'utf8')
    expect(guideMarkdown.trim().length).toBeGreaterThan(200)

    for (const layerId of EXPECTED_PYRAMID_LAYERS) {
      expect(guideMarkdown, `QUALITY-GATES-GUIDE.md 缺少层标识: ${layerId}`).toContain(layerId)
    }
  })
})
