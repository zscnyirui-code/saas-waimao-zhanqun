// Wave 1 PR-01: Live end-to-end verification of all inquiry form types, dead-link elimination, and subtle non-blocking cookie consent persistence.
// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

import { runInNewContext } from 'node:vm'
import { type FactRecord, factRef } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { describe, expect, it } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const TENANT_ID = 'c1010000-0000-4000-8000-000000000101'
const FACT_PRICE = '00000000-0000-4000-8000-000000000e01'
const FACT_CERT = '00000000-0000-4000-8000-000000000e04'

type DomElement = {
  readonly textContent: string | null
  hidden?: boolean
  readonly checked?: boolean
  getAttribute(name: string): string | null
  querySelector(sel: string): DomElement | null
  querySelectorAll(sel: string): Iterable<DomElement>
  readonly elements?: { namedItem(name: string): unknown }
}

type DomDoc = {
  cookie: string
  getElementById(id: string): DomElement | null
  querySelector(sel: string): DomElement | null
  querySelectorAll(sel: string): Iterable<DomElement>
}

function parseHtml(html: string): DomDoc {
  const Parser = (globalThis as unknown as { DOMParser: new () => { parseFromString(s: string, t: string): DomDoc } }).DOMParser
  return new Parser().parseFromString(html, 'text/html')
}

function buildMultiFormSite(turnstileSiteKey?: string) {
  const demo = buildDemoCompileInput()
  const renderer = createStaticSiteRenderer()
  const blk = (type: string, props: Record<string, unknown>) => ({
    type,
    props: { ...(renderer.fullBlockRegistry.get(type)?.defaults ?? {}), ...props },
  })
  const confirmedFacts = new Map<string, FactRecord>(demo.confirmedFacts)
  confirmedFacts.set(FACT_PRICE, {
    id: FACT_PRICE,
    subjectType: 'PRODUCT',
    subjectId: null,
    attributeKey: 'sample_price',
    value: { t: 'text', text: 'USD 35 / kit' },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  })
  confirmedFacts.set(FACT_CERT, {
    id: FACT_CERT,
    subjectType: 'CERTIFICATE',
    subjectId: null,
    attributeKey: 'certificate_no',
    value: { t: 'text', text: 'CE-2026-9910' },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  })

  const formsBlocks = [
    {
      type: 'Purchase',
      props: {
        id: 'sample-box',
        _v: 1,
        _variant: 'sample-checkout',
        title: 'Order Engineering Sample',
        priceSummary: factRef(FACT_PRICE),
        options: [],
        terms: [],
        steps: [],
        paymentMethods: ['PayPal', 'Wire Transfer'],
        hostedCheckoutUrl: 'https://checkout.paypal.example/sample-kit',
      },
    },
    {
      type: 'GlobalTrade',
      props: {
        id: 'dist-prog',
        _v: 1,
        _variant: 'distributor-program',
        title: 'Regional Distributor Application',
        regions: ['Europe', 'Middle East'],
        checkpoints: [],
        configOptions: [],
        certificates: [],
      },
    },
    {
      type: 'Consult',
      props: {
        id: 'consult-call',
        _v: 1,
        _variant: 'book-a-call',
        title: 'Schedule an Engineering Call',
        submitLabel: 'Book Engineering Call',
        consentText: 'I agree to process my contact details for this call.',
        successMessage: 'Engineering call request received.',
        channels: [],
        salesReps: [],
        slots: ['09:30 UTC', '15:00 UTC'],
        wizardSteps: [],
      },
    },
    {
      type: 'InquiryCart',
      props: {
        id: 'standalone-cart',
        _v: 1,
        title: 'Quick Quote Basket',
        emptyText: 'Add model notes below to request a formal quotation.',
        submitLabel: 'Request Formal Quote',
        consentText: 'I consent to quotation follow-up.',
      },
    },
  ]

  const deadLinkCheckBlocks = [
    {
      type: 'Hero',
      props: {
        id: 'hero-links',
        _v: 1,
        align: 'start',
        headline: 'Industrial Lighting Solutions',
        subheadline: 'Certified export manufacturing',
        primaryAction: { label: 'Ask Engineering', link: { kind: 'inquiry' } },
        secondaryAction: { label: 'Request Engineering Review', link: { kind: 'inquiry' } },
        media: { kind: 'none' },
      },
    },
    {
      type: 'InquiryBar',
      props: { id: 'bar-1', _v: 1, text: 'Need OEM specs?', buttonLabel: 'Get OEM Quote' },
    },
    {
      type: 'WhatsAppButton',
      props: { id: 'wa-no-num', _v: 1, label: 'Quick Message', position: 'inline' },
    },
    {
      type: 'Catalog',
      props: {
        id: 'tray-1',
        _v: 1,
        _variant: 'compare-tray',
        title: 'Compare Models',
        filterGroups: [],
        items: [{ id: '00000000-0000-4000-8000-000000000999', name: 'HB-150 High Bay' }],
      },
    },
    {
      type: 'Consult',
      props: {
        id: 'reps-1',
        _v: 1,
        _variant: 'regional-sales',
        title: 'Sales Desk',
        submitLabel: 'Contact',
        consentText: 'Agree',
        successMessage: 'Sent',
        channels: [],
        salesReps: [{ name: 'Alex Chen', region: 'EMEA', languages: 'EN / DE', hours: '08:00-17:00 CET' }],
        slots: [],
        wizardSteps: [],
      },
    },
    {
      type: 'GlobalTrade',
      props: {
        id: 'certs-no-url',
        _v: 1,
        _variant: 'certificate-verify',
        title: 'Compliance Certificates',
        regions: [],
        checkpoints: [],
        configOptions: [],
        certificates: [{ name: 'CE LVD', issuer: 'TUV', number: factRef(FACT_CERT), verifyUrl: 'https://cert.tuv.example/ce-2026-9910' }],
      },
    },
  ]

  const pages: CompileInput['site']['pages'] = demo.site.pages.map((p) => {
    if (p.type === 'HOME') {
      return {
        ...p,
        document: {
          schemaVersion: 1,
          locales: {
            en: { root: { props: { title: 'Home' } }, content: deadLinkCheckBlocks.map((b) => blk(b.type, b.props)) },
            'zh-CN': { root: { props: { title: '首页' } }, content: deadLinkCheckBlocks.map((b) => blk(b.type, b.props)) },
          },
        },
      }
    }
    if (p.type === 'CONTACT') {
      return {
        ...p,
        document: {
          schemaVersion: 1,
          locales: {
            en: { root: { props: { title: 'Contact & Samples' } }, content: formsBlocks.map((b) => blk(b.type, b.props)) },
            'zh-CN': { root: { props: { title: '联系与样品' } }, content: formsBlocks.map((b) => blk(b.type, b.props)) },
          },
        },
      }
    }
    return p
  })

  const runtime = createPlatformBackendRuntime()
  const host = runtime.siteEngine.allocatePlatformSubdomain(TENANT_ID, 'pr01-forms-links')
  const baseUrl = `https://${host}`
  const artifact = renderer.compileStaticSiteRelease({
    ...demo,
    releaseId: 'rel-pr01-forms',
    baseUrl,
    confirmedFacts,
    ...(turnstileSiteKey ? { turnstileSiteKey } : {}),
    site: {
      settings: {
        ...demo.site.settings,
        contact: { ...demo.site.settings.contact, whatsapp: undefined },
        analytics: { ga4MeasurementId: 'G-PR01COOKIE' },
      },
      pages,
    },
  })

  return { runtime, host, baseUrl, artifact }
}

