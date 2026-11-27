import { describe, expect, it } from 'vitest'
import { createAutopilotGuard } from '../src/index.ts'
import type { StandingGrantRecord, TenantAutonomyState } from '../src/index.ts'

const NOW_ISO = '2026-11-27T12:00:00.000Z'

const makeGrant = (overrides: Partial<StandingGrantRecord> = {}): StandingGrantRecord => ({
  id: 'grant-1',
  tenantId: 'tenant-1',
  action: 'social.post',
  status: 'ACTIVE',
  signedAtIso: '2026-11-01T00:00:00.000Z',
  expiresAtIso: '2026-12-31T00:00:00.000Z',
  usedCount: 0,
  ...overrides,
})

const makeState = (overrides: Partial<TenantAutonomyState> = {}): TenantAutonomyState => ({
  tenantId: 'tenant-1',
  pausedAll: false,
  pausedActions: new Set<string>(),
  platformPaused: false,
  grants: [makeGrant()],
  ...overrides,
})

describe('H6 常设授权守卫（createAutopilotGuard）', () => {
  it('L0 动作（fact.confirm、refund.create）永远禁止自动执行，返回 level_not_allowed', async () => {
    const state = makeState({
      customLevels: {
        'fact.confirm': 'L2',
        'refund.create': 'L2',
      },
      grants: [
        makeGrant({ id: 'grant-fact', action: 'fact.confirm' }),
        makeGrant({ id: 'grant-refund', action: 'refund.create' }),
      ],
    })
    const guard = createAutopilotGuard(() => state, () => NOW_ISO)

    const factRes = await guard.check({ action: 'fact.confirm' })
    expect(factRes).toEqual({
      allowed: false,
      grantId: null,
      reason: 'level_not_allowed',
    })

    const refundRes = await guard.check({ action: 'refund.create' })
    expect(refundRes).toEqual({
      allowed: false,
      grantId: null,
      reason: 'level_not_allowed',
    })
  })

  it('仅允许 L1 的动作（如 site.publish）不允许自动执行，返回 level_not_allowed', async () => {
    const state = makeState({
      grants: [makeGrant({ id: 'grant-pub', action: 'site.publish' })],
    })
    const guard = createAutopilotGuard(() => state, () => NOW_ISO)

    const res = await guard.check({ action: 'site.publish' })
    expect(res).toEqual({
      allowed: false,
      grantId: null,
      reason: 'level_not_allowed',
    })
  })

  it('platformPaused 为 true 时返回 paused_by_platform', async () => {
    const guard = createAutopilotGuard(
      () => makeState({ platformPaused: true }),
      () => NOW_ISO,
    )

    const res = await guard.check({ action: 'social.post' })
    expect(res.allowed).toBe(false)
    expect(res.reason).toBe('paused_by_platform')
  })

  it('租户全局暂停或单动作暂停时返回 paused_by_tenant', async () => {
    const pausedAllGuard = createAutopilotGuard(
      () => makeState({ pausedAll: true }),
      () => NOW_ISO,
    )
    const r1 = await pausedAllGuard.check({ action: 'social.post' })
    expect(r1.allowed).toBe(false)
    expect(r1.reason).toBe('paused_by_tenant')

    const pausedActionGuard = createAutopilotGuard(
      () => makeState({ pausedActions: new Set(['social.post']) }),
      () => NOW_ISO,
    )
    const r2 = await pausedActionGuard.check({ action: 'social.post' })
    expect(r2.allowed).toBe(false)
    expect(r2.reason).toBe('paused_by_tenant')
  })

  it('无对应动作的授权时返回 no_grant', async () => {
    const guard = createAutopilotGuard(
      () => makeState({ grants: [] }),
      () => NOW_ISO,
    )

    const res = await guard.check({ action: 'social.post' })
    expect(res.allowed).toBe(false)
    expect(res.reason).toBe('no_grant')
  })

  it('授权已撤销（REVOKED）时返回 revoked', async () => {
    const guard = createAutopilotGuard(
      () => makeState({ grants: [makeGrant({ status: 'REVOKED' })] }),
      () => NOW_ISO,
    )

    const res = await guard.check({ action: 'social.post' })
    expect(res.allowed).toBe(false)
    expect(res.reason).toBe('revoked')
  })

  it('授权状态为 EXPIRED、已超过 expiresAtIso 或签署期超过 90 天上限（R-090）时均返回 expired', async () => {
    const statusExpiredGuard = createAutopilotGuard(
      () => makeState({ grants: [makeGrant({ status: 'EXPIRED' })] }),
      () => NOW_ISO,
    )
    expect((await statusExpiredGuard.check({ action: 'social.post' })).reason).toBe('expired')

    const pastDueGuard = createAutopilotGuard(
      () =>
        makeState({
          grants: [
            makeGrant({
              signedAtIso: '2026-10-01T00:00:00.000Z',
              expiresAtIso: '2026-11-20T00:00:00.000Z',
            }),
          ],
        }),
      () => NOW_ISO,
    )
    const pastDueRes = await pastDueGuard.check({ action: 'social.post' })
    expect(pastDueRes.allowed).toBe(false)
    expect(pastDueRes.reason).toBe('expired')

    // 签署期为 91 天，超过 90 天硬上限（R-090）
    const over90DaysGuard = createAutopilotGuard(
      () =>
        makeState({
          grants: [
            makeGrant({
              signedAtIso: '2026-11-01T00:00:00.000Z',
              expiresAtIso: '2027-01-31T00:00:00.000Z',
            }),
          ],
        }),
      () => NOW_ISO,
    )
    const over90Res = await over90DaysGuard.check({ action: 'social.post' })
    expect(over90Res.allowed).toBe(false)
    expect(over90Res.reason).toBe('expired')
  })

  it('请求范围超出授权 scope 时返回 out_of_scope', async () => {
    const guard = createAutopilotGuard(
      () =>
        makeState({
          grants: [
            makeGrant({
              scope: { siteId: 'site-1', channel: 'linkedin' },
            }),
          ],
        }),
      () => NOW_ISO,
    )

    const wrongSite = await guard.check({
      action: 'social.post',
      scope: { siteId: 'site-2', channel: 'linkedin' },
    })
    expect(wrongSite.allowed).toBe(false)
    expect(wrongSite.reason).toBe('out_of_scope')

    const missingScope = await guard.check({ action: 'social.post' })
    expect(missingScope.allowed).toBe(false)
    expect(missingScope.reason).toBe('out_of_scope')
  })

  it('已用次数达到 maxUses 时返回 limit_reached', async () => {
    const guard = createAutopilotGuard(
      () =>
        makeState({
          grants: [makeGrant({ maxUses: 10, usedCount: 10 })],
        }),
      () => NOW_ISO,
    )

    const res = await guard.check({ action: 'social.post' })
    expect(res.allowed).toBe(false)
    expect(res.reason).toBe('limit_reached')
  })

  it('全部条件合规时放行并返回 { allowed: true, grantId, reason: ok }', async () => {
    const guard = createAutopilotGuard(
      () =>
        makeState({
          customLevels: { 'article.publish': 'L2' },
          grants: [
            makeGrant({
              id: 'grant-social-ok',
              action: 'social.post',
              scope: { siteId: 'site-1', channel: 'linkedin' },
              maxUses: 10,
              usedCount: 3,
              signedAtIso: '2026-11-01T00:00:00.000Z',
              expiresAtIso: '2027-01-30T00:00:00.000Z', // 90 天内
            }),
            makeGrant({
              id: 'grant-article-ok',
              action: 'article.publish',
            }),
          ],
        }),
      () => NOW_ISO,
    )

    const res1 = await guard.check({
      action: 'social.post',
      scope: { siteId: 'site-1', channel: 'linkedin' },
    })
    expect(res1).toEqual({
      allowed: true,
      grantId: 'grant-social-ok',
      reason: 'ok',
    })

    const res2 = await guard.check({ action: 'article.publish' })
    expect(res2).toEqual({
      allowed: true,
      grantId: 'grant-article-ok',
      reason: 'ok',
    })
  })
})
