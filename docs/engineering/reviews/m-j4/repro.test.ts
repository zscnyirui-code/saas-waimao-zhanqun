// M-J4 交叉评审复现探针（PGlite，只读演示）：cd packages/migration-auditor && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-j4
import { createTestDb } from '../../../../packages/db/src/testing.ts'
import { createEnvAndReleaseGovernanceService } from '../../../../packages/migration-auditor/src/env-and-release.ts'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'

const TA = '44000000-0000-4000-8000-00000000000a', TB = '44000000-0000-4000-8000-00000000000b'
const UA = '44000000-1111-4000-8000-00000000000a', UB = '44000000-1111-4000-8000-00000000000b'
const STAFF = '44000000-2222-4000-8000-000000000009'
let t: any, svc: any
const sctx = { staffId: STAFF, reason: 'repro xr m-j4 probe' }
beforeAll(async () => {
  t = await createTestDb({ engine: 'pglite' })
  await t.admin.exec(`SET ROLE app_platform; SET app.staff_id='${STAFF}'; SET app.access_reason='repro seed';
   INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
   ('${TA}','repro-alpha','RA Co','甲','MY','lighting','1.0','ACTIVE'),('${TB}','repro-beta','RB Co','乙','SG','appliance','1.0','ACTIVE');
   INSERT INTO user_account (id,email,display_name,email_verified_at) VALUES ('${UA}','a@x.example','a',now()),('${UB}','b@x.example','b',now()),('${STAFF}','s@x.example','s',now());
   INSERT INTO membership (tenant_id,user_id,role) VALUES ('${TA}','${UA}','OWNER'),('${TB}','${UB}','OWNER');
   INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
   RESET app.access_reason; RESET app.staff_id; RESET ROLE;`)
  svc = createEnvAndReleaseGovernanceService({ db: t.db })
}, 60000)
afterAll(async () => { await t.close() })

