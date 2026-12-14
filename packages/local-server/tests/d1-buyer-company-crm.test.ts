// D1-01/06/09/12 & D2-02/08 (D1-BUYER-COMPANY-CRM):
// 本地 JSON 联系表单经 CRM 到授权店主 inquiries.list：同域不同邮箱分别填两家公司，按询盘编号保留原名；
// 未填不推断；域名与意向评分彼此独立；同键重试编号、原值和时间不变；沿用现有资料权限（VIEWER 脱敏、EDITOR 拒绝）；
// 公开回执不得返回公司名。
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('D1-BUYER-COMPANY-CRM 买家明填公司名保留至商户 inquiries.list', () => {
  it('同域不同邮箱分别填两家公司与未填对照按编号保留原名，逆序重试保持不变，公开回执不泄露公司名且 VIEWER/EDITOR 沿用既有资料权限', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    const externalFetch = vi.fn((): never => {
      throw new Error('local cluster test must not make external network requests')
    })
    vi.stubGlobal('fetch', externalFetch)

    let nowMs = Date.parse('2026-12-14T08:00:00.000Z')
    const cluster = createLocalPlatformCluster({ now: () => new Date(nowMs) })
    const { tenancy, siteEngine, adapters, crmInquiries } = cluster.runtime
    expect(adapters.mail.sandbox).toBe(true)

    const ip = '192.0.2.81'
    const otp = await tenancy.requestLoginOtp({ email: 'owner@lumina-factory.example.test', ip })
    const { owner, tenant } = await tenancy.registerWithOtp({
      ip,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: 'owner-lumina',
      tenantSlug: 'lumina-factory',
      tenantName: 'Lumina Factory',
      idempotencyKey: 'reg-lumina-factory',
    })
    const tenantId = tenant.id
    const ownerCtx = tenancy.switchTenantContext({
      userId: owner.userId,
      targetTenantId: tenantId,
      requestId: 'req-d1-company-setup',
    })

    // 邀请 VIEWER 与 EDITOR 成员用于校验既有资料权限
    const viewerEmail = 'viewer@lumina-factory.example.test'
    const viewerInvite = await tenancy.inviteMember(ownerCtx, { email: viewerEmail, role: 'VIEWER' })
    await tenancy.acceptInvite({ inviteId: viewerInvite.id, userId: 'viewer-lumina', email: viewerEmail })
    const editorEmail = 'editor@lumina-factory.example.test'
    const editorInvite = await tenancy.inviteMember(ownerCtx, { email: editorEmail, role: 'EDITOR' })
    await tenancy.acceptInvite({ inviteId: editorInvite.id, userId: 'editor-lumina', email: editorEmail })

    const ownerBearer = randomUUID()
    const viewerBearer = randomUUID()
    const editorBearer = randomUUID()
    cluster.registerAdminBearerToken(ownerBearer, { tenantId, userId: owner.userId, locale: 'en' })
    cluster.registerAdminBearerToken(viewerBearer, { tenantId, userId: 'viewer-lumina', locale: 'en' })
    cluster.registerAdminBearerToken(editorBearer, { tenantId, userId: 'editor-lumina', locale: 'en' })

    const host = siteEngine.allocatePlatformSubdomain(tenantId, tenant.slug)
    await siteEngine.publishStaticRelease({
      tenantId,
      releaseId: 'rel-company-crm-1',
      trustLevel: 'T1',
      files: { 'index.html': { content: '<!doctype html><html lang="en"><body>Lumina</body></html>', contentType: 'text/html' } },
    })

    const sharedDomain = 'shared-holding.example.test'
    const buyers = {
      alpha: {
        idempotencyKey: 'contact-alpha-1',
        buyerName: 'Alice Weber',
        buyerEmail: `alice@${sharedDomain}`,
        companyName: 'Nordlicht Architectural GmbH',
        message: 'Need lighting layout support for Hamburg terminal.',
        createdAtExpected: '2026-12-14T08:01:00.000Z',
      },
      beta: {
        idempotencyKey: 'contact-beta-1',
        buyerName: 'Bob Fischer',
        buyerEmail: `bob@${sharedDomain}`,
        companyName: 'Suedstern Logistics & Trade KG',
        message: 'Need warehouse highbay quotation for Munich depot.',
        createdAtExpected: '2026-12-14T08:02:00.000Z',
      },
      unfilled: {
        idempotencyKey: 'contact-unfilled-1',
        buyerName: 'Carol Meyer',
        buyerEmail: `carol@${sharedDomain}`,
        companyName: undefined,
        message: 'Writing from Shared Holding Group office about catalog PDF.',
        createdAtExpected: '2026-12-14T08:03:00.000Z',
      },
      publicMail: {
        idempotencyKey: 'contact-public-1',
        buyerName: 'Dana Ross',
        buyerEmail: 'dana.ross@gmail.com',
        companyName: 'Dana Independent Studio LLC',
        message: 'Interested in custom pendant samples.',
        createdAtExpected: '2026-12-14T08:04:00.000Z',
      },
    } as const

    for (const b of Object.values(buyers)) {
      await adapters.mail.addSuppression(tenantId, b.buyerEmail)
    }

    async function postContactInquiry(payload: {
      readonly idempotencyKey: string
      readonly buyerName: string
      readonly buyerEmail: string
      readonly companyName?: string
      readonly message: string
    }) {
      const res = await cluster.fetch(
        new Request(`https://${host}/_api/inquiry`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-connecting-ip': '198.51.100.62',
            'cf-ipcountry': 'DE',
          },
          body: JSON.stringify({
            entryKind: 'CONTACT_FORM',
            idempotencyKey: payload.idempotencyKey,
            buyerName: payload.buyerName,
            buyerEmail: payload.buyerEmail,
            ...(payload.companyName !== undefined ? { companyName: payload.companyName } : {}),
            message: payload.message,
            turnstileVerified: true,
            hasValidMxRecord: true,
          }),
        }),
      )
      const body = (await res.json()) as Record<string, unknown>
      // 公开回执绝不返回公司名或相关字段
      expect(Object.keys(body).sort()).toEqual(['deduplicated', 'inquiryId', 'intentTier', 'status'])
      expect(JSON.stringify(body)).not.toContain('Nordlicht')
      expect(JSON.stringify(body)).not.toContain('Suedstern')
      expect(JSON.stringify(body)).not.toContain('Dana Independent')
      return { status: res.status, body: body as { inquiryId: string; deduplicated: boolean; status: string; intentTier: string } }
    }

    nowMs = Date.parse(buyers.alpha.createdAtExpected)
    const firstAlpha = await postContactInquiry(buyers.alpha)
    expect(firstAlpha.status).toBe(201)
    expect(firstAlpha.body.deduplicated).toBe(false)

    nowMs = Date.parse(buyers.beta.createdAtExpected)
    const firstBeta = await postContactInquiry(buyers.beta)
    expect(firstBeta.status).toBe(201)
    expect(firstBeta.body.deduplicated).toBe(false)

    nowMs = Date.parse(buyers.unfilled.createdAtExpected)
    const firstUnfilled = await postContactInquiry(buyers.unfilled)
    expect(firstUnfilled.status).toBe(201)
    expect(firstUnfilled.body.deduplicated).toBe(false)

    nowMs = Date.parse(buyers.publicMail.createdAtExpected)
    const firstPublic = await postContactInquiry(buyers.publicMail)
    expect(firstPublic.status).toBe(201)
    expect(firstPublic.body.deduplicated).toBe(false)

    const ids = [firstAlpha.body.inquiryId, firstBeta.body.inquiryId, firstUnfilled.body.inquiryId, firstPublic.body.inquiryId]
    expect(new Set(ids).size).toBe(4)

    async function callInquiriesList(token: string) {
      const res = await cluster.fetch(
        new Request('https://admin.platform.local/api/rpc/inquiries.list', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: '{}',
        }),
      )
      const json = (await res.json()) as {
        ok: boolean
        data?: ReturnType<typeof crmInquiries.listMerchantInquiries>
        error?: { code: string }
      }
      return { status: res.status, json }
    }

    async function assertOwnerInboxUnchanged() {
      const { status, json } = await callInquiriesList(ownerBearer)
      expect(status).toBe(200)
      expect(json.ok).toBe(true)
      const rows = json.data ?? []
      expect(rows).toHaveLength(4)

      const rowAlpha = rows.find((r) => r.id === firstAlpha.body.inquiryId)
      const rowBeta = rows.find((r) => r.id === firstBeta.body.inquiryId)
      const rowUnfilled = rows.find((r) => r.id === firstUnfilled.body.inquiryId)
      const rowPublic = rows.find((r) => r.id === firstPublic.body.inquiryId)

      expect(rowAlpha).toMatchObject({
        id: firstAlpha.body.inquiryId,
        buyerEmail: buyers.alpha.buyerEmail,
        companyName: 'Nordlicht Architectural GmbH',
        inferredCompanyDomain: sharedDomain,
        createdAtIso: buyers.alpha.createdAtExpected,
        message: buyers.alpha.message,
      })
      expect(rowAlpha?.intentReasons).toEqual(expect.arrayContaining(['corporate_email_domain', 'company_name_provided']))

      expect(rowBeta).toMatchObject({
        id: firstBeta.body.inquiryId,
        buyerEmail: buyers.beta.buyerEmail,
        companyName: 'Suedstern Logistics & Trade KG',
        inferredCompanyDomain: sharedDomain,
        createdAtIso: buyers.beta.createdAtExpected,
        message: buyers.beta.message,
      })
      expect(rowBeta?.intentReasons).toEqual(expect.arrayContaining(['corporate_email_domain', 'company_name_provided']))

      // 未填公司名：绝不从同域邮箱或正文中推断公司名；域名与意向标记独立
      expect(rowUnfilled).toMatchObject({
        id: firstUnfilled.body.inquiryId,
        buyerEmail: buyers.unfilled.buyerEmail,
        inferredCompanyDomain: sharedDomain,
        createdAtIso: buyers.unfilled.createdAtExpected,
        message: buyers.unfilled.message,
      })
      expect(rowUnfilled).not.toHaveProperty('companyName')
      expect(rowUnfilled?.intentReasons).toContain('corporate_email_domain')
      expect(rowUnfilled?.intentReasons).not.toContain('company_name_provided')

      // 公共邮箱显式填公司名：保留公司名与意向标记，但不推导企业域名
      expect(rowPublic).toMatchObject({
        id: firstPublic.body.inquiryId,
        buyerEmail: buyers.publicMail.buyerEmail,
        companyName: 'Dana Independent Studio LLC',
        inferredCompanyDomain: null,
        createdAtIso: buyers.publicMail.createdAtExpected,
      })
      expect(rowPublic?.intentReasons).toContain('company_name_provided')
      expect(rowPublic?.intentReasons).not.toContain('corporate_email_domain')
    }

    await assertOwnerInboxUnchanged()

    // 逆序同键重试（时间推进且篡改 companyName）：返回 200 deduplicated，编号、原公司名与时间完全不变
    nowMs = Date.parse('2026-12-14T08:15:00.000Z')
    const replayPublic = await postContactInquiry({ ...buyers.publicMail, companyName: 'Tampered Retry Co' })
    const replayUnfilled = await postContactInquiry({ ...buyers.unfilled, companyName: 'Injected On Retry Co' })
    const replayBeta = await postContactInquiry({ ...buyers.beta, companyName: 'Overwritten Beta Co' })
    const replayAlpha = await postContactInquiry({ ...buyers.alpha, companyName: undefined })

    for (const [replay, origId] of [
      [replayPublic, firstPublic.body.inquiryId],
      [replayUnfilled, firstUnfilled.body.inquiryId],
      [replayBeta, firstBeta.body.inquiryId],
      [replayAlpha, firstAlpha.body.inquiryId],
    ] as const) {
      expect(replay.status).toBe(200)
      expect(replay.body).toMatchObject({ inquiryId: origId, deduplicated: true })
    }

    await assertOwnerInboxUnchanged()

    // 沿用既有资料权限：VIEWER 脱敏隐藏联系方式与公司标识，EDITOR 禁止访问 inquiries.list
    const viewerRes = await callInquiriesList(viewerBearer)
    expect(viewerRes.status).toBe(200)
    expect(viewerRes.json.data).toHaveLength(4)
    for (const row of viewerRes.json.data ?? []) {
      expect(row.buyerEmail).toBe('***@***.***')
      expect(row.inferredCompanyDomain).toBeNull()
      expect(row).not.toHaveProperty('companyName')
    }

    const editorRes = await callInquiriesList(editorBearer)
    expect(editorRes.status).toBe(403)
    expect(editorRes.json.ok).toBe(false)

    expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
    expect(externalFetch).not.toHaveBeenCalled()
  })
})
