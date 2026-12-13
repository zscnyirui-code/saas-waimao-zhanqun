// J4 / I3-01，补充 #386：独立 PGlite 事务内完成 INSERT 后、提交前注入失败；只运行进程内演练。
// 原五项测试覆盖单次失败。本组要求失败后可以重试、并发动作与已提交的审计逐项对应。
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEnvAndReleaseGovernanceService } from '../src/index.ts'

const staff = { staffId: '44386000-2222-4000-8000-000000000009', reason: '金丝雀演练审计事务验收' }
const healthy = { errorRateBps: 1, p95LatencyMs: 10 }
const unhealthy = { errorRateBps: 900, p95LatencyMs: 2000 }
const noOutcomes = { canaryPromotions: 0, canaryRollbacks: 0 }
const started = 'j4.release.canary_started'
const promoted = 'j4.release.canary_promoted'
const rolledBack = 'j4.release.canary_rolled_back'
const drill = (releaseId: string) => ({ releaseId, previousStableVersion: 'v1', candidateVersion: 'v2', isDrill: true })

describe('J4 演练成功状态只来自已提交审计', () => {
  let t: TestDb
  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`
      SET ROLE app_platform;
      SET app.staff_id = '${staff.staffId}';
      SET app.access_reason = 'J4 演练审计合成数据';
      INSERT INTO user_account (id, email, display_name, email_verified_at)
        VALUES ('${staff.staffId}', 'audit@canary.example', '审计演练', now());
      INSERT INTO staff_account (user_id, role) VALUES ('${staff.staffId}', 'OPERATIONS');
      RESET app.access_reason;
      RESET app.staff_id;
      RESET ROLE;
    `)
  }, 60_000)

  afterAll(async () => {
    await t?.close()
  })

  function setup() {
    let onStaged: (() => void) | undefined
    const db: Db = {
      ...t.db,
      asPlatform(ctx, work) {
        const hook = onStaged
        onStaged = undefined
        return t.db.asPlatform(ctx, async (tx) => {
          const result = await work(tx)
          hook?.()
          return result
        })
      },
    }
    const svc = createEnvAndReleaseGovernanceService({ db })
    return {
      svc,
      start: (id: string) => svc.startCanaryRelease(staff, drill(id)),
      step: (id: string, sample = healthy) => svc.evaluateCanaryStep(staff, id, sample),
      abortNext: () => {
        onStaged = () => {
          throw new Error('synthetic rollback before commit')
        }
      },
      observeNext: (fn: () => void) => {
        onStaged = fn
      },
    }
  }

  async function audit(id: string) {
    return t.db.asPlatform(staff, async (tx) => {
      const { rows } = await tx.query<{ action: string }>(
        `SELECT action FROM audit_log WHERE metadata->>'releaseId' = $1
         AND actor_id = $2 AND action LIKE 'j4.release.canary_%' ORDER BY action`,
        [id, staff.staffId],
      )
      return rows.map((row) => row.action).sort()
    })
  }

  it('启动事务撤回后，同一编号可重试并只留一份启动凭证', async () => {
    const { abortNext, start, step } = setup()
    const id = 'recover-start'
    abortNext()
    await expect(start(id)).rejects.toThrow()
    expect(await audit(id)).toEqual([])
    await expect(start(` ${id} `)).resolves.toMatchObject({ releaseId: id, status: 'CANARY_RUNNING', trafficPercent: 5 })
    await expect(step(id)).resolves.toMatchObject({ status: 'CANARY_RUNNING', trafficPercent: 25 })
    expect(await audit(id)).toEqual([started])
  })

  it.each(['PROMOTED', 'ROLLED_BACK'] as const)('%s 事务撤回后保留原阶段，可重试一次且只记录一次', async (status) => {
    const id = `retry-${status}`
    const { svc, abortNext, start, step } = setup()
    const promote = status === 'PROMOTED'
    await start(id)
    await expect(step(id)).resolves.toMatchObject({ status: 'CANARY_RUNNING', trafficPercent: 25 })
    const finish = () => step(id, promote ? healthy : unhealthy)
    abortNext()
    await expect(finish()).rejects.toThrow()
    expect(await audit(id)).toEqual([started])
    expect(svc.getReleaseGovernanceMetrics()).toMatchObject(noOutcomes)
    await expect(finish()).resolves.toMatchObject({ status, trafficPercent: promote ? 100 : 0, activeVersion: promote ? 'v2' : 'v1' })
    await expect(finish()).rejects.toThrow()
    expect(await audit(id)).toEqual([promote ? promoted : rolledBack, started])
    expect(svc.getReleaseGovernanceMetrics()).toMatchObject({ canaryPromotions: promote ? 1 : 0, canaryRollbacks: promote ? 0 : 1 })
  })

  it.each(['PROMOTED', 'ROLLED_BACK'] as const)('%s 审计尚未提交时观察不到成功计数', async (status) => {
    const { start, step, observeNext, svc } = setup()
    const id = `precommit-${status}`
    await start(id)
    await step(id)
    let observed: ReturnType<typeof svc.getReleaseGovernanceMetrics> | undefined
    observeNext(() => {
      observed = svc.getReleaseGovernanceMetrics()
    })
    await expect(step(id, status === 'PROMOTED' ? healthy : unhealthy)).resolves.toMatchObject({ status })
    expect(observed).toMatchObject(noOutcomes)
    expect(await audit(id)).toEqual([status === 'PROMOTED' ? promoted : rolledBack, started])
  })

  it('并发启动按去空白后的同一编号互斥，另一个编号仍独立成功', async () => {
    const { start } = setup()
    const id = 'start-race'
    const peer = 'start-peer'
    const results = await Promise.allSettled([start(id), start(` ${id} `), start(peer)])
    expect(results.slice(0, 2).filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results[2]).toMatchObject({ status: 'fulfilled', value: { releaseId: peer, status: 'CANARY_RUNNING' } })
    expect(await audit(id)).toEqual([started])
    expect(await audit(peer)).toEqual([started])
  })

  it('同一编号同时收到晋级与回滚样本，只能产生一个终态，另一个编号不受影响', async () => {
    const { start, step, svc } = setup()
    const id = 'finish-race'
    const peer = 'finish-peer'
    await start(id)
    await start(peer)
    await step(id)
    const pair = await Promise.allSettled([step(id), step(` ${id} `, unhealthy)])
    const successes = pair.flatMap((r) => (r.status === 'fulfilled' ? [r.value.status] : []))
    expect(successes).toHaveLength(1)
    expect(['PROMOTED', 'ROLLED_BACK']).toContain(successes[0])
    const promote = successes[0] === 'PROMOTED'
    await expect(step(peer)).resolves.toMatchObject({ releaseId: peer, status: 'CANARY_RUNNING', trafficPercent: 25 })
    expect(await audit(id)).toEqual([promote ? promoted : rolledBack, started])
    expect(await audit(peer)).toEqual([started])
    expect(svc.getReleaseGovernanceMetrics()).toMatchObject({ canaryPromotions: promote ? 1 : 0, canaryRollbacks: promote ? 0 : 1 })
  })
})
