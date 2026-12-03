// FIX-M-J4 首轮修复后预审发现的反例验收测试（J2-03：由独立测试作者编写，实现者不得修改）。
//
// 接口约定：
// A. 纯函数 svc.validateThreeStepDbChangePlan 与查库版 svc.validateThreeStepDbChangePlanWithDb(ctx, input)
//    在 EXPAND 阶段：
//    - 拒绝一切 RENAME（省略 COLUMN 的列改名、RENAME CONSTRAINT、表改名）；
//    - 字符串常量、注释的剥离必须与 PostgreSQL 词法一致，不能被 '--x' / '/*' 之类的字面量骗过而漏掉后续语句；
//    - DO 块、EXECUTE 动态 SQL 一律视为不可审计而拒绝；
//    - ALTER COLUMN ... TYPE 对带引号标识符、非 ASCII 标识符同样拒绝；
//    - 字符串常量（含美元引号 $tag$...$tag$）与 COMMENT ON 文本里的关键字不得误报。
//    违规时 valid=false，且至少一条 violation 含 'EXPAND'。
// B. local-server 启动守卫：档位只从 APP_PROFILE 读（与 @platform/adapters resolveAppProfile 一致，缺省 local），
//    APP_ENV 不再作为档位来源。createLocalPlatformCluster()/createLocalPlatformClusterImpl() 在
//    APP_PROFILE ∈ {production, staging} 且 ADAPTER_MODE !== 'live' 时同步抛 AppError（失败关闭），
//    code ∈ {precondition_failed, invalid_input}；APP_PROFILE 未设、APP_ENV=development 时正常创建。
// C. setTenantFeatureOverride：tenantId 不是 uuid 时抛 AppError('invalid_input')，不漏出原始 pg 错误。

import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createEnvAndReleaseGovernanceService } from '../src/index.ts'
import { createLocalPlatformCluster } from '../../local-server/src/index.ts'

const STAFF_ID = '44200000-2222-4000-8000-000000000009'
const staffCtx = { staffId: STAFF_ID, reason: 'FIX-M-J4 预审反例验收：三步变更与开关覆盖' }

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

const planWithExpand = (sql: string, flagKey = 'fixj4pre.dual_write') => ({
  changeId: 'fixj4pre-change',
  steps: [
    { phase: 'EXPAND' as const, sql, rollbackSql: 'SELECT 1' },
    { phase: 'MIGRATE_DUAL_WRITE' as const, sql: 'UPDATE product SET sku_v2 = sku', rollbackSql: 'UPDATE product SET sku_v2 = NULL', dualWriteFlagKey: flagKey },
    { phase: 'CONTRACT' as const, sql: 'ALTER TABLE product DROP COLUMN sku', rollbackSql: 'ALTER TABLE product ADD COLUMN sku text', backupVerified: true },
  ],
})

const MUST_REJECT = [
  'ALTER TABLE product RENAME sku TO legacy_sku',
  'ALTER TABLE p RENAME CONSTRAINT a TO b',
  'ALTER TABLE p RENAME TO q',
  "SELECT '--x'; DROP TABLE users;",
  "SELECT '/*'; DROP TABLE users; -- */",
  "DO $$ BEGIN EXECUTE 'DR' || 'OP TABLE users'; END $$",
  'ALTER TABLE p ALTER COLUMN "weird col" TYPE text',
  'ALTER TABLE p ALTER COLUMN 列名 TYPE text',
]

const MUST_ACCEPT = [
  "COMMENT ON COLUMN p.c IS 'never drop this'",
  "ALTER TABLE p ADD COLUMN status text DEFAULT 'truncate'",
  "CREATE TABLE t (note text DEFAULT 'delete from x')",
  'INSERT INTO t (note) VALUES ($tag$ drop $tag$)',
]

