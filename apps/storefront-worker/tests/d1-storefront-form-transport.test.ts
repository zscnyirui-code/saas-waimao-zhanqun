// D1-STOREFRONT-FORM-TRANSPORT：买家站普通联系/询盘表单到同源 /_api/inquiry 的安全传输格式对齐验收测试。
// 使用隔离本地环境、真实编译页面脚本执行、真实表单传输（urlencoded/multipart）与服务端 Turnstile 本地替身，
// 不访问外部网络、不发送真实邮件，也不把本地替身或内存态报为生产上线。

import { runInNewContext } from 'node:vm'
import type { TenantContext } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const TENANT_A = 'd1000000-0000-4000-8000-0000000000a1'
const TENANT_B = 'd1000000-0000-4000-8000-0000000000b2'

function ownerCtx(tenantId: string): TenantContext {
  return {
    tenantId,
    userId: `owner-${tenantId.slice(-2)}`,
    membershipId: `mem-${tenantId.slice(-2)}`,
    role: 'OWNER',
    grants: [],
    trustLevel: 'T2',
    locale: 'en',
    timeZone: 'UTC',
    requestId: `req-${tenantId.slice(-2)}`,
    ip: '198.51.100.1',
    country: 'US',
  }
}

async function setupCompiledStorefront(opts?: { readonly maxJsonBodyBytes?: number }) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const externalFetch = vi.fn(() => {
    throw new Error('Unexpected external network fetch during isolated form transport test')
  })
  vi.stubGlobal('fetch', externalFetch)

  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  expect(runtime.adapters.turnstile.sandbox).toBe(true)

  const hostA = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'form-transport-a')
  const hostB = runtime.siteEngine.allocatePlatformSubdomain(TENANT_B, 'form-transport-b')
  const baseUrlA = `https://${hostA}`
  const baseUrlB = `https://${hostB}`

  const renderer = createStaticSiteRenderer()
  const demo = buildDemoCompileInput()

  const artifactA = renderer.compileStaticSiteRelease({
    ...demo,
    tenantId: TENANT_A,
    baseUrl: baseUrlA,
    releaseId: 'rel-form-a-1',
  })
  await runtime.siteEngine.publishStaticRelease({
    tenantId: TENANT_A,
    releaseId: 'rel-form-a-1',
    trustLevel: demo.trustLevel,
    servingState: demo.servingState,
    files: artifactA.files,
  })

  const artifactB = renderer.compileStaticSiteRelease({
    ...demo,
    tenantId: TENANT_B,
    baseUrl: baseUrlB,
    releaseId: 'rel-form-b-1',
  })
  await runtime.siteEngine.publishStaticRelease({
    tenantId: TENANT_B,
    releaseId: 'rel-form-b-1',
    trustLevel: demo.trustLevel,
    servingState: demo.servingState,
    files: artifactB.files,
  })

  const worker = createStorefrontWorker({
    runtime,
    maxJsonBodyBytes: opts?.maxJsonBodyBytes,
  })

  return {
    runtime,
    worker,
    hostA,
    hostB,
    baseUrlA,
    baseUrlB,
    ownerA: ownerCtx(TENANT_A),
    ownerB: ownerCtx(TENANT_B),
    externalFetch,
  }
}

function assertZeroWrites(runtime: ReturnType<typeof createPlatformBackendRuntime>, tenantId: string, owner: TenantContext) {
  expect(runtime.crmInquiries.listMerchantInquiries(owner, { includeSpam: true })).toHaveLength(0)
  expect(runtime.crmInquiries.listContacts(tenantId)).toHaveLength(0)
  const inquiryAudits = runtime.growthOps.auditLedger.queryForTenant(tenantId).filter((e) => e.targetType === 'inquiry')
  expect(inquiryAudits).toHaveLength(0)
}