describe('PR-01: All 4 repaired inquiry forms receive inquiries end-to-end, zero dead links, subtle persistent cookie bar', () => {
  it('submits Purchase/sample-checkout, GlobalTrade/distributor-program, Consult/book-a-call, and standalone InquiryCart to Storefront Worker', async () => {
    const { runtime, baseUrl, artifact } = buildMultiFormSite()
    await runtime.siteEngine.publishStaticRelease({
      tenantId: TENANT_ID,
      releaseId: 'rel-pr01-forms',
      trustLevel: 'T1',
      servingState: 'NORMAL',
      files: artifact.files,
    })
    const worker = createStorefrontWorker({ runtime })

    const contactHtml = artifact.files['contact/index.html']?.content ?? ''
    expect(contactHtml).toContain('data-inquiry-form="true"')
    const doc = parseHtml(contactHtml)
    const forms = [...doc.querySelectorAll('form[data-inquiry-form="true"]')]
    expect(forms).toHaveLength(4)

    const submissions = [
      {
        selector: '.block-purchase form[data-inquiry-form]',
        values: {
          name: 'Clara Meyer',
          email: 'clara@lichtwerk.example',
          address: 'Industriestr. 14, 80331 Munich, Germany',
          message: '2x HB-150 4000K DALI2 engineering samples',
        },
        record: { shippingAddress: 'Industriestr. 14, 80331 Munich, Germany' },
      },
      {
        selector: '.block-global-trade form[data-inquiry-form]',
        values: {
          name: 'Tariq Al-Mansoor',
          company: 'Gulf Lumina Trading LLC',
          email: 'tariq@gulflumina.example',
          message: 'UAE & Oman distribution, USD 450k annual volume',
        },
        record: { companyName: 'Gulf Lumina Trading LLC' },
      },
      {
        selector: '.block-consult form[data-inquiry-form]',
        values: {
          name: 'Elena Rossi',
          email: 'elena@rossiproject.example',
          slot: '15:00 UTC',
          message: 'Need photometric IES files for warehouse tender',
        },
        record: { preferredCallTime: '15:00 UTC' },
      },
      {
        selector: '.block-inquiry-cart form[data-inquiry-form]',
        values: {
          name: 'Kenji Sato',
          email: 'sato@tokyofacility.example',
          message: '500 pcs HB-150 FOB Ningbo quotation',
        },
        record: {},
      },
    ] as const

    for (const sub of submissions) {
      const form = doc.querySelector(sub.selector)
      expect(form, `Missing form for ${sub.selector}`).toBeTruthy()
      const fd = new FormData()
      for (const [k, v] of Object.entries(sub.values)) {
        const input = form?.elements?.namedItem(k)
        expect(input, `Form ${sub.selector} missing field "${k}"`).toBeTruthy()
        fd.set(k, v)
      }
      const consentInput = form?.querySelector('input[name="consent"][type="checkbox"]')
      expect(consentInput).toBeTruthy()
      expect(consentInput?.checked).toBe(false)
      fd.set('consent', 'on')
      fd.set('cf-turnstile-response', 'test-turnstile-pass')

      const res = await worker.fetch(
        new Request(`${baseUrl}/_api/inquiry`, {
          method: 'POST',
          headers: { Origin: baseUrl, Referer: `${baseUrl}/contact` },
          body: fd,
        }),
      )
      expect(res.status, `Expected 201 for ${sub.selector}`).toBe(201)
      const payload = (await res.json()) as { inquiryId: string; deduplicated: boolean }
      expect(payload.deduplicated).toBe(false)
      expect(payload.inquiryId).toBeTruthy()
    }

    const stored = runtime.crmInquiries.findOverdueUnrespondedInquiries(TENANT_ID, 0)
    expect(stored).toHaveLength(4)
    for (const sub of submissions) {
      // each value in its own field, and the message is what the buyer wrote and nothing else
      expect(stored.find((inq) => inq.buyerEmail === sub.values.email)).toMatchObject({ ...sub.record, message: sub.values.message })
    }
  })

  it('renders Turnstile containers on all 4 repaired inquiry forms when turnstileSiteKey is configured', () => {
    const { artifact } = buildMultiFormSite('0x4AAAAAA_PR01_SITEKEY')
    const contactHtml = artifact.files['contact/index.html']?.content ?? ''
    const doc = parseHtml(contactHtml)
    const forms = [...doc.querySelectorAll('form[data-inquiry-form="true"]')]
    expect(forms).toHaveLength(4)
    for (const form of forms) {
      const ts = form.querySelector('[data-turnstile-container="true"]')
      expect(ts?.getAttribute('data-sitekey')).toBe('0x4AAAAAA_PR01_SITEKEY')
    }
  })

  it('eliminates dead href="#" and empty href="", and links that ask for an inquiry lead to a page with a form without JavaScript', () => {
    const { artifact } = buildMultiFormSite()
    const homeHtml = artifact.files['index.html']?.content ?? ''
    const doc = parseHtml(homeHtml)
    expect(doc.getElementById('inquiry')).toBeNull()

    const anchors = [...doc.querySelectorAll('a')]
    expect(anchors.length).toBeGreaterThan(5)
    for (const a of anchors) {
      const href = a.getAttribute('href') ?? ''
      expect(href, `Empty href on link "${a.textContent}"`).not.toBe('')
      expect(href, `Dead href="#" on link "${a.textContent}"`).not.toBe('#')
    }
    expect(doc.querySelector('header.site-header a.btn-primary')?.getAttribute('href')).toBe('/contact#inquiry')
    expect(doc.querySelector('meta[name="inquiry-fallback"]')?.getAttribute('content')).toBe('/contact#inquiry')
    for (const selector of ['.block-inquiry-bar a', '.compare-tray-bar a', '.sales-rep-card a']) {
      const href = doc.querySelector(selector)?.getAttribute('href') ?? ''
      // without JavaScript the browser only follows the address: it names the page with the form, or a place on this page that links to it
      const here = href.startsWith('#') ? doc.getElementById(href.slice(1)) : null
      const next = here ? (here.getAttribute('href') ?? here.querySelector('a[href^="/"]')?.getAttribute('href') ?? '') : href
      expect(next, `${selector} -> ${href}`).toMatch(/^\/[^/]/)
      const target = artifact.files[`${next.split(/[?#]/)[0]?.replace(/^\/|\/$/g, '')}/index.html`]?.content ?? ''
      expect(target, `${selector} -> ${next}`).toContain('action="/_api/inquiry"')
    }
    expect(doc.querySelector('.cert-verify-card a')?.getAttribute('href')).toBe('https://cert.tuv.example/ce-2026-9910')
  })

  it('keeps the cookie consent bar subtle and auto-hidden on subsequent page loads after buyer choice', () => {
    const { artifact } = buildMultiFormSite()
    const css = Object.entries(artifact.files).find(([p]) => p.startsWith('assets/site.') && p.endsWith('.css'))?.[1]?.content ?? ''
    expect(css).toContain('max-inline-size: 26rem')

    const homeHtml = artifact.files['index.html']?.content ?? ''
    const jsPath = artifact.hashedInteractiveJsPath ?? ''
    const js = artifact.files[jsPath]?.content ?? ''

    const doc = parseHtml(homeHtml)
    doc.cookie = `sp_buyer_consent=${encodeURIComponent(JSON.stringify({ v: 1, n: 1, a: 0 }))}`
    const banner = doc.querySelector('[data-cookie-consent-banner]')
    expect(banner?.hidden).toBe(false)
    runInNewContext(js, { document: doc, window: { location: { pathname: '/' } }, fetch: () => Promise.reject(new Error('no fetch')) }, { timeout: 1000 })
    expect(banner?.hidden).toBe(true)
  })
})
