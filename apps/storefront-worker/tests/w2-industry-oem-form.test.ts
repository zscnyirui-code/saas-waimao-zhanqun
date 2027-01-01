// The custom-order page of every trade asks only what the server takes: a buyer who fills it in reaches the merchant with
// each answer under a name the merchant can read. Real renderer output, real worker with pgEdge, real migrations (PGlite).
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { INQUIRY_FIELD_LIMITS, INQUIRY_PRODUCT_FIELDS } from '@platform/renderer/inquiry-field-limits'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createStorefrontWorker } from '../src/index.ts'
import { readInquiryFields } from '../src/inquiry-fields.ts'

/** All but lighting and small appliances, whose forms have questions of their own */
const NEUTRAL = ['auto_parts', 'beauty_personal_care', 'building_materials', 'electronics', 'furniture', 'machinery', 'packaging', 'textiles'] as const
const ASKS: Readonly<Record<string, readonly string[]>> = {
  lighting: ['opticalSpec', 'driverProtocol', 'targetCerts'],
  small_appliance: ['voltagePlug', 'capacityMaterial', 'targetCerts'],
  ...Object.fromEntries(NEUTRAL.map((trade) => [trade, ['productSpec', 'materialFinish', 'targetCerts']])),
}
const SELLER = { tenantId: 'd1450000-2222-4000-8000-000000000001', siteId: 'd1450000-2222-4000-8000-000000000011', slug: 'oak-chairs' }
const OTHER = { tenantId: 'd1450000-2222-4000-8000-000000000002', siteId: 'd1450000-2222-4000-8000-000000000012', slug: 'elm-chairs' }
const CONTACT = {
  name: 'Clara Meyer',
  email: 'clara@buyer.example',
  message: 'Forty chairs for a hotel in Hamburg.',
  consent: 'on',
  'cf-turnstile-response': 'test-turnstile-pass',
}

let fx: TestDb
const sql = <T>(text: string, params: unknown[] = []) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T & Record<string, unknown>>(text, params)).rows
  })

function compile(industry: string): CompiledReleaseArtifact['files'] {
  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...buildDemoCompileInput(),
    tenantId: SELLER.tenantId,
    releaseId: `rel-${industry}`,
    baseUrl: `https://${SELLER.slug}.sites.neutral-host.test`,
    buyerPages: {
      brandName: 'Oak Chairs',
      legalEntityName: 'Oak Chairs Ltd.',
      oemOdm: { industry: industry as never, processSteps: [{ stepNumber: 1, title: 'Brief', details: 'Share your drawing' }] },
    },
  }).files
}

async function site(industry: string) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected external network call')
    }),
  )
  const runtime = createPlatformBackendRuntime()
  const releaseId = `rel-${industry}`
  const host = runtime.siteEngine.allocatePlatformSubdomain(SELLER.tenantId, SELLER.slug)
  await runtime.siteEngine.publishStaticRelease({
    tenantId: SELLER.tenantId,
    releaseId,
    trustLevel: 'T2',
    servingState: 'NORMAL',
    files: compile(industry),
  })
  const edgeDb = createEntryDb(fx.appDriver, 'edge')
  const worker = createStorefrontWorker({
    runtime,
    pgEdge: {
      edgeDb,
      resolveSiteTarget: ({ hostname }) =>
        hostname === host ? { tenantId: SELLER.tenantId, siteId: SELLER.siteId, releaseId, canonicalSiteUrl: `https://${host}/` } : null,
    },
  })
  const origin = `https://${host}`
  return {
    page: async (path: string) => {
      const res = await worker.fetch(new Request(`${origin}${path}`))
      expect(res.status, path).toBe(200)
      return res.text()
    },
    send: (fields: Record<string, string>) =>
      worker.fetch(
        new Request(`${origin}/_api/inquiry`, {
          method: 'POST',
          headers: {
            origin,
            referer: `${origin}/oem-odm`,
            'cf-connecting-ip': '10.14.52.1',
            'x-inquiry-receipt-mode': 'durable-ref',
            'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
          },
          body: new URLSearchParams(fields),
        }),
      ),
  }
}