function extractFormAttrs(html: string): { action: string; successMessage: string } {
  const match = html.match(/<form\b([^>]*data-inquiry-form="true"[^>]*)>/)
  if (!match) {
    throw new Error('Compiled page did not contain a form[data-inquiry-form="true"]')
  }
  const attrs = match[1] ?? ''
  const action = /\baction="([^"]+)"/.exec(attrs)?.[1] ?? '/_api/inquiry'
  const successMessage = /\bdata-success-message="([^"]+)"/.exec(attrs)?.[1] ?? 'Submitted'
  return { action, successMessage }
}

function extractSiteScriptSrc(html: string): string {
  const match = html.match(/<script\b[^>]*\ssrc="(\/assets\/site\.[0-9a-f]+\.js)"[^>]*>/)
  if (!match?.[1]) {
    throw new Error('Compiled page did not reference /assets/site.<hash>.js')
  }
  return match[1]
}

async function runCompiledFormSubmit(params: {
  readonly worker: ReturnType<typeof createStorefrontWorker>
  readonly baseUrl: string
  readonly pagePath?: string
  readonly pageSearch?: string
  readonly fields: readonly (readonly [string, string])[]
  readonly headers?: Readonly<Record<string, string>>
}) {
  const pagePath = params.pagePath ?? '/'
  const pageRes = await params.worker.fetch(new Request(`${params.baseUrl}${pagePath}`))
  expect(pageRes.status).toBe(200)
  const html = await pageRes.text()
  const { action, successMessage } = extractFormAttrs(html)
  const scriptSrc = extractSiteScriptSrc(html)

  const scriptRes = await params.worker.fetch(new Request(`${params.baseUrl}${scriptSrc}`))
  expect(scriptRes.status).toBe(200)
  const scriptJs = await scriptRes.text()

  const listeners = new Map<string, ((ev: { preventDefault: () => void }) => void)[]>()
  const statusEl = { textContent: '' }
  const submitBtn = { disabled: false }

  const formStub = {
    getAttribute(name: string) {
      if (name === 'action') return action
      if (name === 'data-success-message') return successMessage
      return null
    },
    querySelector(sel: string) {
      if (sel === '.form-status') return statusEl
      if (sel.includes('submit')) return submitBtn
      return null
    },
    reportValidity: () => true,
    addEventListener(type: string, fn: (ev: { preventDefault: () => void }) => void) {
      const list = listeners.get(type) ?? []
      list.push(fn)
      listeners.set(type, list)
    },
    __entries: params.fields,
  }

  class StubFormData {
    private readonly entriesList: readonly (readonly [string, string])[]
    constructor(form: typeof formStub) {
      this.entriesList = [...form.__entries]
    }
    forEach(cb: (value: string, key: string) => void) {
      for (const [k, v] of this.entriesList) {
        cb(v, k)
      }
    }
    entries() {
      return this.entriesList[Symbol.iterator]()
    }
  }

  const capturedRequests: { url: string; contentType: string | null; body: string }[] = []
  const fetchState: { lastPromise: Promise<Response> | null } = { lastPromise: null }

  const wiredFetch = (input: string, init?: RequestInit) => {
    const targetUrl = new URL(input, params.baseUrl).toString()
    const mergedHeaders = new Headers(init?.headers)
    if (params.headers) {
      for (const [k, v] of Object.entries(params.headers)) {
        if (!mergedHeaders.has(k)) mergedHeaders.set(k, v)
      }
    }
    const rawBody = typeof init?.body === 'string' ? init.body : ''
    capturedRequests.push({
      url: targetUrl,
      contentType: mergedHeaders.get('content-type'),
      body: rawBody,
    })
    const req = new Request(targetUrl, {
      method: init?.method ?? 'POST',
      headers: mergedHeaders,
      body: init?.body,
    })
    fetchState.lastPromise = params.worker.fetch(req)
    return fetchState.lastPromise
  }

  const documentStub = {
    readyState: 'complete',
    querySelector: () => null,
    querySelectorAll: (sel: string) => (sel === 'form[data-inquiry-form]' ? [formStub] : []),
    createElement: () => ({ src: '', defer: false }),
    head: { appendChild: () => {} },
    body: { appendChild: () => {} },
  }

  const windowStub = {
    addEventListener: () => {},
    matchMedia: () => ({ matches: true }),
    location: {
      pathname: pagePath,
      search: params.pageSearch ?? '',
    },
    fetch: wiredFetch,
    document: documentStub,
    FormData: StubFormData,
    URLSearchParams,
    crypto: globalThis.crypto,
  }

  runInNewContext(scriptJs, { ...windowStub, window: windowStub }, { timeout: 1000 })

  const submitHandlers = listeners.get('submit') ?? []
  expect(submitHandlers.length).toBeGreaterThan(0)

  let prevented = false
  for (const handler of submitHandlers) {
    handler({
      preventDefault() {
        prevented = true
      },
    })
  }
  expect(prevented).toBe(true)

  const response: Response | null = fetchState.lastPromise ? await fetchState.lastPromise : null
  // 等待脚本内 .then/.finally 微任务刷新 .form-status 与按钮状态
  await new Promise((resolve) => setTimeout(resolve, 10))

  return {
    response,
    statusText: statusEl.textContent,
    submitDisabledAfter: submitBtn.disabled,
    successMessage,
    capturedRequests,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('D1-STOREFRONT-FORM-TRANSPORT 买家站普通联系/询盘表单传输格式对齐', () => {
  it('真实编译页面提交表单：以真实表单传输提交到 /_api/inquiry，经服务端 Turnstile 验证后成功受理并映射字段', async () => {
    const env = await setupCompiledStorefront()
    const verifySpy = vi.spyOn(env.runtime.adapters.turnstile, 'verifyToken')
    const submitSpy = vi.spyOn(env.runtime.crmInquiries, 'submitInquiry')

    const result = await runCompiledFormSubmit({
      worker: env.worker,
      baseUrl: env.baseUrlA,
      pagePath: '/',
      pageSearch: '?utm_source=trade-show',
      headers: {
        'cf-connecting-ip': '198.51.100.41',
        'cf-ipcountry': 'DE',
      },
      fields: [
        ['name', 'Elena Vance'],
        ['email', 'elena@vance-industrial.de'],
        ['company', 'Vance Industrial GmbH'],
        ['phone', '+49-30-5550199'],
        ['country', 'Germany'],
        ['message', 'Please quote 200 units of 150W LED highbay fixtures, FOB Ningbo.'],
        ['consent', 'on'],
        ['cf-turnstile-response', 'test-turnstile-pass'],
      ],
    })

    expect(result.capturedRequests).toHaveLength(1)
    expect(result.capturedRequests[0]?.url).toBe(`${env.baseUrlA}/_api/inquiry`)
    expect(result.capturedRequests[0]?.contentType).toMatch(/application\/x-www-form-urlencoded|multipart\/form-data/i)
    expect(result.capturedRequests[0]?.contentType).not.toMatch(/application\/json/i)

    expect(verifySpy).toHaveBeenCalledTimes(1)
    expect(verifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_A,
        token: 'test-turnstile-pass',
      }),
    )
    expect(submitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_A,
        entryKind: 'CONTACT_FORM',
        buyerName: 'Elena Vance',
        buyerEmail: 'elena@vance-industrial.de',
        buyerPhone: '+49-30-5550199',
        companyName: 'Vance Industrial GmbH',
        utmSource: 'trade-show',
        landingPath: '/',
        turnstileVerified: true,
      }),
    )

    expect(result.response?.status).toBe(201)
    expect(result.response?.headers.get('set-cookie')).toBeNull()
    expect(result.statusText).toBe(result.successMessage)
    expect(result.submitDisabledAfter).toBe(false)

    const inbox = env.runtime.crmInquiries.listMerchantInquiries(env.ownerA)
    expect(inbox).toHaveLength(1)
    expect(inbox[0]).toMatchObject({
      tenantId: TENANT_A,
      buyerName: 'Elena Vance',
      buyerEmail: 'elena@vance-industrial.de',
      buyerPhone: '+49-30-5550199',
      buyerCountry: 'DE',
      status: 'NEW',
      intentReasons: expect.arrayContaining(['company_name_provided']),
    })
    expect(JSON.stringify(inbox)).not.toContain('198.51.100.41')
    expect(env.runtime.crmInquiries.listContacts(TENANT_A)).toHaveLength(1)
    expect(env.externalFetch).not.toHaveBeenCalled()
  })

  it('multipart/form-data 表单传输同样支持显式字段映射与可选项（phone、company、subject、quantity）', async () => {
    const env = await setupCompiledStorefront()
    const submitSpy = vi.spyOn(env.runtime.crmInquiries, 'submitInquiry')
    const fd = new FormData()
    fd.append('name', 'Marco Rossi')
    fd.append('email', 'marco@rossi-lighting.it')
    fd.append('phone', '+39-02-5550100')
    fd.append('company', 'Rossi Lighting Srl')
    fd.append('subject', 'Warehouse retrofit RFQ')
    fd.append('quantity', '350')
    fd.append('message', 'Need IES files and lead time for IP65 fixtures.')
    fd.append('consent', 'on')
    fd.append('idempotencyKey', 'multipart-idem-001')
    fd.append('cf-turnstile-response', 'test-turnstile-pass')

    const res = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'cf-connecting-ip': '198.51.100.42',
          'cf-ipcountry': 'IT',
        },
        body: fd,
      }),
    )

    expect(res.status).toBe(201)
    expect(submitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_A,
        entryKind: 'CONTACT_FORM',
        buyerName: 'Marco Rossi',
        buyerEmail: 'marco@rossi-lighting.it',
        buyerPhone: '+39-02-5550100',
        companyName: 'Rossi Lighting Srl',
        requestedQuantity: 350,
        turnstileVerified: true,
      }),
    )
    const inbox = env.runtime.crmInquiries.listMerchantInquiries(env.ownerA)
    expect(inbox).toHaveLength(1)
    expect(inbox[0]).toMatchObject({
      buyerName: 'Marco Rossi',
      buyerEmail: 'marco@rossi-lighting.it',
      buyerPhone: '+39-02-5550100',
      status: 'NEW',
      intentReasons: expect.arrayContaining(['company_name_provided', 'specific_quantity']),
    })
    expect(inbox[0]?.message).toContain('Warehouse retrofit RFQ')
    expect(inbox[0]?.message).toContain('Need IES files and lead time for IP65 fixtures.')
  })

  it('同意不可推断：缺少 consent 或 consent 为 false/off/0/空时一律拒收、零写入', async () => {
    const env = await setupCompiledStorefront()
    const invalidConsents: (string | undefined)[] = [undefined, '', 'false', 'off', '0', 'no']

    for (const badConsent of invalidConsents) {
      const params = new URLSearchParams()
      params.append('name', 'No Consent Buyer')
      params.append('email', 'buyer@noconsent.example')
      params.append('message', 'Please send your catalog.')
      if (badConsent !== undefined) {
        params.append('consent', badConsent)
      }
      params.append('cf-turnstile-response', 'test-turnstile-pass')

      const res = await env.worker.fetch(
        new Request(`${env.baseUrlA}/_api/inquiry`, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'cf-connecting-ip': '198.51.100.43',
          },
          body: params.toString(),
        }),
      )

      expect([400, 422], `consent=${String(badConsent)}`).toContain(res.status)
    }

    assertZeroWrites(env.runtime, TENANT_A, env.ownerA)
  })

  it('验证只信服务端结果：缺令牌、失败令牌、客户端伪造 turnstileVerified=true 或验证服务不可用时均拒收、零写入', async () => {
    const env = await setupCompiledStorefront()

    // 1. 缺令牌但客户端声称 turnstileVerified=true
    const spoofed = new URLSearchParams({
      name: 'Spoof Bot',
      email: 'bot@spoof.example',
      message: 'Attempting to bypass server verification.',
      consent: 'on',
      turnstileVerified: 'true',
    })
    const spoofRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: spoofed.toString(),
      }),
    )
    expect(spoofRes.status).toBe(403)

    // 2. 服务端返回 verified: false
    const badToken = new URLSearchParams({
      name: 'Bot Fail',
      email: 'bot@fail.example',
      message: 'Failed token submission.',
      consent: 'on',
      turnstileVerified: 'true',
      'cf-turnstile-response': 'fail-bot-token',
    })
    const failRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: badToken.toString(),
      }),
    )
    expect(failRes.status).toBe(403)

    // 3. 验证接口抛错（验证不可用）时保持拒绝
    vi.spyOn(env.runtime.adapters.turnstile, 'verifyToken').mockRejectedValueOnce(new Error('verifier unavailable'))
    const unavailableBody = new URLSearchParams({
      name: 'Valid Looking Buyer',
      email: 'buyer@outage.example',
      message: 'Need a quote while verifier is down.',
      consent: 'on',
      'cf-turnstile-response': 'test-turnstile-pass',
    })
    const unavailableRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: unavailableBody.toString(),
      }),
    )
    expect([403, 503]).toContain(unavailableRes.status)

    assertZeroWrites(env.runtime, TENANT_A, env.ownerA)
  })

  it('重复字段、超限载荷、附件上传与未知格式一律不受理、零写入', async () => {
    const env = await setupCompiledStorefront({ maxJsonBodyBytes: 1024 })

    // 1. urlencoded 重复字段
    const dupUrlencoded = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'name=Alice&email=a@corp.example&email=b@corp.example&message=Hello&consent=on&cf-turnstile-response=test-turnstile-pass',
      }),
    )
    expect(dupUrlencoded.status).toBe(400)

    // 2. multipart 重复字段
    const dupMultipartFd = new FormData()
    dupMultipartFd.append('name', 'Alice')
    dupMultipartFd.append('name', 'Bob')
    dupMultipartFd.append('email', 'a@corp.example')
    dupMultipartFd.append('message', 'Hello')
    dupMultipartFd.append('consent', 'on')
    dupMultipartFd.append('cf-turnstile-response', 'test-turnstile-pass')
    const dupMultipart = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        body: dupMultipartFd,
      }),
    )
    expect(dupMultipart.status).toBe(400)

    // 3. 超限载荷
    const oversized = new URLSearchParams({
      name: 'Large Buyer',
      email: 'large@corp.example',
      message: 'x'.repeat(2048),
      consent: 'on',
      'cf-turnstile-response': 'test-turnstile-pass',
    })
    const oversizedRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: oversized.toString(),
      }),
    )
    expect(oversizedRes.status).toBe(413)

    // 4. 未知 Content-Type
    for (const ct of ['text/plain', 'application/xml', 'application/octet-stream']) {
      const unknownRes = await env.worker.fetch(
        new Request(`${env.baseUrlA}/_api/inquiry`, {
          method: 'POST',
          headers: { 'content-type': ct },
          body: 'name=Alice&email=a@corp.example&message=Hello&consent=on',
        }),
      )
      expect([400, 415], `content-type=${ct}`).toContain(unknownRes.status)
    }

    // 5. 普通联系表单不受理非空文件附件
    const fileFd = new FormData()
    fileFd.append('name', 'File Buyer')
    fileFd.append('email', 'file@corp.example')
    fileFd.append('message', 'See attached drawing')
    fileFd.append('consent', 'on')
    fileFd.append('cf-turnstile-response', 'test-turnstile-pass')
    fileFd.append('attachment', new Blob(['pdf-bytes'], { type: 'application/pdf' }), 'spec.pdf')
    const fileRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        body: fileFd,
      }),
    )
    expect(fileRes.status).toBe(400)

    assertZeroWrites(env.runtime, TENANT_A, env.ownerA)
  })

  it('租户来自 Host 映射（伪造 tenantId 不跨租户）、保留幂等去重、蜜罐与限流反滥用规则', async () => {
    const env = await setupCompiledStorefront()

    // 1. 伪造 tenantId 指向 TENANT_B，发送到 hostA，绝不写入 TENANT_B
    const makeFormReq = (key: string, extra?: Record<string, string>, ip = '198.51.100.77') => {
      const params = new URLSearchParams({
        tenantId: TENANT_B,
        idempotencyKey: key,
        name: 'Sven Lindqvist',
        email: 'sven@nordic-lights.se',
        message: 'Requesting FOB pricing for 100 units.',
        consent: 'on',
        'cf-turnstile-response': 'test-turnstile-pass',
        ...extra,
      })
      return new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'cf-connecting-ip': ip,
          'cf-ipcountry': 'SE',
        },
        body: params.toString(),
      })
    }

    const first = await env.worker.fetch(makeFormReq('idem-form-1'))
    expect(first.status).toBe(201)
    const firstJson = (await first.json()) as { inquiryId: string; deduplicated: boolean }
    expect(firstJson.deduplicated).toBe(false)
    assertZeroWrites(env.runtime, TENANT_B, env.ownerB)
    expect(env.runtime.crmInquiries.listMerchantInquiries(env.ownerA)).toHaveLength(1)

    // 2. 相同 idempotencyKey 重放去重
    const replay = await env.worker.fetch(makeFormReq('idem-form-1'))
    expect(replay.status).toBe(200)
    const replayJson = (await replay.json()) as { inquiryId: string; deduplicated: boolean }
    expect(replayJson.deduplicated).toBe(true)
    expect(replayJson.inquiryId).toBe(firstJson.inquiryId)
    expect(env.runtime.crmInquiries.listMerchantInquiries(env.ownerA)).toHaveLength(1)

    // 3. 蜜罐字段触发反垃圾隔离
    const hpRes = await env.worker.fetch(makeFormReq('idem-form-hp', { email: 'hp@bot-corp.se', honeypot: 'https://spam-link.example' }, '198.51.100.78'))
    expect(hpRes.status).toBe(201)
    const hpJson = (await hpRes.json()) as { status: string }
    expect(hpJson.status).toBe('SPAM')

    // 4. 同 IP 高频提交触发限流隔离（第 6 次起超过 5 次窗口上限）
    const rateIp = '198.51.100.99'
    let lastStatus = ''
    for (let i = 1; i <= 6; i++) {
      const r = await env.worker.fetch(
        makeFormReq(`idem-rate-${i}`, { email: `buyer${i}@rate-corp.se`, message: `Batch inquiry number ${i} for fixtures.` }, rateIp),
      )
      expect(r.status).toBe(201)
      lastStatus = ((await r.json()) as { status: string }).status
    }
    expect(lastStatus).toBe('SPAM')
  })

  it('保持既有 JSON 接口契约兼容（application/json 仍按原规则校验）', async () => {
    const env = await setupCompiledStorefront()

    const okRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '198.51.100.88',
          'cf-ipcountry': 'NL',
        },
        body: JSON.stringify({
          idempotencyKey: 'json-compat-1',
          entryKind: 'CONTACT_FORM',
          buyerName: 'Pieter Bakker',
          buyerEmail: 'pieter@bakker-trade.nl',
          message: 'Compatibility check for JSON inquiry contract.',
          turnstileVerified: true,
        }),
      }),
    )
    expect(okRes.status).toBe(201)

    const rejectRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 'json-compat-2',
          entryKind: 'CONTACT_FORM',
          buyerName: 'Bot',
          buyerEmail: 'bot@bakker-trade.nl',
          message: 'Should be rejected.',
          turnstileVerified: false,
        }),
      }),
    )
    expect(rejectRes.status).toBe(403)
    expect(env.runtime.crmInquiries.listMerchantInquiries(env.ownerA)).toHaveLength(1)
  })
})
