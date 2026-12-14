// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableCSSFileLoading":false,"enableImageFileLoading":false,"disableJavaScriptFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

// D5-CHAT-WIDGET-LEAD-BRIDGE 独立验收测试（J2-03 TDD 先行锁定）：
// D5-02 客服浮窗明确同意留资后的同源 Worker 询盘受理与回执桥接（仅本地沙箱）：
// 1. 以同版编译产出的买家站落地页（/products/hb-150w）与 buyer-chat-widget 脚本配合本地 Worker 完成：
//    合成询价 -> 展开留资 -> 未勾选同意拦截 -> 填资料并明确勾选同意提交；
// 2. 核对买家浮窗展示的回执编号与商户收件箱唯一 AI_CHAT_HANDOFF 询盘编号严格一致，正文、联系人与落地页相符，重复点击幂等去重；
// 3. 沿用正式同域校验：跨源 Origin / Sec-Fetch-Site、跨站点重放令牌、篡改/缺失令牌或未同意请求一律拒收、零落库。

import { runInNewContext } from 'node:vm'
import type { TenantContext } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

interface DomNode {
  querySelectorAll(selector: string): ArrayLike<DomNode>
  getAttribute(name: string): string | null
  readonly textContent: string | null
  hidden: boolean
  checked: boolean
  value: string
  click(): void
  dispatchEvent(event: Event): boolean
}

declare const DOMParser: {
  new (): { parseFromString(html: string, type: 'text/html'): DomNode }
}

function only(parent: DomNode, selector: string): DomNode {
  const matches = parent.querySelectorAll(selector)
  const node = matches[0]
  if (matches.length !== 1 || !node) {
    throw new Error(`Expected exactly 1 ${selector}, got ${matches.length}`)
  }
  return node
}

const TENANT_A = 'd5020000-0000-4000-8000-000000000501'
const TENANT_B = 'd5020000-0000-4000-8000-000000000502'

function makeOwnerContext(tenantId: string): TenantContext {
  return {
    tenantId,
    userId: `owner-${tenantId.slice(-4)}`,
    membershipId: `mem-${tenantId.slice(-4)}`,
    role: 'OWNER',
    grants: [],
    trustLevel: 'T1',
    locale: 'en',
    timeZone: 'UTC',
    requestId: `req-${tenantId.slice(-4)}`,
    ip: '198.51.100.10',
    country: 'DE',
  }
}