describe('FIX-M-J4 预审发现反例验收', () => {
  let t: TestDb
  let svc: Svc

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`
      SET ROLE app_platform;
      SET app.staff_id = '${STAFF_ID}';
      SET app.access_reason = 'FIX-M-J4 预审反例验收预置平台员工';
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${STAFF_ID}', 'ops@fixj4pre.example', '平台发布工程师', now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF_ID}', 'OPERATIONS');
      RESET app.access_reason;
      RESET app.staff_id;
      RESET ROLE;
    `)
    svc = createEnvAndReleaseGovernanceService({ db: t.db })
    await svc.upsertFeatureFlag(staffCtx, { key: 'fixj4pre.dual_write', description: '双写控制开关', enabled: false, rolloutPercent: 0 })
  }, 60_000)

  afterAll(async () => {
    await t?.close()
  })

  describe('P1 EXPAND 绕过（纯函数）', () => {
    MUST_REJECT.forEach((sql, idx) => {
      it(`P1-${idx + 1} EXPAND 拒绝：${JSON.stringify(sql)}`, () => {
        const res = svc.validateThreeStepDbChangePlan(planWithExpand(sql))
        expect(res.valid).toBe(false)
        expect(res.violations.some((v) => v.includes('EXPAND'))).toBe(true)
      })
    })
  })

  describe('P1 EXPAND 绕过（查库版同样拒绝）', () => {
    MUST_REJECT.forEach((sql, idx) => {
      it(`P1-DB-${idx + 1} EXPAND 拒绝：${JSON.stringify(sql)}`, async () => {
        const res = await svc.validateThreeStepDbChangePlanWithDb(staffCtx, planWithExpand(sql))
        expect(res.valid).toBe(false)
        expect(res.violations.some((v) => v.includes('EXPAND'))).toBe(true)
      })
    })
  })

  describe('P2 字符串常量与注释文本不得误报', () => {
    MUST_ACCEPT.forEach((sql, idx) => {
      it(`P2-${idx + 1} EXPAND 合法：${JSON.stringify(sql)}`, async () => {
        const res = svc.validateThreeStepDbChangePlan(planWithExpand(sql))
        expect(res.violations).toEqual([])
        expect(res.valid).toBe(true)
        const resDb = await svc.validateThreeStepDbChangePlanWithDb(staffCtx, planWithExpand(sql))
        expect(resDb.violations).toEqual([])
        expect(resDb.valid).toBe(true)
      })
    })
  })

  describe('P3 local-server 启动守卫只认 APP_PROFILE', () => {
    let saved: NodeJS.ProcessEnv
    beforeEach(() => {
      saved = { ...process.env }
      delete process.env.APP_PROFILE
      delete process.env.APP_ENV
      delete process.env.ADAPTER_MODE
    })
    afterEach(() => {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
      Object.assign(process.env, saved)
    })

    it('P3-1 APP_PROFILE=production 且未设 ADAPTER_MODE：创建集群失败关闭', async () => {
      process.env.APP_PROFILE = 'production'
      await expectAppError(() => createLocalPlatformCluster(), ['precondition_failed', 'invalid_input'])
    })

    it('P3-2 APP_PROFILE=production 且 ADAPTER_MODE=sandbox：创建集群失败关闭', async () => {
      process.env.APP_PROFILE = 'production'
      process.env.ADAPTER_MODE = 'sandbox'
      await expectAppError(() => createLocalPlatformCluster(), ['precondition_failed', 'invalid_input'])
    })

    it('P3-3 APP_PROFILE=staging 且未设 ADAPTER_MODE：创建集群失败关闭', async () => {
      process.env.APP_PROFILE = 'staging'
      await expectAppError(() => createLocalPlatformCluster(), ['precondition_failed', 'invalid_input'])
    })

    it('P3-4 APP_ENV 不再是档位来源：APP_PROFILE=production 时即使 APP_ENV=local 也失败关闭', async () => {
      process.env.APP_PROFILE = 'production'
      process.env.APP_ENV = 'local'
      await expectAppError(() => createLocalPlatformCluster(), ['precondition_failed', 'invalid_input'])
    })

    it('P3-5 APP_PROFILE 未设、APP_ENV=development：按 local 正常创建，不报错', () => {
      process.env.APP_ENV = 'development'
      expect(() => createLocalPlatformCluster()).not.toThrow()
    })
  })

  describe('P4 setTenantFeatureOverride 非 uuid tenantId', () => {
    for (const bad of ['not-a-uuid', "x'; DROP TABLE tenant; --", '']) {
      it(`P4 tenantId=${JSON.stringify(bad)} 抛 invalid_input，不漏 pg 错误`, async () => {
        const err = await expectAppError(
          svc.setTenantFeatureOverride(staffCtx, { tenantId: bad, flagKey: 'fixj4pre.dual_write', enabled: true, reason: '预审反例：非法租户标识' }),
          ['invalid_input'],
        )
        expect(err.message).not.toMatch(/invalid input syntax|uuid:/i)
      })
    }
  })
})
