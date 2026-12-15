// I6-HOMEPAGE-404-SLO (I6-02 × C7-11):
// 已启用且正常对外服务的指定首页合成探针收到 404 时计入 SLO 可用性错误（累计 0 / 2500 / 3333 / 2500 bps），
// 保留原 404 状态码与询盘采样，紧急冻结租户、非首页目标 404、任意访客浏览与默认 100 bps 告警分级保持不变。
import { describe, expect, it } from 'vitest'
import { createGrowthOpsService } from '../src/index.ts'

describe('I6-HOMEPAGE-404-SLO 指定首页合成探针 404 计入可用性错误率', () => {
  it('首页 200→404→404→200 且询盘探针恒 200 时，甲累计错误率按轮为 0/2500/3333/2500 bps，乙始终 0 bps，默认 100 bps 阈值不变', () => {
    const service = createGrowthOpsService()

    const rounds: readonly { readonly alphaHomeStatus: number; readonly expectedAlphaBps: number; readonly expectedHealthy: boolean }[] = [
      { alphaHomeStatus: 200, expectedAlphaBps: 0, expectedHealthy: true },
      { alphaHomeStatus: 404, expectedAlphaBps: 2500, expectedHealthy: false },
      { alphaHomeStatus: 404, expectedAlphaBps: 3333, expectedHealthy: false },
      { alphaHomeStatus: 200, expectedAlphaBps: 2500, expectedHealthy: false },
    ]

    for (const round of rounds) {
      service.recordSyntheticProbe({
        tenantId: 'tenant-alpha',
        target: 'HOMEPAGE',
        statusCode: round.alphaHomeStatus,
        latencyMs: 35,
      })
      service.recordSyntheticProbe({
        tenantId: 'tenant-alpha',
        target: 'INQUIRY_API',
        statusCode: 200,
        latencyMs: 55,
      })

      service.recordSyntheticProbe({
        tenantId: 'tenant-beta',
        target: 'HOMEPAGE',
        statusCode: 200,
        latencyMs: 30,
      })
      service.recordSyntheticProbe({
        tenantId: 'tenant-beta',
        target: 'INQUIRY_API',
        statusCode: 200,
        latencyMs: 45,
      })

      expect(service.evaluateTenantSlo('tenant-alpha')).toMatchObject({
        healthy: round.expectedHealthy,
        errorRateBps: round.expectedAlphaBps,
      })
      expect(service.evaluateTenantSlo('tenant-beta')).toEqual({
        healthy: true,
        errorRateBps: 0,
        p95LatencyMs: 45,
      })
    }

    // 默认告警阈值仍为 100 bps（不改告警分级）：99 次成功 + 1 次首页 404 = 100 bps 仍 healthy，再多 1 次首页 404 (>100 bps) 为 unhealthy
    for (let i = 0; i < 99; i += 1) {
      service.recordSyntheticProbe({
        tenantId: 'tenant-threshold',
        target: 'HOMEPAGE',
        statusCode: 200,
        latencyMs: 20,
      })
    }
    service.recordSyntheticProbe({
      tenantId: 'tenant-threshold',
      target: 'HOMEPAGE',
      statusCode: 404,
      latencyMs: 20,
    })
    expect(service.evaluateTenantSlo('tenant-threshold')).toMatchObject({
      healthy: true,
      errorRateBps: 100,
    })
    service.recordSyntheticProbe({
      tenantId: 'tenant-threshold',
      target: 'HOMEPAGE',
      statusCode: 404,
      latencyMs: 20,
    })
    expect(service.evaluateTenantSlo('tenant-threshold')).toMatchObject({
      healthy: false,
      errorRateBps: 198,
    })
  })

  it('仅正常服务租户的 HOMEPAGE 404 计为失败：紧急冻结停服租户、非 HOMEPAGE 404/451 与访客浏览不误判为可用性故障', async () => {
    const service = createGrowthOpsService()

    // 紧急冻结租户处于平台强制停服状态（非应正常服务站点），其 404 或 451 不计为首页缺页故障
    await service.emergencyFreezeTenant({
      staffId: 'ops-1',
      staffRole: 'OPERATIONS',
      tenantId: 'tenant-frozen',
      reason: 'Abuse investigation',
    })
    service.recordSyntheticProbe({
      tenantId: 'tenant-frozen',
      target: 'HOMEPAGE',
      statusCode: 451,
      latencyMs: 15,
    })
    service.recordSyntheticProbe({
      tenantId: 'tenant-frozen',
      target: 'HOMEPAGE',
      statusCode: 404,
      latencyMs: 15,
    })
    expect(service.evaluateTenantSlo('tenant-frozen')).toMatchObject({
      healthy: true,
      errorRateBps: 0,
    })

    // 非首页目标的 404 与 451 维持原有判定，5xx / 408 / 0 仍计为失败
    service.recordSyntheticProbe({
      tenantId: 'tenant-non-home',
      target: 'INQUIRY_API',
      statusCode: 404,
      latencyMs: 25,
    })
    service.recordSyntheticProbe({
      tenantId: 'tenant-non-home',
      target: 'HOMEPAGE',
      statusCode: 451,
      latencyMs: 25,
    })
    expect(service.evaluateTenantSlo('tenant-non-home')).toMatchObject({
      healthy: true,
      errorRateBps: 0,
    })

    // 任意访客访问路径绝不产生 SLO 错误率样本
    service.recordStorefrontVisit({
      tenantId: 'tenant-visitor',
      pathname: '/non-existent-visitor-page',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      countryCode: 'DE',
    })
    expect(service.evaluateTenantSlo('tenant-visitor')).toEqual({
      healthy: true,
      errorRateBps: 0,
      p95LatencyMs: 0,
    })
  })
})