describe('probe', () => {
  it('P1 canary: ROLLED_BACK 之后再给正常指标会复活并 PROMOTED', async () => {
    await svc.startCanaryRelease(sctx, { releaseId: 'r1', previousStableVersion: 'v1', candidateVersion: 'v2-bad' })
    const rb = await svc.evaluateCanaryStep(sctx, 'r1', { errorRateBps: 999, p95LatencyMs: 999 })
    const s2 = await svc.evaluateCanaryStep(sctx, 'r1', { errorRateBps: 0, p95LatencyMs: 0 })
    const s3 = await svc.evaluateCanaryStep(sctx, 'r1', { errorRateBps: 0, p95LatencyMs: 0 })
    console.log('P1', rb.status, '->', s2.status, s2.trafficPercent, '->', s3.status, s3.trafficPercent, 'active=', s3.activeVersion)
  })
  it('P2 canary: 缺失/NaN 指标不触发回滚而放量', async () => {
    await svc.startCanaryRelease(sctx, { releaseId: 'r2', previousStableVersion: 'v1', candidateVersion: 'v2' })
    const a = await svc.evaluateCanaryStep(sctx, 'r2', { errorRateBps: NaN, p95LatencyMs: undefined })
    const b = await svc.evaluateCanaryStep(sctx, 'r2', { errorRateBps: -1, p95LatencyMs: -1 })
    console.log('P2', a.status, a.trafficPercent, b.status, b.trafficPercent)
  })
  it('P3 canary: 同 releaseId 重启会覆盖已回滚状态', async () => {
    await svc.startCanaryRelease(sctx, { releaseId: 'r3', previousStableVersion: 'v1', candidateVersion: 'v2-bad' })
    await svc.evaluateCanaryStep(sctx, 'r3', { errorRateBps: 999, p95LatencyMs: 1 })
    const again = await svc.startCanaryRelease(sctx, { releaseId: 'r3', previousStableVersion: 'v1', candidateVersion: 'v2-bad' })
    console.log('P3', again.status, again.trafficPercent)
  })
  it('P4 三步校验绕过', () => {
    const mk = (expandSql: string, contractSql = 'SELECT 1', mig = 'SELECT 1') => svc.validateThreeStepDbChangePlan({ changeId: 'x', steps: [
      { phase: 'EXPAND', sql: expandSql, rollbackSql: 'SELECT 1' },
      { phase: 'MIGRATE_DUAL_WRITE', sql: mig, rollbackSql: 'SELECT 1', dualWriteFlagKey: 'no.such.flag' },
      { phase: 'CONTRACT', sql: contractSql, rollbackSql: 'SELECT 1', backupVerified: true } ] }).valid
    const cases: Record<string, string> = {
      dropNoKeyword: 'ALTER TABLE product DROP legacy_sku',
      renameNoKeyword: 'ALTER TABLE product RENAME legacy_sku TO modern_sku',
      dropComment: 'ALTER TABLE product DROP/**/COLUMN legacy_sku',
      truncate: 'TRUNCATE product',
      deleteAll: 'DELETE FROM product',
      alterType: 'ALTER TABLE product ALTER COLUMN sku TYPE int USING 0',
      setNotNull: 'ALTER TABLE product ALTER COLUMN sku SET NOT NULL',
      dropIndex: 'DROP INDEX product_pkey_idx',
      dropSchema: 'DROP SCHEMA public CASCADE',
    }
    for (const [k, v] of Object.entries(cases)) console.log('P4', k, 'valid=', mk(v))
    console.log('P4 MIGRATE 阶段直接 DROP TABLE valid=', mk('ALTER TABLE p ADD COLUMN c text', 'SELECT 1', 'DROP TABLE product'))
  })
  it('P5 启动守卫：未声明 PII / 未声明沙盒时默认放行（自报）', () => {
    console.log('P5', JSON.stringify(svc.validateEnvironmentBoot({ envKey: 'production' } as any)))
    console.log('P5 undefined env', JSON.stringify(svc.validateEnvironmentBoot({ envKey: undefined, sandboxEnabled: false, usesRealPiiInStaging: false } as any)))
    console.log('P5 preview+真PII', JSON.stringify(svc.validateEnvironmentBoot({ envKey: 'preview', sandboxEnabled: true, usesRealPiiInStaging: true })))
  })
  it('P6 feature_enabled 跨租户：A 用 p_tenant=B 查询', async () => {
    await svc.upsertFeatureFlag(sctx, { key: 'x.only_b', description: 'd', enabled: true, rolloutPercent: 0, industries: [] })
    await svc.setTenantFeatureOverride(sctx, { tenantId: TB, flagKey: 'x.only_b', enabled: true, reason: 'only b' })
    const r = await t.db.asTenant({ tenantId: TA, userId: UA, actor: 'MEMBER' }, async (tx: any) => (await tx.query(`SELECT feature_enabled('x.only_b', $1::uuid) AS e, (SELECT prosecdef FROM pg_proc WHERE proname='feature_enabled') AS secdef`, [TB])).rows[0])
    const rb = await t.db.asTenant({ tenantId: TB, userId: UB, actor: 'MEMBER' }, async (tx: any) => (await tx.query(`SELECT feature_enabled('x.only_b') AS e`)).rows[0])
    console.log('P6 A查B', JSON.stringify(r), 'B查自己', JSON.stringify(rb))
    let err = ''
    try { await t.db.asTenant({ tenantId: TA, userId: UA, actor: 'MEMBER' }, async (tx: any) => tx.query(`UPDATE feature_flag_tenant SET enabled=false`)) } catch (e: any) { err = e.message }
    let err2 = ''
    try { await t.db.asTenant({ tenantId: TA, userId: UA, actor: 'MEMBER' }, async (tx: any) => tx.query(`INSERT INTO feature_flag_tenant (tenant_id,flag_key,enabled,reason,set_by) VALUES ('${TA}','x.only_b',true,'self grant','${UA}')`)) } catch (e: any) { err2 = e.message }
    console.log('P6 商户改/自开', err.slice(0, 80), '|', err2.slice(0, 80))
  })
  it('P7 setTenantFeatureOverride 不存在租户 / 审计', async () => {
    let e = ''
    try { await svc.setTenantFeatureOverride(sctx, { tenantId: '44000000-0000-4000-8000-0000000000ff', flagKey: 'x.only_b', enabled: true, reason: 'ghost tenant' }) } catch (x: any) { e = x.message }
    console.log('P7', e.slice(0, 100))
  })
})
