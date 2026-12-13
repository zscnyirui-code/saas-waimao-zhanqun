// C7-03 / C5-09 / C1-05. A configured recovery action in the 404 body, not the generic header CTA.
// Follow only local GETs: check the served form contract, not a browser submission or delivery.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const locales = ['en', 'zh-CN', 'zh-TW'] as const
type Locale = (typeof locales)[number]
const route = '/sales/request-sample'
const prefix = { en: '', 'zh-CN': '/zh-CN', 'zh-TW': '/zh-TW' }
const copy = {
  en: {
    missing: 'Lamp listing not found',
    action: 'Ask about a replacement',
    title: 'Request a lamp sample',
    submitLabel: 'Request sample',
    successMessage: 'Sample request received.',
    consentText: 'Use my details to reply about samples.',
  },
  'zh-CN': {
    missing: '没有找到这款灯具',
    action: '咨询替代型号',
    title: '申请灯具样品',
    submitLabel: '提交样品需求',
    successMessage: '已收到样品需求。',
    consentText: '同意使用我的联系方式回复样品咨询。',
  },
  'zh-TW': {
    missing: '找不到這款燈具',
    action: '詢問替代型號',
    title: '申請燈具樣品',
    submitLabel: '送出樣品需求',
    successMessage: '已收到樣品需求。',
    consentText: '同意使用我的聯絡方式回覆樣品詢問。',
  },
}

function recovery(lang: Locale, pageId: string) {
  const { missing, action } = copy[lang]
  return {
    root: { props: { title: missing, noindex: true } },
    content: [
      {
        type: 'UtilityMessage',
        props: { id: 'catalog-recovery', _v: 1, kind: 'not-found', title: missing, actions: [{ label: action, link: { kind: 'page', pageId } }] },
      },
    ],
  }
}
function contact(lang: Locale) {
  const { title, submitLabel, successMessage, consentText } = copy[lang]
  return {
    root: { props: { title } },
    content: [{ type: 'InquiryForm', props: { id: 'sample', _v: 1, title, submitLabel, successMessage, consentText, extraFields: ['company', 'phone'] } }],
  }
}
function configure({ pages, settings }: CompileInput['site']): CompileInput['site'] {
  const pageId = pages.find((p) => p.type === 'CONTACT')?.id
  if (!pageId) throw Error('No contact page')
  return {
    settings: { ...settings, defaultLocale: 'en', locales: [...locales] },
    pages: pages.map((page) => {
      if (page.type === 'NOT_FOUND')
        return {
          ...page,
          document: { schemaVersion: 1, locales: { en: recovery('en', pageId), 'zh-CN': recovery('zh-CN', pageId), 'zh-TW': recovery('zh-TW', pageId) } },
        }
      if (page.type === 'CONTACT')
        return { ...page, route, document: { schemaVersion: 1, locales: { en: contact('en'), 'zh-CN': contact('zh-CN'), 'zh-TW': contact('zh-TW') } } }
      return page
    }),
  }
}

function attr(tag: string, name: string) {
  return new RegExp('\\s' + name + '="([^"]*)"').exec(tag)?.[1]
}
function follow(container: string, label: string, from: string) {
  const links = [...container.matchAll(/<a\b([^>]*)>([^<]+)<\/a>/g)].filter((m) => m[2] === label)
  expect(links, label).toHaveLength(1)
  const tag = links[0]?.[1] ?? ''
  const href = attr(tag, 'href')
  if (!href) throw Error('Missing href for ' + label)
  return { url: new URL(href, from).href, current: attr(tag, 'aria-current') }
}

function expectForm(main: string, lang: Locale) {
  const { title, submitLabel, successMessage, consentText } = copy[lang]
  expect(main).toContain('<h2>' + title + '</h2>')
  const forms = [...main.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].filter((m) => attr(m[1] ?? '', 'data-inquiry-form') === 'true')
  expect(forms).toHaveLength(1)
  const [, tag = '', body = ''] = forms[0] ?? []
  expect([attr(tag, 'method'), attr(tag, 'action'), attr(tag, 'data-success-message')]).toEqual(['post', '/_api/inquiry', successMessage])
  const controls = body.match(/<(?:input|textarea)\b[^>]*>/g) ?? []
  for (const [name, type, required] of [
    ['name', 'text', true],
    ['email', 'email', true],
    ['company', 'text', false],
    ['phone', 'tel', false],
    ['message', 'textarea', true],
    ['consent', 'checkbox', true],
  ] as const) {
    const matching = controls.filter((t) => attr(t, 'name') === name)
    expect(matching, name).toHaveLength(1)
    const field = matching[0] ?? ''
    expect(field.startsWith('<textarea') ? 'textarea' : attr(field, 'type')).toBe(type)
    expect(/\srequired\b/.test(field), name).toBe(required)
    if (name === 'consent') {
      expect(field).not.toMatch(/\schecked\b/)
      expect(body).toContain('<span>' + consentText + '</span>')
    } else {
      const id = attr(field, 'id')
      expect(id).toBeTruthy()
      expect(body).toContain('<label for="' + id + '">')
    }
  }
  expect(body.match(/<button\b[^>]*type="submit"[^>]*>([^<]*)<\/button>/)?.[1]).toBe(submitLabel)
  expect(body).toMatch(/<p\b[^>]*role="status"[^>]*aria-live="polite"/)
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('recovers from a deep missing URL in each language and keeps the sample form across all six language changes', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime()
  const { siteEngine, adapters } = runtime
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const tenantId = 'c7000000-0000-4000-8000-000000000705'
  const releaseId = 'missing-lamp-contact'
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'lighting-help')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const demo = buildDemoCompileInput()
  const { files } = createStaticSiteRenderer().compileStaticSiteRelease({ ...demo, site: configure(demo.site), tenantId, releaseId, baseUrl, trustLevel: 'T1' })
  await siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel: 'T1', servingState: 'NORMAL', files })
  expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
  const worker = createStorefrontWorker({ runtime })
  async function read(url: string, lang: Locale, status: 404 | 200) {
    expect(new URL(url).origin).toBe(baseUrl)
    const response = await worker.fetch(new Request(url))
    expect(response.status, url).toBe(status)
    expect(response.headers.has('location')).toBe(false)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    expect(attr(html.match(/<html\b[^>]*>/)?.[0] ?? '', 'lang')).toBe(lang)
    expect(html).toMatch(/<meta name="viewport" content="width=device-width[^"]*"/)
    const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
    if (status === 200) expectForm(main, lang)
    const switcher = html.match(/<div\b[^>]*data-lang-switcher="true"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? ''
    return { main, switcher }
  }
  for (const lang of locales) {
    const missing = baseUrl + prefix[lang] + '/archive/lamps/retired-model'
    const { main } = await read(missing, lang, 404)
    expect(main).toContain('<h1>' + copy[lang].missing + '</h1>')
    const actions = main.match(/<div class="utility-actions">([\s\S]*?)<\/div>/)?.[1] ?? ''
    const contactUrl = follow(actions, copy[lang].action, missing).url
    expect(contactUrl).toBe(baseUrl + prefix[lang] + route)
    const { switcher } = await read(contactUrl, lang, 200)
    for (const target of locales) {
      const link = follow(switcher, target.toUpperCase(), contactUrl)
      expect(link.url).toBe(baseUrl + prefix[target] + route)
      expect(link.current).toBe(target === lang ? 'page' : undefined)
      if (target !== lang) await read(link.url, target, 200)
    }
  }
  expect(external).not.toHaveBeenCalled()
})
