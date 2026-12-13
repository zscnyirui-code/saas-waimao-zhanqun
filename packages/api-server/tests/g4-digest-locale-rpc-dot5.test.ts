// G4-01/05. Explicit test handoff: A1 initial locale + actual weekly RPC
// + the existing preview formatter. Not a subscription, scheduler or mailer.
import { randomUUID } from 'node:crypto'
import { createMediaStudioAndOpsPanoramaSuite, type WeeklyBusinessDigest } from '@platform/growth-ops'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createSecurityAndBillingGuardSuite, type MembershipRecord } from '@platform/tenancy'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer, type SessionResolverResult } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('同一商户的中文、英文、越文周报预览逐项匹配七日后台数字，跨日剔除旧流量和询盘', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  const network = vi.fn(() => {
    throw new Error('Local previews only')
  })
  vi.stubGlobal('fetch', network)
  let instant = '2026-12-01T23:59:59.999Z'
  const now = () => new Date(instant)
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, growthOps, adapters } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const model = vi.spyOn(runtime.modelGateway, 'invoke')
  const email = 'owner@lighting.example'
  const ip = '192.0.2.92'
  const otp = await tenancy.requestLoginOtp({ email, ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: randomUUID(),
    tenantName: 'Sample Lighting',
    tenantSlug: 'sample-lighting-digest',
    idempotencyKey: 'digest-registration',
  })
  const tenantId = tenant.id
  const ownerCtx = tenancy.switchTenantContext({ userId: owner.userId, targetTenantId: tenantId, requestId: randomUUID() })
  async function join(address: string, role: 'ADMIN' | 'SALES') {
    const invite = await tenancy.inviteMember(ownerCtx, { email: address, role })
    return tenancy.acceptInvite({ inviteId: invite.id, userId: randomUUID(), email: address })
  }
  const admin = await join('admin@lighting.example', 'ADMIN')
  const sales = await join('sales@lighting.example', 'SALES')
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const sessions = new Map<string, SessionResolverResult>()
  const server = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })
  const regional = createSecurityAndBillingGuardSuite({ now })
  const formatter = createMediaStudioAndOpsPanoramaSuite({ now })

  // Same timezone, different language preferences, not a tenant-wide locale.
  function recipient(member: MembershipRecord, acceptLanguageHeader: string) {
    const { preferredLocale, timeZone } = regional.initializePreferenceFromRegionSignal({ acceptLanguageHeader, browserTimeZone: 'Asia/Kuala_Lumpur' })
    const key = randomUUID()
    sessions.set(key, { userId: member.userId, tenantId: member.tenantId, locale: preferredLocale, timeZone })
    return async (visits: number, inquiries: number, bots: number) => {
      const response = await server.handleAdminFetch(
        new Request('https://admin.example.test/api/rpc/analytics.weeklyDigest', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
          body: '{}',
        }),
      )
      expect(response.status).toBe(200)
      const { ok, data } = (await response.json()) as { ok: boolean; data: WeeklyBusinessDigest }
      expect(ok).toBe(true)
      expect(data).toMatchObject({ tenantId, totalVisits: visits, totalInquiries: inquiries, botFilteredCount: bots })
      return formatter.formatScheduledWeeklyDigestDelivery({
        tenantId: data.tenantId,
        memberEmail: member.email,
        preferredLocale,
        visits: data.totalVisits,
        inquiries: data.totalInquiries,
      })
    }
  }
  const chinese = recipient(owner, 'zh-SG,zh;q=0.9,en;q=0.8')
  const english = recipient(admin, 'en-MY,en;q=0.9')
  const vietnamese = recipient(sales, 'vi-VN,vi;q=0.9,en;q=0.7')

  async function check(visits: number, inquiries: number, bots: number) {
    // The expected counts are independent of the RPC response. Pair each count
    // with its label so that swapping them or adding bots cannot pass.
    const zh = await chinese(visits, inquiries, bots)
    expect(zh).toMatchObject({ to: email, locale: 'zh-CN', subject: `【经营周报】本周独立站访问 ${visits} 次，新增询盘 ${inquiries} 条` })
    expect(zh.bodyText).toContain(`租户 ${tenantId} 本周经营汇总：独立站累计访问 ${visits} 次，收到有效买家询盘 ${inquiries} 条。`)
    const en = await english(visits, inquiries, bots)
    expect(en).toMatchObject({
      to: 'admin@lighting.example',
      locale: 'en',
      subject: `[Weekly Business Digest] ${visits} Storefront Visits & ${inquiries} New Inquiries`,
    })
    expect(en.bodyText).toContain(`Weekly summary for ${tenantId}: Your storefront recorded ${visits} visits and ${inquiries} buyer inquiries`)
    const viMail = await vietnamese(visits, inquiries, bots)
    expect(viMail).toMatchObject({
      to: 'sales@lighting.example',
      locale: 'vi',
      subject: `[Báo cáo tuần] ${visits} lượt truy cập & ${inquiries} yêu cầu báo giá mới`,
    })
    expect(viMail.bodyText).toContain(`Tổng kết tuần cho ${tenantId}: Trang web ghi nhận ${visits} lượt truy cập và ${inquiries} yêu cầu báo giá từ người mua.`)
  }
  function record(visits: number, inquiries: number, bots: number) {
    for (let i = 0; i < visits + bots; i++) {
      const human = i < visits
      const result = growthOps.recordStorefrontVisit({ tenantId, pathname: '/lighting', userAgent: human ? 'Mozilla/5.0' : 'Googlebot/2.1' })
      expect(result.counted).toBe(human)
    }
    for (let i = 0; i < inquiries; i++) growthOps.recordAttributedInquiry({ tenantId })
  }
  record(10, 3, 2)
  instant = '2026-12-02T00:00:00.000Z'
  record(7, 2, 1)
  instant = '2026-12-07T23:59:59.999Z'
  await check(17, 5, 3)
  instant = '2026-12-08T00:00:00.000Z'
  await check(7, 2, 1)
  instant = '2026-12-09T00:00:00.000Z'
  await check(0, 0, 0)
  expect(mail).not.toHaveBeenCalled()
  expect(model).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