function buildProductLandingPage(): CompileInput['site']['pages'][number] {
  return {
    id: 'd5020000-0000-4000-8000-000000000599',
    route: '/products/hb-150w',
    type: 'CUSTOM',
    document: {
      schemaVersion: 1,
      locales: {
        en: {
          root: { props: { title: 'HB-150W Industrial High Bay' } },
          content: [
            {
              type: 'Hero',
              props: {
                id: 'hero-hb-150w',
                _v: 1,
                headline: 'HB-150W Industrial High Bay',
                media: { kind: 'none' },
                align: 'start',
              },
            },
          ],
        },
        'zh-CN': {
          root: { props: { title: 'HB-150W 工矿灯' } },
          content: [
            {
              type: 'Hero',
              props: {
                id: 'hero-hb-150w-zh',
                _v: 1,
                headline: 'HB-150W 工矿灯',
                media: { kind: 'none' },
                align: 'start',
              },
            },
          ],
        },
      },
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('D5-CHAT-WIDGET-LEAD-BRIDGE 客服浮窗明确同意留资后的同源受理与回执一致', () => {
  it('同版编译浮窗与本地 Worker 完成合成询价、明确勾选提交：买家回执编号与商户收件箱唯一客服留资询盘编号、正文及落地页完全一致', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    const externalFetch = vi.fn(() => {
      throw new Error('Unexpected external network call in local sandbox test')
    })
    vi.stubGlobal('fetch', externalFetch)

    const nowMs = Date.parse('2026-12-14T11:00:00.000Z')
    const runtime = createPlatformBackendRuntime({ now: () => new Date(nowMs) })
    expect(runtime.adapters.mail.sandbox).toBe(true)
    expect(runtime.adapters.turnstile.sandbox).toBe(true)

    const hostA = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'northlight-chat-a')
    const hostB = runtime.siteEngine.allocatePlatformSubdomain(TENANT_B, 'northlight-chat-b')
    const baseUrlA = `https://${hostA}`
    const baseUrlB = `https://${hostB}`

    const renderer = createStaticSiteRenderer()
    const demo = buildDemoCompileInput()
    const landingPage = buildProductLandingPage()

    for (const [tid, baseUrl, relId] of [
      [TENANT_A, baseUrlA, 'rel-chat-a'],
      [TENANT_B, baseUrlB, 'rel-chat-b'],
    ] as const) {
      const artifact = renderer.compileStaticSiteRelease({
        ...demo,
        tenantId: tid,
        releaseId: relId,
        baseUrl,
        trustLevel: 'T1',
        today: '2026-12-14',
        enableStorefrontChat: true,
        site: {
          ...demo.site,
          pages: [...demo.site.pages, landingPage],
        },
      })
      await runtime.siteEngine.publishStaticRelease({
        tenantId: tid,
        releaseId: relId,
        trustLevel: 'T1',
        servingState: 'NORMAL',
        files: artifact.files,
      })
    }

    const worker = createStorefrontWorker({ runtime, nowMs: () => nowMs })
    const ownerA = makeOwnerContext(TENANT_A)
    const ownerB = makeOwnerContext(TENANT_B)

    // 1. 从本地 Worker 读取编译后的商品落地页 HTML 与同版浮窗哈希脚本
    const landingPath = '/products/hb-150w'
    const pageRes = await worker.fetch(new Request(`${baseUrlA}${landingPath}`))
    expect(pageRes.status).toBe(200)
    const pageHtml = await pageRes.text()
    const doc = new DOMParser().parseFromString(pageHtml, 'text/html')

    const chatScriptEl = Array.from(doc.querySelectorAll('script[src]')).find((el) => (el.getAttribute('src') ?? '').startsWith('/assets/buyer-chat-widget.'))
    const chatScriptSrc = chatScriptEl?.getAttribute('src')
    if (!chatScriptSrc) throw new Error('Compiled product landing page is missing buyer-chat-widget script')

    const scriptRes = await worker.fetch(new Request(`${baseUrlA}${chatScriptSrc}`))
    expect(scriptRes.status).toBe(200)
    const chatScriptJs = await scriptRes.text()

    const capturedApiCalls: { url: string; status: number; reqBody: Record<string, unknown>; resBody: Record<string, unknown> }[] = []

    function buildWireRequest(targetUrl: string, init?: RequestInit): Request {
      const wireHeaders = new Headers(init?.headers)
      const req = new Request(targetUrl, {
        method: init?.method ?? 'GET',
        body: init?.body,
      })
      Object.defineProperty(req, 'headers', { value: wireHeaders })
      return req
    }

    const sameOriginBrowserFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const resolvedUrl = new URL(rawUrl, baseUrlA).toString()
      const headers = new Headers(init?.headers)
      headers.set('origin', baseUrlA)
      headers.set('referer', `${baseUrlA}${landingPath}`)
      headers.set('sec-fetch-site', 'same-origin')
      headers.set('cf-connecting-ip', '198.51.100.55')
      headers.set('cf-ipcountry', 'DE')

      const reqBodyText = typeof init?.body === 'string' ? init.body : ''
      const req = buildWireRequest(resolvedUrl, {
        method: init?.method ?? 'GET',
        headers,
        body: init?.body,
      })
      const res = await worker.fetch(req)
      const clonedText = await res.clone().text()
      let resJson: Record<string, unknown> = {}
      try {
        resJson = JSON.parse(clonedText) as Record<string, unknown>
      } catch {
        resJson = {}
      }
      capturedApiCalls.push({
        url: resolvedUrl,
        status: res.status,
        reqBody: reqBodyText ? (JSON.parse(reqBodyText) as Record<string, unknown>) : {},
        resBody: resJson,
      })
      return res
    }

    const win = {
      location: { pathname: landingPath },
      fetch: sameOriginBrowserFetch,
      document: doc,
      crypto: globalThis.crypto,
    }

    runInNewContext(
      chatScriptJs,
      {
        document: doc,
        window: win,
        fetch: sameOriginBrowserFetch,
        HTMLButtonElement: { prototype: {} },
        HTMLDialogElement: { prototype: {} },
        crypto: globalThis.crypto,
      },
      { timeout: 1000 },
    )

    const root = only(doc, '[data-buyer-chat-widget]')
    const openBtn = only(doc, '[data-chat-open]')
    const chatForm = only(doc, '[data-chat-form]')
    const chatInput = only(doc, '[data-chat-input]')
    const leadSection = only(doc, '[data-chat-lead-section]')
    const leadForm = only(doc, '[data-chat-lead-form]')
    const leadStatus = only(doc, '[data-lead-status]')

    expect(leadSection.hidden).toBe(true)

    // 2. 打开浮窗并发起合成询价，触发 LEAD_CAPTURE_PROMPT 展开留资表单，此时商户收件箱仍为 0 条
    openBtn.click()
    const buyerQuestion = 'What is your FOB unit price and MOQ for 500 pcs HB-150W?'
    chatInput.value = buyerQuestion
    chatForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 20))

    expect(capturedApiCalls).toHaveLength(1)
    expect(capturedApiCalls[0]?.url).toBe(`${baseUrlA}/_api/chat`)
    expect(capturedApiCalls[0]?.status).toBe(200)
    expect(capturedApiCalls[0]?.resBody.mode).toBe('LEAD_CAPTURE_PROMPT')
    expect(leadSection.hidden).toBe(false)
    expect(runtime.crmInquiries.listMerchantInquiries(ownerA, { includeSpam: true })).toHaveLength(0)

    const nameInput = only(leadForm, '[name="buyerName"]')
    const emailInput = only(leadForm, '[name="buyerEmail"]')
    const companyInput = only(leadForm, '[name="companyName"]')
    const messageInput = only(leadForm, '[name="message"]')
    const consentInput = only(leadForm, '[name="consent"]')

    // 预填为刚才的询价语句，买家补充具体需求
    expect(messageInput.value).toBe(buyerQuestion)
    const fullLeadMessage = `${buyerQuestion} Delivery port Hamburg, ENEC required.`
    nameInput.value = 'Lukas Weber'
    emailInput.value = 'lukas.weber@weber-industrie.de'
    companyInput.value = 'Weber Industrie GmbH'
    messageInput.value = fullLeadMessage

    // 3. 未勾选明确同意时拦截提交，不向 Worker 发请求、零落库
    consentInput.checked = false
    leadForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 15))
    expect(capturedApiCalls).toHaveLength(1)
    expect(runtime.crmInquiries.listMerchantInquiries(ownerA, { includeSpam: true })).toHaveLength(0)

    // 4. 明确勾选同意后提交：Worker 正式同域校验通过并返回 201 + inquiryId
    consentInput.checked = true
    leadForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 25))

    expect(capturedApiCalls).toHaveLength(2)
    expect(capturedApiCalls[1]?.url).toBe(`${baseUrlA}/_api/inquiry`)
    expect(capturedApiCalls[1]?.status).toBe(201)
    const returnedInquiryId = String(capturedApiCalls[1]?.resBody.inquiryId ?? '')
    expect(returnedInquiryId.length).toBeGreaterThan(8)

    const leadSuccessPrefix = root.getAttribute('data-msg-lead-success') ?? ''
    expect(leadStatus.textContent).toBe(`${leadSuccessPrefix}${returnedInquiryId}`)
    expect(leadStatus.getAttribute('data-inquiry-id')).toBe(returnedInquiryId)

    // 5. 商户收件箱唯一客服留资询盘的编号、正文、联系人与落地页完全相符，且另一租户收件箱为空
    const inboxA = runtime.crmInquiries.listMerchantInquiries(ownerA, { includeSpam: true })
    expect(inboxA).toHaveLength(1)
    expect(inboxA[0]).toMatchObject({
      id: returnedInquiryId,
      tenantId: TENANT_A,
      buyerName: 'Lukas Weber',
      buyerEmail: 'lukas.weber@weber-industrie.de',
      message: fullLeadMessage,
      landingPath,
      status: 'NEW',
    })
    const auditsA = runtime.growthOps.auditLedger.queryForTenant(TENANT_A).filter((e) => e.targetType === 'inquiry' && e.action === 'inquiry.submitted')
    expect(auditsA).toMatchObject([
      {
        targetId: returnedInquiryId,
        safeMetadata: { entryKind: 'AI_CHAT_HANDOFF' },
      },
    ])
    expect(runtime.crmInquiries.listMerchantInquiries(ownerB, { includeSpam: true })).toHaveLength(0)

    // 6. 未改表单再次点击提交时按同一幂等键去重，回执编号一致且不重复建单
    leadForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 20))
    expect(capturedApiCalls).toHaveLength(3)
    expect(capturedApiCalls[2]?.status).toBe(200)
    expect(capturedApiCalls[2]?.resBody).toMatchObject({
      inquiryId: returnedInquiryId,
      deduplicated: true,
    })
    expect(runtime.crmInquiries.listMerchantInquiries(ownerA, { includeSpam: true })).toHaveLength(1)

    // 7. 正式同域与令牌绑定校验：跨源 Origin、Sec-Fetch-Site: cross-site、跨站重放令牌或伪造无令牌均 403 拒收
    const validLeadReqBody = capturedApiCalls[1]?.reqBody ?? {}

    const crossOriginRes = await worker.fetch(
      buildWireRequest(`${baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://attacker.evil.test',
          'sec-fetch-site': 'cross-site',
        },
        body: JSON.stringify({ ...validLeadReqBody, idempotencyKey: 'cross-origin-attempt' }),
      }),
    )
    expect(crossOriginRes.status).toBe(403)

    const crossTenantReplayRes = await worker.fetch(
      buildWireRequest(`${baseUrlB}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: baseUrlB,
          'sec-fetch-site': 'same-origin',
        },
        body: JSON.stringify({ ...validLeadReqBody, idempotencyKey: 'cross-tenant-replay' }),
      }),
    )
    expect(crossTenantReplayRes.status).toBe(403)
    expect(runtime.crmInquiries.listMerchantInquiries(ownerB, { includeSpam: true })).toHaveLength(0)

    const missingTokenRes = await worker.fetch(
      buildWireRequest(`${baseUrlB}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: baseUrlB,
          'sec-fetch-site': 'same-origin',
        },
        body: JSON.stringify({
          idempotencyKey: 'forged-no-token',
          entryKind: 'AI_CHAT_HANDOFF',
          buyerName: 'Forged',
          buyerEmail: 'forged@example.test',
          message: 'No handoff token',
          consent: true,
        }),
      }),
    )
    expect(missingTokenRes.status).toBe(403)
    expect(runtime.crmInquiries.listMerchantInquiries(ownerB, { includeSpam: true })).toHaveLength(0)
    expect(externalFetch).not.toHaveBeenCalled()
  })
})
