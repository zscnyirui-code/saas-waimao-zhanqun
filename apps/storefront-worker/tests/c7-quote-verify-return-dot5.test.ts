// C7-01/03, buyer templates P01→P02→P03. Only local documents from two
// known, supplied demo links; no issuance, authentication or payment. P02
// identifies a PI, so this does not certify the quote-number rule in E3-04.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type BuyerQuoteBundleInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c7000000-0000-4000-8000-000000001110'
const legalEntityName = 'Example Lamp Factory (Test)'
const deposit = 'USD 300.00'
const versionLabel = 'v1'
const trustBadgeLabel = 'Sample manufacturer'
function fixture(name: 'A' | 'B', sku: string, quantity: number, unitPrice: string, tailDigits: string) {
  const quoteNo = 'QT-DEMO-' + name
  const piNumber = 'PI-DEMO-' + name
  const bank = { bankName: 'Test Bank ' + name, swiftCode: 'NOT-ROUTABLE', maskedAccount: '**** ' + tailDigits, tailDigits }
  return {
    token: 'synthetic_example_readonly_' + name,
    quote: {
      quoteNo,
      versionLabel,
      buyerCompany: 'Mock buyer ' + name,
      trustBadgeLabel,
      incoterms: 'FOB',
      currency: 'USD',
      validUntil: '2027-01-31',
      lineItems: [{ sku, description: 'Sample lamp', quantity, unitPrice, lineTotal: '1000.00' }],
      grandTotal: '1000.00',
      milestones: [
        { index: 1, totalMilestones: 2, title: 'Deposit', percentage: 30, amount: deposit, status: 'due' },
        { index: 2, totalMilestones: 2, title: 'Balance', percentage: 70, amount: 'USD 700.00', status: 'upcoming' },
      ],
    },
    checkout: {
      piNumber,
      versionLabel,
      trustBadgeLabel,
      milestoneLabel: 'Deposit',
      amountDisplay: deposit,
      remainingValidityLabel: '12 days',
      bankWire: { ...bank, remittanceRef: 'TEST-REF-' + name },
      enabledMethods: ['bank_wire'],
    },
    bankVerify: { piNumber, versionLabel, depositAmount: deposit, ...bank, lastLockedLabel: '2026-12-01' },
  } satisfies BuyerQuoteBundleInput
}

function follow(main: string, expected: string) {
  const links = [...main.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([^<]+)<\/a>/g)].filter(([, href]) => href === expected)
  expect(links).toHaveLength(1)
  const hit = links[0]
  if (!hit?.[1] || !hit[2]?.trim()) throw Error('Missing buyer document link')
  return { href: hit[1], label: hit[2] }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('returns each of two equal deposits to its original invoice after reviewing the documents in reverse order', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('Unexpected outbound request')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime()
  const { siteEngine, adapters } = runtime
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'buyer-readback')
  expect(hostname).toMatch(/\.test$/)
  const baseUrl = 'https://' + hostname
  const releaseId = 'local-readback'
  const trustLevel = 'T1'
  // Equal grand totals and deposits cannot identify either purchase.
  const a = fixture('A', 'DEMO-SHADE', 100, '10.00', '1111')
  const b = fixture('B', 'DEMO-BULB', 250, '4.00', '2222')
  const buyerPages = { legalEntityName, quotes: [a, b] }
  const renderer = createStaticSiteRenderer()
  const artifact = renderer.compileStaticSiteRelease({ ...buildDemoCompileInput(), tenantId, releaseId, baseUrl, trustLevel, buyerPages })
  await siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel, files: artifact.files })
  expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
  const worker = createStorefrontWorker({ runtime })

  async function read(path: string, kind: string) {
    const url = new URL(path, baseUrl)
    expect(url.origin).toBe(baseUrl)
    const file = artifact.files[path.slice(1) + '/index.html']
    if (!file) throw Error('Buyer document not in the local release')
    const response = await worker.fetch(new Request(url.href, { method: 'GET' }))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    expect(html).toBe(file.content)
    expect(html).toContain('data-buyer-page="' + kind + '"')
    expect(html).toContain('name="robots" content="noindex')
    const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1]
    if (!main) throw Error('Missing buyer document body')
    expect(main).toContain(legalEntityName)
    expect(main).toContain(deposit)
    return { main, html }
  }
  async function review(bundle: typeof a, other: typeof a) {
    const { quote, checkout, bankVerify } = bundle
    const path = '/quote/' + bundle.token
    const { main } = await read(path, 'P01_QUOTE_PI')
    expect(main).toContain(quote.quoteNo)
    expect(main).toContain(quote.buyerCompany)
    expect(main).not.toContain(other.quote.buyerCompany)
    const line = quote.lineItems[0]
    if (!line) throw Error('Missing sample line item')
    const values = [...main.matchAll(/<td\b[^>]*>(.*?)<\/td>/g)].map((m) => m[1]?.replace(/<[^>]+>/g, ''))
    expect(values).toEqual([line.sku, line.description, String(line.quantity), line.unitPrice, line.lineTotal])
    const bill = follow(main, path + '/checkout')
    const details = await read(bill.href, 'P02_MILESTONE_CHECKOUT')
    expect(details.main).toContain(checkout.piNumber)
    expect(details.main).toContain(checkout.bankWire.remittanceRef)
    expect(details.main).not.toContain(other.checkout.piNumber)
    const verifyLink = follow(details.main, path + '/verify-account')
    expect(verifyLink.label).toContain('****' + bankVerify.tailDigits)
    const verification = await read(verifyLink.href, 'P03_ANTIFRAUD_BANK_VERIFY')
    expect(verification.main).toContain(checkout.piNumber)
    expect(verification.main).toContain(bankVerify.bankName)
    expect(verification.main).toContain(bankVerify.maskedAccount)
    expect(verification.main).not.toContain(other.bankVerify.maskedAccount)
    return async () => {
      const back = follow(verification.main, bill.href)
      const returned = await read(back.href, 'P02_MILESTONE_CHECKOUT')
      expect(returned.html).toBe(details.html)
    }
  }
  const returnToFirst = await review(a, b)
  const returnToSecond = await review(b, a)
  await returnToSecond()
  await returnToFirst()
  expect(network).not.toHaveBeenCalled()
})
