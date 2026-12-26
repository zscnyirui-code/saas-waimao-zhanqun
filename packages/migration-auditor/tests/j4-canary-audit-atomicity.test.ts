// J4 / I3-01: only the local drill state machine. No deployment, database connection or traffic adapter.
import type { Db, Tx } from '@platform/db'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createEnvAndReleaseGovernanceService } from '../src/index.ts'

const staff = { staffId: '44000000-2222-4000-8000-000000000009', reason: 'J4 synthetic audit receipt drill' }
const drill = { releaseId: 'local-drill', previousStableVersion: 'stable', candidateVersion: 'candidate', isDrill: true }
const healthy = { errorRateBps: 1, p95LatencyMs: 10 }
const unhealthy = { errorRateBps: 900, p95LatencyMs: 2_000 }
const noOutcomes = { canaryPromotions: 0, canaryRollbacks: 0 }
const actions = ['started', 'promoted', 'rolled_back'] as const
type Action = (typeof actions)[number]

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('unexpected network request in drill')
    }),
  )
})
afterEach(() => {
  const requests = globalThis.fetch
  vi.unstubAllGlobals()
  expect(requests).not.toHaveBeenCalled()
})

function setup(reject?: Action) {
  const committed: Action[] = []
  const aborted: Action[] = []
  const unexpected = (): never => {
    throw new Error('unexpected non-platform database call')
  }
  const db: Db = {
    roles: ['app_platform'],
    asTenant: unexpected,
    asPublic: unexpected,
    asAuth: unexpected,
    asSystem: unexpected,
    close: async () => {},
    async asPlatform(ctx, work) {
      expect(ctx).toMatchObject(staff)
      const pending: Action[] = []
      const tx: Tx = {
        role: 'app_platform',
        userId: null,
        tenantId: null,
        async query(sql, params) {
          expect(sql).toMatch(/insert\s+into\s+audit_log/i)
          const args = JSON.stringify(params)
          expect(args).toContain(drill.releaseId)
          const action = actions.find((name) => (sql + args).includes(`j4.release.canary_${name}`))
          if (!action) throw new Error('unrecognized drill action')
          pending.push(action)
          return { rows: [], rowCount: 1 }
        },
      }
      // The write was staged, but this synthetic transaction definitively rolled back before commit.
      const result = await work(tx)
      if (reject && pending.includes(reject)) {
        aborted.push(...pending)
        throw new Error('synthetic audit rollback')
      }
      committed.push(...pending)
      return result
    },
  }
  const svc = createEnvAndReleaseGovernanceService({ db })
  const start = () => svc.startCanaryRelease(staff, drill)
  const evaluate = (sample = healthy) => svc.evaluateCanaryStep(staff, drill.releaseId, sample)
  const finish = async (action: 'promoted' | 'rolled_back') => {
    if (action === 'rolled_back') return evaluate(unhealthy)
    for (const _ of svc.loadEnvironmentMatrix().canaryPolicy.stagesPercent.slice(1, -1)) await evaluate()
    return evaluate()
  }
  return { committed, aborted, start, evaluate, finish, metrics: svc.getReleaseGovernanceMetrics }
}

it('does not accept a healthy step for a start that never committed', async () => {
  const { start, evaluate, aborted, committed, metrics } = setup('started')
  await expect(start()).rejects.toThrow()
  expect(aborted).toEqual(['started'])
  expect(committed).toEqual([])
  // Do not prescribe a retry code. An unrecorded start must not be usable as an active release.
  await expect(evaluate()).rejects.toThrow()
  expect(committed).toEqual([])
  expect(metrics()).toMatchObject(noOutcomes)
})

it.each(['promoted', 'rolled_back'] as const)('does not count a %s drill without its terminal audit receipt', async (action) => {
  const { start, finish, aborted, committed, metrics } = setup(action)
  expect(await start()).toMatchObject({ status: 'CANARY_RUNNING', isDrill: true })
  await expect(finish(action)).rejects.toThrow()
  expect(aborted).toEqual([action])
  expect(committed).toEqual(['started'])
  expect(metrics()).toMatchObject(noOutcomes)
})

it.each(['promoted', 'rolled_back'] as const)('records a %s drill exactly once when the audit commits', async (action) => {
  const { start, finish, aborted, committed, metrics } = setup()
  await start()
  const promoted = action === 'promoted'
  expect(await finish(action)).toMatchObject({
    status: promoted ? 'PROMOTED' : 'ROLLED_BACK',
    activeVersion: promoted ? drill.candidateVersion : drill.previousStableVersion,
    isDrill: true,
  })
  expect(aborted).toEqual([])
  expect(committed).toEqual(['started', action])
  expect(metrics()).toMatchObject({ canaryPromotions: promoted ? 1 : 0, canaryRollbacks: promoted ? 0 : 1 })
})
