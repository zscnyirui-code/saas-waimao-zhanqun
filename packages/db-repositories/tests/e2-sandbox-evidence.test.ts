import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'
import { connectFromEnv, DB_ENTRIES, type Db, type TenantCtx, type Tx } from '@platform/db'
import { createTestDb, type TestDb, testEngine } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (kind: number, n: number) => `e200000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => id(1, n)
const owner = (n: number) => id(2, n)
const connection = (n: number) => id(3, n)
const quote = (n: number) => id(4, n)
const plan = (n: number) => id(5, n)
const request = (n: number) => id(6, n)
const states = ['SUCCEEDED', 'REFUNDED', 'DISPUTED', 'PENDING', 'PROCESSING', 'FAILED', 'EXPIRED', 'NONE'] as const
type Result = { hasRecordedSandboxSuccess: boolean }
const cli = fileURLToPath(new URL('../scripts/check-payment-sandbox-local.ts', import.meta.url))

async function read(db: Db, tenantId: string, connectionId: string): Promise<Result> {
  const path = '../src/payment-sandbox-evidence.ts'
  const mod = (await import(path)) as {
    readRecordedSandboxSuccess(db: Db, scope: { tenantId: string; connectionId: string }): Promise<Result>
  }
  return mod.readRecordedSandboxSuccess(db, { tenantId, connectionId })
}

async function seed(t: TestDb, n: number, state: (typeof states)[number]) {
  // 完整迁移；以正常商户身份创建测试连接和单据。只是入库的合成记录，未调用任何支付机构。
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
      VALUES ('${tenant(n)}','e2-fixture-${n}','Example','示例','VN','lighting','1.0','ACTIVE');
    INSERT INTO user_account (id,email,display_name) VALUES ('${owner(n)}','e2-${n}@example.test','Example');
    INSERT INTO membership (tenant_id,user_id,role) VALUES ('${tenant(n)}','${owner(n)}','OWNER');
    RESET ROLE;
  `)
  await t.db.asTenant({ tenantId: tenant(n), userId: owner(n), actor: 'MEMBER' }, async (tx) => {
    await tx.query(
      `INSERT INTO psp_connection (id,tenant_id,provider,adapter,connector_ref,connected_by)
       VALUES ($1,$2,'PAYPAL','HYPERSWITCH','fixture-connection',$3)`,
      [connection(n), tenant(n), owner(n)],
    )
    if (state === 'NONE') return
    await tx.query(`INSERT INTO quote (id,tenant_id,kind,currency) VALUES ($1,$2,'PROFORMA','USD')`, [quote(n), tenant(n)])
    await tx.query(`INSERT INTO quote_line (tenant_id,quote_id,description,quantity,unit_price_minor,price_source) VALUES ($1,$2,'Fixture',1,100,'MANUAL')`, [
      tenant(n),
      quote(n),
    ])
    await tx.query(
      `UPDATE quote SET status='SENT',approved_by=$1,valid_until=now()+interval '7 days',public_token_hash=sha256(convert_to(id::text,'UTF8')) WHERE id=$2`,
      [owner(n), quote(n)],
    )
    await tx.query(`INSERT INTO quote_version (tenant_id,quote_id,document) VALUES ($1,$2,'{"seller":"Fixture"}')`, [tenant(n), quote(n)])
    await tx.query(
      `INSERT INTO payment_plan (id,tenant_id,quote_id,currency,total_minor,milestones)
       VALUES ($1,$2,$3,'USD',100,'[{"seq":1,"kind":"CUSTOM","label":"Fixture","amount_minor":100}]')`,
      [plan(n), tenant(n), quote(n)],
    )
  })
  if (state === 'NONE') return
  const prep =
    state === 'REFUNDED' || state === 'DISPUTED'
      ? `
    UPDATE payment_request SET status='SUCCEEDED' WHERE id='${request(n)}';
    INSERT INTO dispute (tenant_id,payment_request_id,provider,provider_dispute_id,currency,amount_minor,opened_at)
      VALUES ('${tenant(n)}','${request(n)}','PAYPAL','fixture-outcome-${n}','USD',100,now());
    ${
      state === 'REFUNDED'
        ? `UPDATE payment_request SET status='DISPUTED' WHERE id='${request(n)}';
      UPDATE dispute SET status='LOST' WHERE payment_request_id='${request(n)}';`
        : ''
    }
  `
      : ''
  const finish = state === 'PENDING' ? '' : `UPDATE payment_request SET status='${state}' WHERE id='${request(n)}';`
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO psp_capability (tenant_id,psp_connection_id,capability,status) VALUES ('${tenant(n)}','${connection(n)}','PAYMENTS','ACTIVE');
    INSERT INTO payment_request (id,tenant_id,plan_id,quote_id,milestone_seq,milestone_kind,label,method,psp_connection_id,provider,currency,amount_minor,expires_at,idempotency_key)
      VALUES ('${request(n)}','${tenant(n)}','${plan(n)}','${quote(n)}',1,'CUSTOM','Fixture','PSP','${connection(n)}','PAYPAL','USD',100,now()+interval '1 day','fixture-e2-request-${n}');
    ${prep}
    ${finish}
    RESET ROLE;
  `)
}

function invoke(args: string[], env: NodeJS.ProcessEnv) {
  expect(existsSync(cli), '本地操作员入口应存在').toBe(true)
  return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli, ...args], { env, encoding: 'utf8', timeout: 10_000 })
}

async function localWorkerEnv(fixtureDb: TestDb) {
  const raw = process.env.TEST_WORKER_DATABASE_URL
  if (!raw) throw new Error('真实数据库验收需要独立的本机 worker 测试入口')
  const u = new URL(raw)
  if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || u.username !== DB_ENTRIES.worker.login || u.search || u.hash)
    throw new Error('只接受本机 worker 测试入口')
  const result = await fixtureDb.admin.query<{ name: string }>('SELECT current_database() AS name')
  const name = result.rows[0]?.name
  if (!name || !/^test_[a-z0-9_]+$/.test(name)) throw new Error('只接受新建的验收数据库')
  u.pathname = `/${name}`
  return { APP_PROFILE: 'local', DATABASE_URL: u.href }
}

async function workerFor(fixtureDb: TestDb): Promise<Db> {
  // 真实库通过应用入口核对真实 worker 登录；内存库用同一个工厂选 worker 角色，不冒充实际登录。
  return fixtureDb.engine === 'real'
    ? connectFromEnv({ entry: 'worker', env: await localWorkerEnv(fixtureDb) })
    : createDb(fixtureDb.appDriver, { entry: 'worker' })
}

let t: TestDb
let projected: TestDb
let worker: Db
let projectedWorker: Db

beforeAll(async () => {
  const files = loadMigrations()
  t = await createTestDb({ files, cache: false })
  for (const [i, state] of states.entries()) await seed(t, i + 1, state)
  // 独立的值表补充真值表：只存允许读取的两张表的投影，不切 LIVE 模式、也不改完整迁移库中的约束。
  projected = await createTestDb({ files: files.filter((f) => Number(f.name.slice(0, 4)) <= 6), cache: false })
  await projected.admin.exec(`
    CREATE TABLE psp_connection (tenant_id uuid NOT NULL,id uuid NOT NULL);
    CREATE TABLE payment_request (tenant_id uuid NOT NULL,psp_connection_id uuid,livemode boolean,status text);
    GRANT SELECT ON psp_connection,payment_request TO app_user;
    INSERT INTO psp_connection VALUES ('${tenant(1)}','${connection(1)}'),('${tenant(1)}','${connection(2)}');
    INSERT INTO payment_request VALUES
      ('${tenant(1)}','${connection(1)}',true,'SUCCEEDED'),('${tenant(1)}','${connection(1)}',true,'REFUNDED'),
      ('${tenant(1)}',NULL,NULL,'SUCCEEDED'),('${tenant(1)}','${connection(1)}',NULL,'SUCCEEDED'),('${tenant(1)}','${connection(2)}',false,'REFUNDED');
  `)
  worker = await workerFor(t)
  projectedWorker = await workerFor(projected)
}, 120_000)
afterAll(async () => {
  if (t?.engine === 'real') await Promise.all([worker?.close(), projectedWorker?.close()])
  await Promise.all([t?.close(), projected?.close()])
})

describe('E2-10 仅读取已记录的沙箱成功证据', () => {
  it.each(states.map((state, i) => ({ n: i + 1, state, expected: state === 'SUCCEEDED' || state === 'REFUNDED' })))(
    '完整迁移库：$state -> $expected',
    async ({ n, expected }) => {
      expect(await read(worker, tenant(n), connection(n))).toEqual({ hasRecordedSandboxSuccess: expected })
    },
  )

  it('同租户其他连接、正式成功或退款以及空模式的记录都不是当前连接的沙箱成功记录', async () => {
    expect(await read(projectedWorker, tenant(1), connection(1))).toEqual({ hasRecordedSandboxSuccess: false })
    expect(await read(projectedWorker, tenant(1), connection(2))).toEqual({ hasRecordedSandboxSuccess: true })
  })

  it('使用租户内只读 SYSTEM 入口，没有会话用户；结果只返回布尔事实', async () => {
    const contexts: TenantCtx[] = []
    const observed: Db = {
      ...worker,
      asTenant: (ctx, fn) => {
        contexts.push(ctx)
        return worker.asTenant(ctx, async (tx: Tx) => {
          const value = await tx.query<{ setting: string }>("SELECT current_setting('transaction_read_only') AS setting")
          expect(value.rows[0]?.setting).toBe('on')
          return fn(tx)
        })
      },
    }
    expect(await read(observed, tenant(1), connection(1))).toEqual({ hasRecordedSandboxSuccess: true })
    expect(contexts.length).toBeGreaterThan(0)
    for (const ctx of contexts) {
      expect(ctx).toMatchObject({ tenantId: tenant(1), actor: 'SYSTEM', readOnly: true })
      expect(ctx.userId ?? null).toBeNull()
    }
  })

  it('不存在与其他租户连接使用相同通用 not_found', async () => {
    const errors: AppError[] = []
    for (const id of [connection(77), connection(2)]) {
      try {
        await read(worker, tenant(1), id)
        expect.fail('应为 not_found')
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        expect(err).toMatchObject({ code: 'not_found' })
        errors.push(err as AppError)
      }
    }
    expect(errors[0]?.toJSON()).toEqual(errors[1]?.toJSON())
  })

  it.each([
    [tenant(1), 'not-a-uuid'],
    ['short-tenant', connection(1)],
  ])('普通 ID 格式错误，在连接数据库之前报告 invalid_input', async (tid, cid) => {
    // 用非 worker 的角色清单确认 ID 校验优先；桩没有底层数据库。
    const asTenant = vi.fn()
    const inputCheckOnly = { roles: DB_ENTRIES.all.roles, asTenant } as unknown as Db
    await expect(read(inputCheckOnly, tid, cid)).rejects.toMatchObject({ name: 'AppError', code: 'invalid_input' })
    expect(asTenant).not.toHaveBeenCalled()
  })

  it.each(['all', 'admin', 'ops', 'edge'] as const)('有效 ID 搭配 %s 而非完整 worker 角色时，在事务之前返回 forbidden', async (entry) => {
    // 单元契约：此桩只有角色清单，根本没有连接；不尝试访问任何记录。
    const asTenant = vi.fn().mockRejectedValue(new Error('非 worker 不应打开事务'))
    const wrongEntry = { roles: DB_ENTRIES[entry].roles, asTenant } as unknown as Db
    await expect(read(wrongEntry, tenant(1), connection(1))).rejects.toMatchObject({ name: 'AppError', code: 'forbidden' })
    expect(asTenant).not.toHaveBeenCalled()
  })

  it.each([
    { profile: 'local', suffix: '', args: [tenant(1)] },
    { profile: 'local', suffix: '', args: [tenant(1), connection(1), 'extra'] },
    { profile: 'staging', suffix: '', args: [tenant(1), connection(1)] },
    { profile: 'local', suffix: '?application_name=example', args: [tenant(1), connection(1)] },
    { profile: 'local', suffix: '#example', args: [tenant(1), connection(1)] },
  ])('本地 CLI 拒绝无效的参数或配置，不输出连接串或堆栈', ({ profile, args, suffix }) => {
    const local = `postgresql://app_login_worker@127.0.0.1:1/e2_fixture${suffix}`
    const run = invoke(args, { APP_PROFILE: profile, DATABASE_URL: local })
    expect(run.error).toBeUndefined()
    expect(run.status).not.toBe(0)
    expect(run.stdout).toBe('')
    expect(run.stderr.trim()).not.toBe('')
    expect(run.stderr).not.toMatch(/postgresql:|postgres:|127\.0\.0\.1|at file:|node:internal|ECONNREFUSED/)
  })

  it.skipIf(testEngine() !== 'real' || !process.env.TEST_WORKER_DATABASE_URL)(
    '本机真实 worker CLI：仅输出对应连接的布尔 JSON，未找到不输出数据',
    async () => {
      const env = await localWorkerEnv(t)
      const u = new URL(env.DATABASE_URL)
      for (const [n, expected] of [
        [1, true],
        [4, false],
      ] as const) {
        const run = invoke([tenant(n), connection(n)], env)
        expect(run.error).toBeUndefined()
        expect(run.status).toBe(0)
        expect(run.stderr).toBe('')
        expect(JSON.parse(run.stdout)).toEqual({ hasRecordedSandboxSuccess: expected })
      }
      const missing = invoke([tenant(1), connection(77)], env)
      expect(missing.status).not.toBe(0)
      expect(missing.stdout).toBe('')
      expect(missing.stderr.trim()).not.toBe('')
      expect(missing.stderr).not.toMatch(/postgresql:|postgres:|127\.0\.0\.1|at file:|node:internal/)
      expect(missing.stderr.includes(u.href)).toBe(false)
      if (u.password) expect(missing.stderr.includes(u.password)).toBe(false)
    },
    40_000,
  )
})
