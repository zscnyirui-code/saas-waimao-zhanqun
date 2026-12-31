// #2296, review round 1 (S7): the text that refuses an unknown utm key names it with at most 64 characters, as for other field names,
// so a caller cannot have the site repeat a long text. In memory; nothing leaves the process.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const TENANT_ID = 'd2960000-7777-4000-8000-000000000001'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function start() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected external network call')
    }),
  )
  const demo = buildDemoCompileInput()
  const runtime = createPlatformBackendRuntime()
  const baseUrl = `https://${runtime.siteEngine.allocatePlatformSubdomain(TENANT_ID, 'utm-key-cut')}`
  const { files } = createStaticSiteRenderer().compileStaticSiteRelease({ ...demo, tenantId: TENANT_ID, releaseId: 'rel-utm', baseUrl })
  await runtime.siteEngine.publishStaticRelease({ tenantId: TENANT_ID, releaseId: 'rel-utm', trustLevel: 'T2', servingState: 'NORMAL', files })
  const worker = createStorefrontWorker({ runtime })
  const post = (utm: Record<string, string>) =>
    worker.fetch(
      new Request(`${baseUrl}/_api/inquiry`, {
        method: 'POST',
        headers: { origin: baseUrl, 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.77' },
        body: JSON.stringify({
          idempotencyKey: 'utm-key-cut-000001',
          name: 'Clara Meyer',
          email: 'clara@buyer.example.test',
          message: 'Please quote.',
          consent: true,
          turnstileToken: 'test-turnstile-pass',
          utm,
        }),
      }),
    )
  return { runtime, post }
}

it.each([
  ['a long key', `${'k'.repeat(64)}${'z'.repeat(3_000)}`, 'k'.repeat(64)],
  ['a key of 65 characters', `${'k'.repeat(64)}z`, 'k'.repeat(64)],
  ['a key of 64 characters', 'k'.repeat(64), 'k'.repeat(64)],
  ['a short key', 'rogue_param', 'rogue_param'],
])('%s is named with at most 64 characters', async (_name, key, shown) => {
  const { runtime, post } = await start()
  const res = await post({ source: 'google', [key]: 'x' })
  expect(res.status).toBe(400)
  const text = await res.text()
  expect(text).toContain(`Unsupported utm key: ${shown}`)
  expect(text).not.toContain('kz')
  expect(text.length).toBeLessThan(400)
  expect(runtime.crmInquiries.findOverdueUnrespondedInquiries(TENANT_ID, 0)).toHaveLength(0)
  // the same post without that key is taken: the key alone is what was refused
  expect((await post({ source: 'google' })).status).toBe(201)
})
