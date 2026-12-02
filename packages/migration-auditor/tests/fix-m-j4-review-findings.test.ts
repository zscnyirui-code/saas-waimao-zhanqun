// FIX-M-J4 反例验收测试（J2-03：由独立测试作者编写，实现者不得修改）。
// 依据：docs/engineering/reviews/M-J4-cross-review.md 的中级发现 F1–F4 与低级发现 F7。
//
// 接口约定（实现须按此提供；新接口不存在时对应用例单独失败，不影响其余用例）：
//
// A. 既有服务 createEnvAndReleaseGovernanceService({ db }) 行为修正：
//    - evaluateCanaryStep：ROLLED_BACK 为终态，再收到任何指标抛 AppError，code ∈ {invalid_state, invalid_transition}，
//      不改状态、不计数、不写 j4.release.canary_promoted 审计；PROMOTED 后再评估要么抛同类 AppError，
//      要么原样返回 PROMOTED/100%，但 canaryPromotions 不再增加、canary_promoted 审计只有一条。
//    - startCanaryRelease：同一 releaseId 仍处于 CANARY_RUNNING 时抛 AppError('conflict')，不得覆盖原发布。
//    - evaluateCanaryStep 指标任一为 NaN / undefined / ±Infinity / 负数：判为不健康，不得前进到更高百分比
//      （返回 CANARY_RUNNING 且 trafficPercent 不高于当前档，或回滚为 ROLLED_BACK；也可抛 AppError）。
//    - validateThreeStepDbChangePlan（纯函数）：EXPAND 阶段拒绝一切破坏性语句（见 F3 列表），注释、大小写、换行不能绕过。
//    - upsertFeatureFlag：键格式不合规（须匹配 ^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$，≤100）抛 AppError('invalid_input')；
//      setTenantFeatureOverride：开关键不存在抛 AppError，code ∈ {not_found, invalid_input}，不得漏出原始 pg 错误。
//
// B. 新增服务方法（查库版三步变更校验）：
//    svc.validateThreeStepDbChangePlanWithDb(ctx: PlatformCtx, input 同 validateThreeStepDbChangePlan)
//      : Promise<{ valid: boolean; violations: string[] }>
//    在纯函数校验之外，查 feature_flag 表确认 MIGRATE_DUAL_WRITE 的 dualWriteFlagKey 真实存在，不存在即违规。
//
// C. 新增模块导出（启动守卫，读真实配置，不再接受调用方自报布尔值）：
//    assertBootEnvironmentFromConfig(input: {
//      config: string | EnvironmentMatrixConfig   // environments.json 路径或已解析对象
//      envKey: string                              // 当前环境名（通常取自 APP_PROFILE）
//      runtimeEnv: Readonly<Record<string, string | undefined>>  // 进程环境变量
//    }): EnvironmentSpec
//    规则（失败一律抛 AppError，code ∈ {precondition_failed, invalid_input}，即失败关闭）：
//      - envKey 不在配置里 → 拒绝；配置结构不合法（缺 canaryPolicy、dataPolicy 取值未知、production 允许沙盒）→ 拒绝；
//      - runtimeEnv.ADAPTER_MODE 只认 'live' | 'sandbox'；staging / production 必须显式设置且为 'live'，缺失或 'sandbox' → 拒绝；
//        local / preview 可缺省或为 'sandbox'。
//    并且至少一个应用启动路径（apps/*/src、packages/api-server/src、packages/local-server/src）引用该守卫。

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as auditorModule from '../src/index.ts'
import { createEnvAndReleaseGovernanceService } from '../src/index.ts'

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')
const ENV_JSON = resolve(REPO_ROOT, 'infra/environments/environments.json')

const TENANT_A = '44100000-0000-4000-8000-00000000000a'
const TENANT_B = '44100000-0000-4000-8000-00000000000b'
const USER_A = '44100000-1111-4000-8000-00000000000a'
const USER_B = '44100000-1111-4000-8000-00000000000b'
const STAFF_ID = '44100000-2222-4000-8000-000000000009'

