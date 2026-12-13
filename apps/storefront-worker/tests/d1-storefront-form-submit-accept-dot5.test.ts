// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
// D1-01/04: exercise only the transport up to the verification boundary. No provider, positive proof or SQL persistence.
import { runInNewContext } from 'node:vm'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

// Keep the Worker's Node fetch types intact: only this test gets a DOM from Vitest.
interface FixtureForm extends EventTarget {
  checkValidity(): boolean
  querySelector(selector: string): { value: string; checked: boolean } | null
}
declare class DOMParser {
  parseFromString(
    html: string,
    type: 'text/html',
  ): {
    querySelector<T = { getAttribute(name: string): string | null }>(selector: string): T | null
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const buyer = { buyerName: 'Sample Buyer', buyerEmail: 'buyer@example.test', message: 'Please quote 20 sample lamps.' }

async function fixture() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('No external transport in this fixture')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const ip = '203.0.113.10'
  const userId = 'd1-form-owner'
  const otp = await runtime.tenancy.requestLoginOtp({ email: 'owner@example.test', ip })
  const { tenant } = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId,
    ip,
    tenantName: 'Sample Lamps',
    tenantSlug: 'sample-lamps',
    idempotencyKey: 'register-sample-lamps',
  })
  const tenantId = tenant.id
  const owner = runtime.tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'read-inbox' })
  const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'sample-lamps')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const input = { ...buildDemoCompileInput(), tenantId, baseUrl }
  const { files } = createStaticSiteRenderer().compileStaticSiteRelease(input)
  const { releaseId, trustLevel, servingState } = input
  await runtime.siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel, servingState, files })
  const worker = createStorefrontWorker({ runtime })
  async function get(path: string) {
    const url = new URL(path, baseUrl)
    expect(url.origin).toBe(baseUrl)
    const response = await worker.fetch(new Request(url))
    expect(response.status).toBe(200)
    return response.text()
  }
  async function expectUnverified(response: Response) {
    expect(network).not.toHaveBeenCalled()
    expect(runtime.crmInquiries.listMerchantInquiries(owner)).toHaveLength(0)
    expect(response.headers.get('set-cookie')).toBeNull()
    const error = await response.json()
    expect({ status: response.status, error }, JSON.stringify(error)).toMatchObject({ status: 403, error: { code: 'forbidden' } })
  }
  return { worker, baseUrl, get, expectUnverified }
}

it('denies a well-formed request without verification and leaves the merchant inbox empty', async () => {
  const { worker, baseUrl, expectUnverified } = await fixture()
  const request = new Request(baseUrl + '/_api/inquiry', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...buyer, idempotencyKey: 'sample-inquiry' }),
  })
  await expectUnverified(await worker.fetch(request))
})

it('submits the published inquiry form to the same verification boundary, not a body decoding error', async () => {
  const { worker, baseUrl, get, expectUnverified } = await fixture()
  const page = new DOMParser().parseFromString(await get('/'), 'text/html')
  const form = page.querySelector<FixtureForm>('form[data-inquiry-form]')
  const script = page.querySelector('script[src][defer]')?.getAttribute('src')
  if (!form || !script) throw new Error('Expected a published inquiry form and its interactive script')
  for (const [selector, value] of Object.entries({
    'input[autocomplete="name"], input[name="name"], input[name="buyerName"]': buyer.buyerName,
    'input[type="email"]': buyer.buyerEmail,
    textarea: buyer.message,
  })) {
    const field = form.querySelector(selector)
    if (!field) throw new Error('Missing buyer field: ' + selector)
    field.value = value
  }
  const consent = form.querySelector('input[name="consent"]')
  if (!consent) throw new Error('Missing form consent')
  consent.checked = true
  expect(form.checkValidity()).toBe(true)

  // Only run our synthetic release's own script. Capture its actual POST unchanged, not a re-encoded approximation.
  const submissions: { request: Request; result: Promise<Response> }[] = []
  function send(path: string, init: RequestInit) {
    const request = new Request(new URL(path, baseUrl), init)
    const result = worker.fetch(request)
    submissions.push({ request, result: result.then((response) => response.clone()) })
    return result
  }
  runInNewContext(await get(script), { document: page, FormData, URL, URLSearchParams, crypto, fetch: send }, { timeout: 1000 })
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(submissions).toHaveLength(1))
  const [submission] = submissions
  if (!submission) throw new Error('Form submit handler did not issue a request')
  expect(submission.request.url).toBe(baseUrl + '/_api/inquiry')
  expect(submission.request.method).toBe('POST')
  await expectUnverified(await submission.result)
})