/** The product questions the page asks: name and how much may be typed */
const questions = (html: string) =>
  [...html.matchAll(/<input\b[^>]*\sdata-spec="[^>]*>/g)].map(([tag]) => ({
    name: /\sname="([^"]+)"/.exec(tag)?.[1] ?? '',
    max: Number(/\smaxlength="(\d+)"/.exec(tag)?.[1] ?? Number.NaN),
  }))

beforeAll(async () => {
  fx = await createTestDb()
  for (const seller of [SELLER, OTHER]) {
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, $2, 'MY', 'furniture', '1.0', 'ACTIVE')`,
      [seller.tenantId, seller.slug],
    )
    await sql("INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'LIVE')", [seller.siteId, seller.tenantId])
  }
}, 120_000)
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
afterAll(async () => {
  await fx?.close()
})

describe('the custom-order form', () => {
  it.each(Object.entries(ASKS))('of %s asks %j, and every answer reaches the merchant under its name', async (industry, names) => {
    const shop = await site(industry)
    const html = await shop.page('/oem-odm')
    const asked = questions(html)
    expect(asked.map((q) => q.name)).toEqual(names)

    const answers = Object.fromEntries(names.map((name) => [name, `Answer to ${name}`]))
    const email = `${industry.replaceAll('_', '-')}@buyer.example`
    const sent = { ...CONTACT, ...answers, email, idempotencyKey: `oem-form-${industry}-0001` }
    for (let n = 0; n < 2; n++) {
      const res = await shop.send(sent)
      expect(res.status, await res.clone().text()).toBeLessThan(300)
    }
    const stored = await sql<{ tenant: string; message: string }>('SELECT tenant_id::text AS tenant, message FROM inquiry WHERE buyer_email = $1', [email])
    expect(stored, 'sent twice, stored once, for this shop').toMatchObject([{ tenant: SELLER.tenantId }])
    expect(stored[0]?.message).toContain(CONTACT.message)
    for (const name of names) {
      expect(stored[0]?.message).toContain(`${INQUIRY_PRODUCT_FIELDS[name]}: Answer to ${name}`)
      expect(stored[0]?.message, 'not the name of the field').not.toContain(`${name}:`)
    }
    // the page stops the buyer where the server would refuse
    for (const { name, max } of asked) expect(max, name).toBe(INQUIRY_FIELD_LIMITS[name])
  })

  it('refuses an answer that is too long by its name, and stores nothing', async () => {
    const shop = await site('furniture')
    for (const name of ['productSpec', 'materialFinish']) {
      const res = await shop.send({ ...CONTACT, email: 'long@buyer.example', [name]: 'x'.repeat(201), idempotencyKey: `oem-too-long-${name}` })
      expect(res.status, name).toBe(400)
      expect(await res.text()).toContain(`${name} exceeds maximum length of 200`)
    }
    expect(await sql("SELECT 1 FROM inquiry WHERE buyer_email = 'long@buyer.example'")).toEqual([])
  })
})

describe('the product questions the server knows', () => {
  it.each(['form', 'json'] as const)('include the two of the neutral form, sent as %s', (transport) => {
    const { productLines } = readInquiryFields({ productSpec: ' 45 x 50 x 90 cm ', materialFinish: 'Oak, oiled' }, transport)
    expect(productLines).toHaveLength(2)
    expect(productLines.find((line) => line.endsWith(': 45 x 50 x 90 cm'))).toMatch(/^[^:]*(spec|dimension)/i)
    expect(productLines.find((line) => line.endsWith(': Oak, oiled'))).toMatch(/^(?=[^:]*material)(?=[^:]*finish)/i)
  })

  it('each have a readable name of their own', () => {
    const names = Object.entries(INQUIRY_PRODUCT_FIELDS)
    expect(names.map(([name]) => name)).toEqual(expect.arrayContaining([...new Set(Object.values(ASKS).flat())]))
    for (const [name, label] of names) expect(label, name).toMatch(/^[A-Z][A-Za-z,&]*( [A-Za-z,&]+)*$/)
    expect(new Set(names.map(([, label]) => label)).size).toBe(names.length)
  })

  it.each(['productSpecs', 'material', 'constructor', '__proto__'])('do not include %s (guard)', (name) => {
    expect(() => readInquiryFields(JSON.parse(`{"${name}":"x"}`), 'form')).toThrow(/Unrecognized inquiry field/)
  })
})
