// D1-01/06/12 & D2-02/07/08 (D1-FORM-QUANTITY-CONTEXT-CRM):
// 本地合成集群（Storefront Worker 普通表单与 JSON CONTACT_FORM -> 内存 CRM -> 授权商户 RPC inquiries.list）：
// 核对未选品且明填有效数量的 CONTACT_FORM 按对应提交读回数值及表单来源；同键重放不重复；
// 新键补充不串值、不追挂后选商品；未填不猜；公开回执不新增或泄露数量字段；权限不变，无外发。
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

// 私有数量取 9 位特征值：短数字会偶然出现在随机 inquiryId 里，造成假泄露。
const QTY_FIRST = 735091428
const QTY_SECOND = 614028573
const QTY_REPLAY = 982460517

/** 公开回执任何字段（含 inquiryId）都不得带出私有数量。 */
function expectNoPrivateQuantity(body: Record<string, unknown>) {
  expect(body.inquiryId).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
  for (const quantity of [QTY_FIRST, QTY_SECOND, QTY_REPLAY]) expect(JSON.stringify(body)).not.toContain(String(quantity))
}

describe('D1-FORM-QUANTITY-CONTEXT-CRM 本地 Worker 至商户 RPC inquiries.list 联系表单数量保留', () => {
  it('普通表单与 JSON CONTACT_FORM 未选品明填数量可由授权商户按提交读回，同键重放不重复，补选商品不追挂 requestedQuantity，公开回执与既有权限不变', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    const externalFetch = vi.fn((): never => {
      throw new Error('local cluster test must not make external network requests')
    })
    vi.stubGlobal('fetch', externalFetch)

    let nowMs = Date.parse('2026-12-15T08:00:00.000Z')
    const cluster = createLocalPlatformCluster({ now: () => new Date(nowMs) })
    const { tenancy, siteEngine, adapters, catalogFacts, crmInquiries } = cluster.runtime
    expect(adapters.mail.sandbox && adapters.turnstile.sandbox).toBe(true)

    const ip = '192.0.2.88'
    const otp = await tenancy.requestLoginOtp({ email: 'owner@helios-lighting.example.test', ip })
    const { owner, tenant } = await tenancy.registerWithOtp({
      ip,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: 'owner-helios',
      tenantSlug: 'helios-lighting',
      tenantName: 'Helios Lighting',
      idempotencyKey: 'reg-helios-lighting',
    })
    const tenantId = tenant.id
    const ownerCtx = tenancy.switchTenantContext({
      userId: owner.userId,
      targetTenantId: tenantId,
      requestId: 'req-d1-form-qty-setup',
    })

    const viewerEmail = 'viewer@helios-lighting.example.test'
    const viewerInvite = await tenancy.inviteMember(ownerCtx, { email: viewerEmail, role: 'VIEWER' })
    await tenancy.acceptInvite({ inviteId: viewerInvite.id, userId: 'viewer-helios', email: viewerEmail })

    const editorEmail = 'editor@helios-lighting.example.test'
    const editorInvite = await tenancy.inviteMember(ownerCtx, { email: editorEmail, role: 'EDITOR' })
    await tenancy.acceptInvite({ inviteId: editorInvite.id, userId: 'editor-helios', email: editorEmail })

    const ownerBearer = randomUUID()
    const viewerBearer = randomUUID()
    const editorBearer = randomUUID()
    cluster.registerAdminBearerToken(ownerBearer, { tenantId, userId: owner.userId, locale: 'en' })
    cluster.registerAdminBearerToken(viewerBearer, { tenantId, userId: 'viewer-helios', locale: 'en' })
    cluster.registerAdminBearerToken(editorBearer, { tenantId, userId: 'editor-helios', locale: 'en' })

    const host = siteEngine.allocatePlatformSubdomain(tenantId, tenant.slug)
    await siteEngine.publishStaticRelease({
      tenantId,
      releaseId: 'rel-form-qty-1',
      trustLevel: 'T1',
      files: { 'index.html': { content: '<!doctype html><html lang="en"><body>Helios</body></html>', contentType: 'text/html' } },
    })

    const productHighbay = catalogFacts.upsertProduct({
      tenantId,
      modelCode: 'HB-200W-PRO',
      categoryCode: 'lighting',
      variants: [],
    }).id

    const buyerAlpha = 'marco@rossi-engineering.example.test'
    const buyerMinimal = 'minimal@plain-contact.example.test'
    await adapters.mail.addSuppression(tenantId, buyerAlpha)
    await adapters.mail.addSuppression(tenantId, buyerMinimal)

    async function postMultipartForm(fields: Record<string, string>) {
      const fd = new FormData()
      for (const [k, v] of Object.entries(fields)) fd.set(k, v)
      const res = await cluster.fetch(
        new Request(`https://${host}/_api/inquiry`, {
          method: 'POST',
          headers: { 'cf-connecting-ip': '198.51.100.71', 'cf-ipcountry': 'IT' },
          body: fd,
        }),
      )
      const body = (await res.json()) as Record<string, unknown>
      // 公开回执字段集合严格保持不变，绝不返回采购数量或内部上下文
      expect(Object.keys(body).sort()).toEqual(['deduplicated', 'inquiryId', 'intentTier', 'status'])
      expectNoPrivateQuantity(body)
      expect(JSON.stringify(body)).not.toContain('formQuantityContexts')
      return {
        status: res.status,
        body: body as { inquiryId: string; deduplicated: boolean; status: string; intentTier: string },
      }
    }

    async function postJsonInquiry(payload: Record<string, unknown>) {
      const res = await cluster.fetch(
        new Request(`https://${host}/_api/inquiry`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-connecting-ip': '198.51.100.71',
            'cf-ipcountry': 'IT',
          },
          body: JSON.stringify({
            turnstileVerified: true,
            hasValidMxRecord: true,
            ...payload,
          }),
        }),
      )
      const body = (await res.json()) as Record<string, unknown>
      expect(Object.keys(body).sort()).toEqual(['deduplicated', 'inquiryId', 'intentTier', 'status'])
      expectNoPrivateQuantity(body)
      expect(JSON.stringify(body)).not.toContain('formQuantityContexts')
      return {
        status: res.status,
        body: body as { inquiryId: string; deduplicated: boolean; status: string; intentTier: string },
      }
    }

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

    // 1. 买家 Alpha 首笔通过真实 multipart 普通联系表单提交未选品 quantity
    const t1Iso = new Date(nowMs).toISOString()
    const sub1 = await postMultipartForm({
      name: 'Marco Rossi',
      email: buyerAlpha,
      message: 'Need IP65 fixtures for Milan logistics warehouse.',
      quantity: String(QTY_FIRST),
      consent: 'on',
      idempotencyKey: 'form-alpha-1',
      'cf-turnstile-response': 'test-turnstile-pass',
    })
    expect(sub1.status).toBe(201)
    expect(sub1.body.deduplicated).toBe(false)

    // 2. 买家 Minimal 通过普通联系表单默认最少收集（无 quantity，正文含年份与数字）-> 未填不猜
    nowMs += 30_000
    const subMin = await postMultipartForm({
      name: 'Lena Minimal',
      email: buyerMinimal,
      message: 'Please send your 2026 catalog for 800 luminaires.',
      consent: 'on',
      idempotencyKey: 'form-minimal-1',
      'cf-turnstile-response': 'test-turnstile-pass',
    })
    expect(subMin.status).toBe(201)

    // 3. 买家 Alpha 在短时窗口内用新键通过 JSON CONTACT_FORM 补充第二笔未选品数量 -> 合并但不串值
    nowMs += 60_000
    const t2Iso = new Date(nowMs).toISOString()
    const sub2 = await postJsonInquiry({
      entryKind: 'CONTACT_FORM',
      idempotencyKey: 'form-alpha-2',
      buyerName: 'Marco Rossi',
      buyerEmail: buyerAlpha,
      message: 'Also exterior loading bay floodlights.',
      requestedQuantity: QTY_SECOND,
    })
    expect(sub2.status).toBe(201)
    expect(sub2.body.inquiryId).toBe(sub1.body.inquiryId)

    // 4. 同键重放（篡改数量）返回 200 deduplicated 且不重复追加
    nowMs += 30_000
    const replay1 = await postMultipartForm({
      name: 'Marco Rossi',
      email: buyerAlpha,
      message: 'Need IP65 fixtures for Milan logistics warehouse.',
      quantity: String(QTY_REPLAY),
      consent: 'on',
      idempotencyKey: 'form-alpha-1',
      'cf-turnstile-response': 'test-turnstile-pass',
    })
    expect(replay1.status).toBe(200)
    expect(replay1.body).toMatchObject({ inquiryId: sub1.body.inquiryId, deduplicated: true })

    // 5. 买家 Alpha 在同会话后选具体商品（未填单品数量）-> 不将前序数量追挂至 requestedQuantity
    nowMs += 60_000
    const sub3 = await postJsonInquiry({
      entryKind: 'QUOTE_FORM',
      idempotencyKey: 'form-alpha-3',
      buyerName: 'Marco Rossi',
      buyerEmail: buyerAlpha,
      productIds: [productHighbay],
      message: 'Interested in HB-200W-PRO datasheet.',
    })
    expect(sub3.status).toBe(201)
    expect(sub3.body.inquiryId).toBe(sub1.body.inquiryId)

    // 6. 授权店主通过 inquiries.list 逐单核对
    const ownerList = await callInquiriesList(ownerBearer)
    expect(ownerList.status).toBe(200)
    expect(ownerList.json.ok).toBe(true)
    const rows = ownerList.json.data ?? []
    expect(rows).toHaveLength(2)

    const alphaRow = rows.find((r) => r.id === sub1.body.inquiryId)
    expect(alphaRow).toBeDefined()
    expect(alphaRow?.mergedSubmissionCount).toBe(3)
    expect(alphaRow?.productIds).toEqual([productHighbay])
    expect(alphaRow).not.toHaveProperty('requestedQuantity')
    expect(alphaRow?.message).toBe(
      ['Need IP65 fixtures for Milan logistics warehouse.', 'Also exterior loading bay floodlights.', 'Interested in HB-200W-PRO datasheet.'].join('\n\n---\n'),
    )
    expect(alphaRow?.formQuantityContexts).toEqual([
      { submissionOrder: 1, entryKind: 'CONTACT_FORM', quantity: QTY_FIRST, submittedAtIso: t1Iso },
      { submissionOrder: 2, entryKind: 'CONTACT_FORM', quantity: QTY_SECOND, submittedAtIso: t2Iso },
    ])

    const minRow = rows.find((r) => r.id === subMin.body.inquiryId)
    expect(minRow).toBeDefined()
    expect(minRow).not.toHaveProperty('formQuantityContexts')
    expect(minRow).not.toHaveProperty('requestedQuantity')

    // 7. VIEWER 联系方式脱敏但可读回表单数量上下文；EDITOR 维持 403
    const viewerList = await callInquiriesList(viewerBearer)
    expect(viewerList.status).toBe(200)
    const viewerAlpha = viewerList.json.data?.find((r) => r.id === sub1.body.inquiryId)
    expect(viewerAlpha?.buyerEmail).toBe('***@***.***')
    expect(viewerAlpha?.formQuantityContexts).toEqual([
      { submissionOrder: 1, entryKind: 'CONTACT_FORM', quantity: QTY_FIRST, submittedAtIso: t1Iso },
      { submissionOrder: 2, entryKind: 'CONTACT_FORM', quantity: QTY_SECOND, submittedAtIso: t2Iso },
    ])

    const editorList = await callInquiriesList(editorBearer)
    expect(editorList.status).toBe(403)
    expect(editorList.json.ok).toBe(false)

    // 8. 第二租户店主读不到本租户询盘与数量
    const otherIp = '192.0.2.89'
    const otherOtp = await tenancy.requestLoginOtp({ email: 'owner@borealis-lighting.example.test', ip: otherIp })
    const other = await tenancy.registerWithOtp({
      ip: otherIp,
      challengeId: otherOtp.challengeId,
      code: otherOtp.codeForLocalDevOnly ?? '',
      userId: 'owner-borealis',
      tenantSlug: 'borealis-lighting',
      tenantName: 'Borealis Lighting',
      idempotencyKey: 'reg-borealis-lighting',
    })
    const otherBearer = randomUUID()
    cluster.registerAdminBearerToken(otherBearer, { tenantId: other.tenant.id, userId: other.owner.userId, locale: 'en' })
    const otherList = await callInquiriesList(otherBearer)
    expect(otherList.status).toBe(200)
    expect(otherList.json.data).toEqual([])

    expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
    expect(externalFetch).not.toHaveBeenCalled()
  })
})