const staffCtx = { staffId: STAFF_ID, reason: 'FIX-M-J4 反例验收：金丝雀、开关与三步变更' }

type Svc = ReturnType<typeof createEnvAndReleaseGovernanceService>

async function expectAppError(p: Promise<unknown> | (() => unknown), codes: readonly string[]): Promise<AppError> {
  let caught: unknown
  try {
    if (typeof p === 'function') await p()
    else await p
  } catch (e) {
    caught = e
  }
  expect(caught, `应抛出 AppError（${codes.join('/')}），实际未抛出`).toBeDefined()
  expect(caught, `应为 AppError，实际为 ${String(caught)}`).toBeInstanceOf(AppError)
  expect(codes).toContain((caught as AppError).code)
  return caught as AppError
}

describe('FIX-M-J4 交叉评审中级发现反例验收', () => {
  let t: TestDb
  let svc: Svc

  async function auditCount(action: string, releaseId: string): Promise<number> {
    return t.db.asPlatform({ staffId: STAFF_ID, reason: 'FIX-M-J4 核验审计条数' }, async (tx) => {
      const r = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_log WHERE action = $1 AND metadata->>'releaseId' = $2`,
        [action, releaseId],
      )
      return r.rows[0]?.n ?? 0
    })
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`
      SET ROLE app_platform;
      SET app.staff_id = '${STAFF_ID}';
      SET app.access_reason = 'FIX-M-J4 反例验收预置租户与平台员工';
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_A}', 'fixj4-a', 'FIXJ4 A Co Ltd', '反例验收租户甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_B}', 'fixj4-b', 'FIXJ4 B Co Ltd', '反例验收租户乙', 'SG', 'appliance', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${USER_A}', 'a@fixj4.example', '租户甲所有者', now()),
        ('${USER_B}', 'b@fixj4.example', '租户乙所有者', now()),
        ('${STAFF_ID}', 'ops@fixj4.example', '平台发布工程师', now());
      INSERT INTO membership (tenant_id, user_id, role) VALUES
        ('${TENANT_A}', '${USER_A}', 'OWNER'),
        ('${TENANT_B}', '${USER_B}', 'OWNER');
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF_ID}', 'OPERATIONS');
      RESET app.access_reason;
      RESET app.staff_id;
      RESET ROLE;
    `)
    svc = createEnvAndReleaseGovernanceService({ db: t.db })
  }, 60_000)

  afterAll(async () => {
    await t.close()
  })

  // ---------------- F1 金丝雀终态与同 releaseId 冲突 ----------------
  describe('F1 金丝雀状态机终态保护', () => {
    it('F1-1 已 ROLLED_BACK 的发布再收到健康指标被拒（invalid_state），不放量、不计数、不写 canary_promoted', async () => {
      const id = 'fixj4-rb-terminal'
      await svc.startCanaryRelease(staffCtx, { releaseId: id, previousStableVersion: 'v1.0.0', candidateVersion: 'v1.1.0' })
      const rb = await svc.evaluateCanaryStep(staffCtx, id, { errorRateBps: 900, p95LatencyMs: 2000 })
      expect(rb.status).toBe('ROLLED_BACK')
      expect(rb.activeVersion).toBe('v1.0.0')
      const before = svc.getReleaseGovernanceMetrics()

      for (let i = 0; i < 3; i++) {
        await expectAppError(svc.evaluateCanaryStep(staffCtx, id, { errorRateBps: 1, p95LatencyMs: 10 }), ['invalid_state', 'invalid_transition'])
      }
      const after = svc.getReleaseGovernanceMetrics()
      expect(after.canaryPromotions).toBe(before.canaryPromotions)
      expect(after.canaryRollbacks).toBe(before.canaryRollbacks)
      expect(await auditCount('j4.release.canary_promoted', id)).toBe(0)
      expect(await auditCount('j4.release.canary_rolled_back', id)).toBe(1)
    })

    it('F1-2 已 ROLLED_BACK 的发布再收到坏指标也不重复回滚计数', async () => {
      const id = 'fixj4-rb-twice'
      await svc.startCanaryRelease(staffCtx, { releaseId: id, previousStableVersion: 'v2.0.0', candidateVersion: 'v2.1.0' })
      await svc.evaluateCanaryStep(staffCtx, id, { errorRateBps: 900, p95LatencyMs: 10 })
      const before = svc.getReleaseGovernanceMetrics().canaryRollbacks
      await expectAppError(svc.evaluateCanaryStep(staffCtx, id, { errorRateBps: 900, p95LatencyMs: 10 }), ['invalid_state', 'invalid_transition'])
      expect(svc.getReleaseGovernanceMetrics().canaryRollbacks).toBe(before)
      expect(await auditCount('j4.release.canary_rolled_back', id)).toBe(1)
    })

    it('F1-3 已 PROMOTED 再评估（重放多次）只生效一次：canaryPromotions 不增、canary_promoted 审计只有一条', async () => {
      const id = 'fixj4-promoted-replay'
      await svc.startCanaryRelease(staffCtx, { releaseId: id, previousStableVersion: 'v3.0.0', candidateVersion: 'v3.1.0' })
      await svc.evaluateCanaryStep(staffCtx, id, { errorRateBps: 1, p95LatencyMs: 10 })
      const promoted = await svc.evaluateCanaryStep(staffCtx, id, { errorRateBps: 1, p95LatencyMs: 10 })
      expect(promoted.status).toBe('PROMOTED')
      const before = svc.getReleaseGovernanceMetrics().canaryPromotions

      for (let i = 0; i < 3; i++) {
        try {
          const again = await svc.evaluateCanaryStep(staffCtx, id, { errorRateBps: 1, p95LatencyMs: 10 })
          expect(again.status).toBe('PROMOTED')
          expect(again.trafficPercent).toBe(100)
          expect(again.activeVersion).toBe('v3.1.0')
        } catch (e) {
          expect(e).toBeInstanceOf(AppError)
          expect(['invalid_state', 'invalid_transition']).toContain((e as AppError).code)
        }
      }
      expect(svc.getReleaseGovernanceMetrics().canaryPromotions).toBe(before)
      expect(await auditCount('j4.release.canary_promoted', id)).toBe(1)
    })

    it('F1-4 同一 releaseId 进行中再次 startCanaryRelease 抛 conflict，原发布不被覆盖', async () => {
      const id = 'fixj4-dup-start'
      await svc.startCanaryRelease(staffCtx, { releaseId: id, previousStableVersion: 'v4.0.0', candidateVersion: 'v4.1.0' })
      const s2 = await svc.evaluateCanaryStep(staffCtx, id, { errorRateBps: 1, p95LatencyMs: 10 })
      expect(s2.trafficPercent).toBe(25)

      await expectAppError(
        svc.startCanaryRelease(staffCtx, { releaseId: id, previousStableVersion: 'v4.0.0', candidateVersion: 'v9.9.9' }),
        ['conflict'],
      )
      await expectAppError(
        svc.startCanaryRelease(staffCtx, { releaseId: ` ${id} `, previousStableVersion: 'v4.0.0', candidateVersion: 'v4.1.0' }),
        ['conflict'],
      )
      expect(await auditCount('j4.release.canary_started', id)).toBe(1)

      // 未被覆盖：下一次健康评估应从 25% 前进到 100%，且候选版本仍是 v4.1.0
      const next = await svc.evaluateCanaryStep(staffCtx, id, { errorRateBps: 1, p95LatencyMs: 10 })
      expect(next.trafficPercent).toBe(100)
      expect(next.status).toBe('PROMOTED')
      expect(next.candidateVersion).toBe('v4.1.0')
      expect(next.activeVersion).toBe('v4.1.0')
    })
  })

  // ---------------- F2 指标缺失或非法时默认拦截 ----------------
  describe('F2 指标缺失 / 非有限数 / 负数判为不健康', () => {
    const bad: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ['errorRateBps=NaN', { errorRateBps: Number.NaN, p95LatencyMs: 10 }],
      ['p95LatencyMs=NaN', { errorRateBps: 1, p95LatencyMs: Number.NaN }],
      ['errorRateBps=undefined', { errorRateBps: undefined, p95LatencyMs: 10 }],
      ['p95LatencyMs 缺失', { errorRateBps: 1 }],
      ['空指标对象', {}],
      ['errorRateBps=Infinity', { errorRateBps: Number.POSITIVE_INFINITY, p95LatencyMs: 10 }],
      ['p95LatencyMs=-Infinity', { errorRateBps: 1, p95LatencyMs: Number.NEGATIVE_INFINITY }],
      ['errorRateBps=-1', { errorRateBps: -1, p95LatencyMs: 10 }],
      ['p95LatencyMs=-5', { errorRateBps: 1, p95LatencyMs: -5 }],
      ['errorRateBps 为字符串', { errorRateBps: '1', p95LatencyMs: 10 }],
    ]

    bad.forEach(([label, telemetry], idx) => {
      it(`F2-${idx + 1} ${label}：不得放量`, async () => {
        const id = `fixj4-bad-telemetry-${idx}`
        const start = await svc.startCanaryRelease(staffCtx, { releaseId: id, previousStableVersion: 'v5.0.0', candidateVersion: 'v5.1.0' })
        expect(start.trafficPercent).toBe(5)
        const promotionsBefore = svc.getReleaseGovernanceMetrics().canaryPromotions

        let returned: Awaited<ReturnType<Svc['evaluateCanaryStep']>> | undefined
        try {
          returned = await svc.evaluateCanaryStep(staffCtx, id, telemetry as never)
        } catch (e) {
          expect(e, '若抛错必须是 AppError').toBeInstanceOf(AppError)
        }
        if (returned) {
          expect(['CANARY_RUNNING', 'ROLLED_BACK']).toContain(returned.status)
          expect(returned.trafficPercent).toBeLessThanOrEqual(5)
          if (returned.status === 'ROLLED_BACK') expect(returned.activeVersion).toBe('v5.0.0')
        }

        // 内部状态也不得前进：若坏指标已把流量推到 25%，下一次健康评估会直接全量
        try {
          const follow = await svc.evaluateCanaryStep(staffCtx, id, { errorRateBps: 1, p95LatencyMs: 10 })
          expect(follow.status).not.toBe('PROMOTED')
          expect(follow.trafficPercent).toBeLessThanOrEqual(25)
        } catch (e) {
          expect(e).toBeInstanceOf(AppError)
        }
        expect(svc.getReleaseGovernanceMetrics().canaryPromotions).toBe(promotionsBefore)
        expect(await auditCount('j4.release.canary_promoted', id)).toBe(0)
      })
    })
  })

  // ---------------- F3 EXPAND 破坏性语句与双写开关真实存在 ----------------
  describe('F3 三步变更：EXPAND 破坏性语句与 dualWriteFlagKey 查库', () => {
    const planWithExpand = (sql: string, flagKey = 'fixj4.dual_write') => ({
      changeId: 'fixj4-change',
      steps: [
        { phase: 'EXPAND' as const, sql, rollbackSql: 'SELECT 1' },
        { phase: 'MIGRATE_DUAL_WRITE' as const, sql: 'UPDATE product SET sku_v2 = sku', rollbackSql: 'UPDATE product SET sku_v2 = NULL', dualWriteFlagKey: flagKey },
        { phase: 'CONTRACT' as const, sql: 'ALTER TABLE product DROP COLUMN sku', rollbackSql: 'ALTER TABLE product ADD COLUMN sku text', backupVerified: true },
      ],
    })

    const destructive = [
      'ALTER TABLE product DROP legacy_sku',
      'TRUNCATE product',
      'TRUNCATE TABLE product',
      'DROP SCHEMA public CASCADE',
      'DROP INDEX idx_x',
      'DROP INDEX CONCURRENTLY idx_x',
      'ALTER TABLE p ALTER COLUMN c TYPE bigint',
      'ALTER TABLE p ALTER c TYPE bigint',
      'ALTER TABLE p ALTER COLUMN c SET DATA TYPE bigint',
      'DELETE FROM product',
      'ALTER TABLE p DROP/**/COLUMN c',
      'ALTER TABLE p DROP -- 注释\nCOLUMN c',
      'alter table p drop column c',
      'aLtEr TaBlE p\n  DrOp\n  CoLuMn c',
      'ALTER TABLE p ADD COLUMN c2 int;\ntruncate\tproduct',
      'Drop\nSchema public cascade',
      'delete\nfrom product where 1=1',
      'DROP TABLE legacy_product',
      'drop view v_x',
    ]

    destructive.forEach((sql, idx) => {
      it(`F3-${idx + 1} EXPAND 拒绝：${JSON.stringify(sql)}`, () => {
        const res = svc.validateThreeStepDbChangePlan(planWithExpand(sql))
        expect(res.valid).toBe(false)
        expect(res.violations.some((v) => v.includes('EXPAND'))).toBe(true)
      })
    })

    it('F3-合法 EXPAND 仍通过：ADD COLUMN 与 CREATE INDEX CONCURRENTLY', () => {
      for (const sql of [
        'ALTER TABLE p ADD COLUMN c int',
        'CREATE INDEX CONCURRENTLY idx_p_c ON p (c)',
        'alter table p\n add column c2 text;\ncreate index concurrently idx_p_c2 on p (c2)',
      ]) {
        const res = svc.validateThreeStepDbChangePlan(planWithExpand(sql))
        expect(res.violations).toEqual([])
        expect(res.valid).toBe(true)
      }
    })

    it('F3-查库 dualWriteFlagKey 指向不存在的功能开关时判违规；存在时通过', async () => {
      const fn = (svc as unknown as Record<string, unknown>).validateThreeStepDbChangePlanWithDb
      expect(typeof fn, '缺少接口 svc.validateThreeStepDbChangePlanWithDb(ctx, input)').toBe('function')
      const check = (fn as (ctx: typeof staffCtx, input: ReturnType<typeof planWithExpand>) => Promise<{ valid: boolean; violations: string[] }>).bind(svc)

      const missing = await check(staffCtx, planWithExpand('ALTER TABLE p ADD COLUMN c int', 'fixj4.never_registered'))
      expect(missing.valid).toBe(false)
      expect(missing.violations.some((v) => v.includes('fixj4.never_registered'))).toBe(true)

      await svc.upsertFeatureFlag(staffCtx, { key: 'fixj4.dual_write_real', description: '双写控制开关', enabled: false, rolloutPercent: 0 })
      const present = await check(staffCtx, planWithExpand('ALTER TABLE p ADD COLUMN c int', 'fixj4.dual_write_real'))
      expect(present.violations).toEqual([])
      expect(present.valid).toBe(true)

      // 查库版也要带上纯规则：存在的开关不能掩盖 EXPAND 的破坏性语句
      const bothBad = await check(staffCtx, planWithExpand('TRUNCATE product', 'fixj4.dual_write_real'))
      expect(bothBad.valid).toBe(false)
    })
  })

  // ---------------- F4 启动守卫读真实配置并接入启动路径 ----------------
  describe('F4 启动守卫读取真实配置、失败关闭', () => {
    const guardFn = (auditorModule as Record<string, unknown>).assertBootEnvironmentFromConfig as
      | ((input: { config: unknown; envKey: string; runtimeEnv: Record<string, string | undefined> }) => { key: string })
      | undefined
    const guard = () => {
      expect(typeof guardFn, '缺少导出 assertBootEnvironmentFromConfig').toBe('function')
      return guardFn as NonNullable<typeof guardFn>
    }
    const BOOT_CODES = ['precondition_failed', 'invalid_input']
    const realMatrix = () => JSON.parse(readFileSync(ENV_JSON, 'utf8')) as Record<string, unknown> & { environments: Array<Record<string, unknown>> }

    it('F4-1 production 用真实 environments.json 路径：ADAPTER_MODE=live 放行，返回 production 规格', () => {
      const spec = guard()({ config: ENV_JSON, envKey: 'production', runtimeEnv: { ADAPTER_MODE: 'live' } })
      expect(spec.key).toBe('production')
    })

    it('F4-2 production 缺少 ADAPTER_MODE 时失败关闭', async () => {
      await expectAppError(() => guard()({ config: ENV_JSON, envKey: 'production', runtimeEnv: {} }), BOOT_CODES)
    })

    it('F4-3 production / staging 的 ADAPTER_MODE=sandbox 被拒；local 允许 sandbox', async () => {
      await expectAppError(() => guard()({ config: ENV_JSON, envKey: 'production', runtimeEnv: { ADAPTER_MODE: 'sandbox' } }), BOOT_CODES)
      await expectAppError(() => guard()({ config: ENV_JSON, envKey: 'staging', runtimeEnv: { ADAPTER_MODE: 'sandbox' } }), BOOT_CODES)
      await expectAppError(() => guard()({ config: ENV_JSON, envKey: 'staging', runtimeEnv: {} }), BOOT_CODES)
      expect(guard()({ config: ENV_JSON, envKey: 'local', runtimeEnv: { ADAPTER_MODE: 'sandbox' } }).key).toBe('local')
    })

    it('F4-4 ADAPTER_MODE 取值未知时失败关闭', async () => {
      await expectAppError(() => guard()({ config: ENV_JSON, envKey: 'production', runtimeEnv: { ADAPTER_MODE: 'LIVE ' } }), BOOT_CODES)
      await expectAppError(() => guard()({ config: ENV_JSON, envKey: 'production', runtimeEnv: { ADAPTER_MODE: 'mock' } }), BOOT_CODES)
    })

    it('F4-5 未知环境名被拒（含空串、大小写变体）', async () => {
      for (const envKey of ['prod', '', 'Production', 'qa']) {
        await expectAppError(() => guard()({ config: ENV_JSON, envKey, runtimeEnv: { ADAPTER_MODE: 'live' } }), BOOT_CODES)
      }
    })

    it('F4-6 配置对象被篡改（production 允许沙盒 / dataPolicy 未知 / 缺 canaryPolicy / 配置文件不存在）时失败关闭', async () => {
      const m1 = realMatrix()
      m1.environments = m1.environments.map((e) => (e.key === 'production' ? { ...e, allowSandboxAdapters: true } : e))
      await expectAppError(() => guard()({ config: m1, envKey: 'production', runtimeEnv: { ADAPTER_MODE: 'sandbox' } }), BOOT_CODES)
      await expectAppError(() => guard()({ config: m1, envKey: 'production', runtimeEnv: { ADAPTER_MODE: 'live' } }), BOOT_CODES)

      const m2 = realMatrix()
      m2.environments = m2.environments.map((e) => (e.key === 'staging' ? { ...e, dataPolicy: 'REAL_OK' } : e))
      await expectAppError(() => guard()({ config: m2, envKey: 'staging', runtimeEnv: { ADAPTER_MODE: 'live' } }), BOOT_CODES)

      const m3 = realMatrix()
      delete m3.canaryPolicy
      await expectAppError(() => guard()({ config: m3, envKey: 'production', runtimeEnv: { ADAPTER_MODE: 'live' } }), BOOT_CODES)

      await expectAppError(
        () => guard()({ config: resolve(REPO_ROOT, 'infra/environments/__missing__.json'), envKey: 'production', runtimeEnv: { ADAPTER_MODE: 'live' } }),
        BOOT_CODES,
      )
    })

    it('F4-7 至少一个应用启动路径引用了 assertBootEnvironmentFromConfig', () => {
      const roots = [
        ...readdirSync(resolve(REPO_ROOT, 'apps')).map((a) => resolve(REPO_ROOT, 'apps', a, 'src')),
        resolve(REPO_ROOT, 'packages/api-server/src'),
        resolve(REPO_ROOT, 'packages/local-server/src'),
      ]
      const hits: string[] = []
      const walk = (dir: string) => {
        let entries: string[]
        try {
          entries = readdirSync(dir)
        } catch {
          return
        }
        for (const name of entries) {
          if (name === 'node_modules' || name.startsWith('.')) continue
          const p = join(dir, name)
          if (statSync(p).isDirectory()) walk(p)
          else if (/\.(ts|tsx|mts|js|mjs)$/.test(name) && !/\.test\./.test(name)) {
            const src = readFileSync(p, 'utf8')
            if (/\bassertBootEnvironmentFromConfig\s*\(/.test(src)) hits.push(p)
          }
        }
      }
      roots.forEach(walk)
      expect(hits.length, '没有任何应用启动代码调用启动守卫').toBeGreaterThan(0)
    })
  })

  // ---------------- F7 开关约束错误转 AppError ----------------
  describe('F7 功能开关数据库约束错误转为 AppError', () => {
    it('F7-1 开关键格式不合规抛 AppError(invalid_input)，不漏出 pg 23514', async () => {
      for (const key of ['Bad Key!', 'UPPER.case', '1starts_digit', 'a..b', 'a'.repeat(101)]) {
        await expectAppError(svc.upsertFeatureFlag(staffCtx, { key, description: '格式非法的开关', enabled: true, rolloutPercent: 10 }), ['invalid_input'])
      }
    })

    it('F7-2 给不存在的开关设置租户覆盖抛 AppError(not_found/invalid_input)，不漏出 pg 23503，且不写审计', async () => {
      await expectAppError(
        svc.setTenantFeatureOverride(staffCtx, { tenantId: TENANT_A, flagKey: 'fixj4.ghost_flag', enabled: true, reason: '验证不存在的开关' }),
        ['not_found', 'invalid_input'],
      )
      const n = await t.db.asPlatform({ staffId: STAFF_ID, reason: 'FIX-M-J4 核验覆盖审计' }, async (tx) => {
        const r = await tx.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM audit_log WHERE action = 'j4.feature_flag.tenant_override' AND metadata->>'flagKey' = 'fixj4.ghost_flag'`,
        )
        return r.rows[0]?.n ?? 0
      })
      expect(n).toBe(0)
    })

    it('F7-3 给不存在的租户设置覆盖抛 AppError(not_found/invalid_input)', async () => {
      await svc.upsertFeatureFlag(staffCtx, { key: 'fixj4.exists', description: '存在的开关', enabled: true, rolloutPercent: 0 })
      await expectAppError(
        svc.setTenantFeatureOverride(staffCtx, { tenantId: '44100000-0000-4000-8000-0000000000ff', flagKey: 'fixj4.exists', enabled: true, reason: '不存在的租户' }),
        ['not_found', 'invalid_input'],
      )
    })

    it('F7-4 跨租户：租户 A 身份不能写入覆盖行，也读不到租户 B 的覆盖', async () => {
      await svc.setTenantFeatureOverride(staffCtx, { tenantId: TENANT_B, flagKey: 'fixj4.exists', enabled: true, reason: '租户乙强制开启' })
      expect(await svc.isFeatureEnabledForTenant({ tenantId: TENANT_B, userId: USER_B, actor: 'MEMBER' }, 'fixj4.exists')).toBe(true)
      expect(await svc.isFeatureEnabledForTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, 'fixj4.exists')).toBe(false)

      let insertErr: unknown
      try {
        await t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, async (tx) => {
          await tx.query(
            `INSERT INTO feature_flag_tenant (tenant_id, flag_key, enabled, reason, set_by) VALUES ($1, 'fixj4.exists', true, '越权写入', $2)`,
            [TENANT_A, USER_A],
          )
        })
      } catch (e) {
        insertErr = e
      }
      expect(insertErr).toBeDefined()

      const visible = await t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, async (tx) => {
        const r = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM feature_flag_tenant WHERE tenant_id = $1`, [TENANT_B])
        return r.rows[0]?.n ?? 0
      })
      expect(visible).toBe(0)
    })
  })
})
