// I6-HOMEPAGE-404-SLO × I6-HOMEPAGE-404-INTAKE-DOT5 (C7-11 / I6-02):
// 本地双合成 ACTIVE 站点通过 publishStaticRelease 绑定发布：甲第二版仅含联系页与 404 页（缺首页），第四轮前恢复首页；
// 每 5 分钟跑 SYNTHETIC_STOREFRONT_PROBE，甲首页采样保留原状态 200→404→404→200 且询盘采样始终 200，
// 甲累计错误率按轮为 0 / 2500 / 3333 / 2500 bps，乙始终 0 bps，任意访客缺页请求不影响 SLO。
import { randomUUID } from 'node:crypto'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformScheduler } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('已发布站点版本缺失首页时巡检保留 404 原状态与询盘采样，累计错误率按轮为 0/2500/3333/2500 bps，另一站始终 0 且访客缺页不算故障', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Only in-process synthetic probes are allowed')
  })
  vi.stubGlobal('fetch', outbound)

  let clock = Date.parse('2026-12-14T09:00:00.000Z')
  const now = () => new Date(clock)
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, siteEngine, adapters, growthOps } = runtime

  async function createActiveShop(slug: string, ip: string) {
    const otp = await tenancy.requestLoginOtp({ email: `owner@${slug}.example`, ip })
    const { tenant } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      ip,
      userId: randomUUID(),
      tenantName: `Shop ${slug}`,
      tenantSlug: slug,
      idempotencyKey: `reg-${slug}`,
    })
    const hostname = siteEngine.allocatePlatformSubdomain(tenant.id, tenant.slug)
    return { id: tenant.id, slug, hostname }
  }

  const alpha = await createActiveShop('alpha-home-slo', '192.0.2.61')
  const beta = await createActiveShop('beta-home-slo', '192.0.2.62')
  // 未绑定线上发布的 ACTIVE 租户不参与采样，不得误计 404
  const unpublished = await createActiveShop('unpub-home-slo', '192.0.2.63')

  const fullFiles = (label: string) => ({
    'index.html': { content: `<!doctype html><html><body><h1>${label} Home</h1></body></html>`, contentType: 'text/html; charset=utf-8' },
    'contact/index.html': { content: `<!doctype html><html><body><h1>${label} Contact</h1></body></html>`, contentType: 'text/html; charset=utf-8' },
    '404.html': { content: `<!doctype html><html><body><h1>${label} 404</h1></body></html>`, contentType: 'text/html; charset=utf-8' },
  })

  await siteEngine.publishStaticRelease({
    tenantId: alpha.id,
    releaseId: 'alpha-rel-1',
    trustLevel: 'T0',
    servingState: 'NORMAL',
    files: fullFiles('Alpha v1'),
  })
  await siteEngine.publishStaticRelease({
    tenantId: beta.id,
    releaseId: 'beta-rel-1',
    trustLevel: 'T0',
    servingState: 'NORMAL',
    files: fullFiles('Beta v1'),
  })

  const scheduler = createPlatformScheduler({
    runtime,
    now,
    getKnownTenantIds: () => [alpha.id, beta.id, unpublished.id],
  })

  const recordSpy = vi.spyOn(growthOps, 'recordSyntheticProbe')
  const mailSpy = vi.spyOn(adapters.mail, 'sendMail')

  async function runProbeRound(expected: { alphaHomeStatus: number; alphaBps: number; alphaHealthy: boolean; unhealthyTenants: number }) {
    // 任意访客访问不存在路径产生 404，绝不得计入甲或乙的可用性错误率
    const visitorAlpha404 = await siteEngine.handleStorefrontRequest(
      { method: 'GET', hostname: alpha.hostname, pathname: '/random-missing-visitor-url' },
      clock,
    )
    const visitorBeta404 = await siteEngine.handleStorefrontRequest({ method: 'GET', hostname: beta.hostname, pathname: '/random-missing-visitor-url' }, clock)
    expect(visitorAlpha404.status).toBe(404)
    expect(visitorBeta404.status).toBe(404)

    // 联系页在全部四轮均保持 200 可访问
    const alphaContact = await siteEngine.handleStorefrontRequest({ method: 'GET', hostname: alpha.hostname, pathname: '/contact' }, clock)
    expect(alphaContact.status).toBe(200)

    const startIdx = recordSpy.mock.calls.length
    const outcome = await scheduler.runJob('SYNTHETIC_STOREFRONT_PROBE')
    expect(outcome.status).toBe('SUCCEEDED')
    expect(outcome.summary).toEqual({
      checkedTenants: 3,
      probedTenants: 2,
      unhealthyTenants: expected.unhealthyTenants,
    })

    // 保留原 HTTP 状态码（404 不被改写为 500）且保留独立询盘探针采样
    const roundSamples = recordSpy.mock.calls.slice(startIdx).map(([s]) => [s.tenantId, s.target, s.statusCode])
    expect(roundSamples).toEqual([
      [alpha.id, 'HOMEPAGE', expected.alphaHomeStatus],
      [alpha.id, 'INQUIRY_API', 200],
      [beta.id, 'HOMEPAGE', 200],
      [beta.id, 'INQUIRY_API', 200],
    ])

    expect(growthOps.evaluateTenantSlo(alpha.id)).toMatchObject({
      healthy: expected.alphaHealthy,
      errorRateBps: expected.alphaBps,
    })
    expect(growthOps.evaluateTenantSlo(beta.id)).toMatchObject({
      healthy: true,
      errorRateBps: 0,
    })
    expect(growthOps.evaluateTenantSlo(unpublished.id)).toEqual({
      healthy: true,
      errorRateBps: 0,
      p95LatencyMs: 0,
    })

    clock += 5 * 60_000
  }

  // 第 1 轮：甲首页 200 -> 0 bps，unhealthyTenants = 0
  await runProbeRound({ alphaHomeStatus: 200, alphaBps: 0, alphaHealthy: true, unhealthyTenants: 0 })

  // 甲切换至缺失首页的第二版（仅含联系页与 404 页）
  await siteEngine.publishStaticRelease({
    tenantId: alpha.id,
    releaseId: 'alpha-rel-2-missing-home',
    trustLevel: 'T0',
    servingState: 'NORMAL',
    files: {
      'contact/index.html': { content: '<!doctype html><html><body><h1>Alpha v2 Contact</h1></body></html>', contentType: 'text/html; charset=utf-8' },
      '404.html': { content: '<!doctype html><html><body><h1>Alpha v2 404</h1></body></html>', contentType: 'text/html; charset=utf-8' },
    },
  })

  // 第 2 轮：甲首页 404，询盘 200 -> 1/4 = 2500 bps，unhealthyTenants = 1
  await runProbeRound({ alphaHomeStatus: 404, alphaBps: 2500, alphaHealthy: false, unhealthyTenants: 1 })

  // 第 3 轮：甲首页 404，询盘 200 -> 2/6 ≈ 3333 bps，unhealthyTenants = 1
  await runProbeRound({ alphaHomeStatus: 404, alphaBps: 3333, alphaHealthy: false, unhealthyTenants: 1 })

  // 甲发布第三版恢复首页
  await siteEngine.publishStaticRelease({
    tenantId: alpha.id,
    releaseId: 'alpha-rel-3-restored',
    trustLevel: 'T0',
    servingState: 'NORMAL',
    files: fullFiles('Alpha v3'),
  })

  // 第 4 轮：甲首页 200，询盘 200 -> 2/8 = 2500 bps，乙全程 0 bps
  await runProbeRound({ alphaHomeStatus: 200, alphaBps: 2500, alphaHealthy: false, unhealthyTenants: 1 })

  expect(scheduler.listDeadLetters()).toEqual([])
  expect(mailSpy).not.toHaveBeenCalled()
  expect(outbound).not.toHaveBeenCalled()
})
