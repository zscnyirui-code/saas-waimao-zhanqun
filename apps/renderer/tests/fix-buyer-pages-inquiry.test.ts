// FIX-BUYER-PAGES-INQUIRY 独立验收（J2-03 先锁）：
// P0-2 编译器把 11 套买家模板（B05–B12、P01–P05）接进站点产物，按语言生成路由页；
// P0-3 Figma 312:119950 BM/T01/*/09–11 买家三步询盘（核对 → 预览 → 已发送）；
// P1-3 演示站点击区、/media 404 与面向买家的“演示”字样。
// 只看编译产物（文件、HTML、站点地图），不看实现字符串。

import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompiledReleaseArtifact, type CompileInput, compileIncrementalSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

const renderer = createStaticSiteRenderer()
const QUOTE_TOKEN = 'quote-sample-token-00001'

type BuyerPagesInput = NonNullable<CompileInput['buyerPages']>

const FULL_BUYER_PAGES: BuyerPagesInput = {
  brandName: 'Northlight <b>Lighting</b>',
  legalEntityName: 'Northlight Optoelectronics Ltd.',
  catalog: {
    categories: [{ id: 'c1', name: 'Downlights', count: 1 }],
    products: [
      {
        id: 'p1',
        sku: 'DL-12',
        name: '12W Anti-glare LED Downlight',
        categoryPath: ['Downlights'],
        certifications: ['CE'],
        moqLabel: 'MOQ 500 pcs',
        detailHref: '/products/dl-12',
      },
    ],
  },
  factory: {
    confirmedMetrics: [{ label: 'Lines', value: '6', detail: 'SMT lines' }],
    qcStages: [{ title: 'IQC', description: 'Incoming inspection' }],
    certifications: [{ name: 'ISO 9001', certificateNo: 'Q-1', issuer: 'TUV', validUntil: '2027-12-31', scopeNote: 'LED lighting' }],
  },
  oemOdm: { industry: 'lighting', processSteps: [{ stepNumber: 1, title: 'Brief', details: 'Share your drawing' }] },
  downloadsFaq: {
    downloads: [{ id: 'd1', title: 'DL-12 datasheet', format: 'PDF', sizeLabel: '1 MB', category: 'Datasheets', href: '/files/dl-12.pdf' }],
    faqs: [{ question: 'What is the MOQ?', answer: '500 pcs.' }],
  },
  privacyCenter: {
    controllerName: 'Northlight Optoelectronics Ltd.',
    processorName: 'Storefront platform operator',
    subProcessors: [{ name: 'Hosting', purpose: 'Serve pages', region: 'EU', retentionPolicy: '30 days logs' }],
  },
  quotes: [
    {
      token: QUOTE_TOKEN,
      quote: {
        quoteNo: 'Q-2612-01',
        versionLabel: 'v2',
        buyerCompany: 'Buyer GmbH',
        trustBadgeLabel: 'Verified supplier',
        incoterms: 'FOB',
        currency: 'USD',
        validUntil: '2027-01-31',
        lineItems: [{ sku: 'DL-12', description: 'Downlight', quantity: 500, unitPrice: '4.00', lineTotal: '2000.00' }],
        grandTotal: '2000.00',
        milestones: [{ index: 1, totalMilestones: 1, title: 'Deposit', percentage: 100, amount: '2000.00', status: 'due' }],
      },
      checkout: {
        piNumber: 'PI-2612-01',
        versionLabel: 'v2',
        milestoneLabel: 'Deposit',
        amountDisplay: 'USD 2,000.00',
        remainingValidityLabel: '12 days',
        trustBadgeLabel: 'Verified supplier',
        bankWire: { bankName: 'Bank', swiftCode: 'BKCHCNBJ', maskedAccount: '**** 1234', tailDigits: '1234', remittanceRef: 'PI-2612-01' },
      },
      bankVerify: {
        piNumber: 'PI-2612-01',
        versionLabel: 'v2',
        depositAmount: 'USD 2,000.00',
        bankName: 'Bank',
        swiftCode: 'BKCHCNBJ',
        maskedAccount: '**** 1234',
        tailDigits: '1234',
        lastLockedLabel: '2026-12-01',
      },
      outcome: { outcome: 'pending_verification', piNumber: 'PI-2612-01', versionLabel: 'v2', amountDisplay: 'USD 2,000.00' },
    },
  ],
}

function demoInput(overrides: Partial<CompileInput> = {}): CompileInput {
  return { ...buildDemoCompileInput(), trustLevel: 'T1', ...overrides }
}

function fileAt(artifact: CompiledReleaseArtifact, route: string): string {
  const trimmed = route.replace(/^\/+|\/+$/g, '')
  const file = artifact.files[trimmed ? `${trimmed}/index.html` : 'index.html']
  if (!file) throw new Error(`missing compiled route ${route}`)
  return file.content
}

function sitemapLocs(artifact: CompiledReleaseArtifact): string[] {
  return [...(artifact.files['sitemap.xml']?.content ?? '').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1] ?? '')
}

function robots(html: string): string {
  return html.match(/<meta name="robots" content="([^"]+)"/)?.[1] ?? ''
}

function internalHrefs(html: string): string[] {
  return [...html.matchAll(/\bhref="(\/[^"]*)"/g)].map((m) => m[1] ?? '').filter((h) => !h.startsWith('//'))
}

function routeExists(artifact: CompiledReleaseArtifact, href: string): boolean {
  const path = href.split(/[?#]/)[0] ?? '/'
  if (path.startsWith('/_api/') || path.startsWith('/assets/')) return true
  const trimmed = path.replace(/^\/+|\/+$/g, '')
  return Boolean(artifact.files[trimmed ? `${trimmed}/index.html` : 'index.html'] ?? artifact.files[trimmed])
}

const BASE = 'https://demo.sites.platform.local'
const full = renderer.compileStaticSiteRelease(demoInput({ buyerPages: FULL_BUYER_PAGES }))
const plain = renderer.compileStaticSiteRelease(demoInput())

describe('P0-2 买家模板接入站点产物', () => {
  it('不需要商户资料的买家页默认按每个语言生成，且一律 noindex、不进站点地图', () => {
    for (const prefix of ['', '/zh-CN']) {
      for (const route of ['/inquiry', '/inquiry-basket', '/_status/not-found', '/_status/suspended']) {
        const html = fileAt(plain, prefix + route)
        expect(robots(html), prefix + route).toContain('noindex')
        expect(sitemapLocs(plain)).not.toContain(BASE + prefix + route)
      }
    }
    expect(fileAt(plain, '/inquiry-basket')).toContain('data-buyer-page="B05_INQUIRY_BASKET"')
    expect(fileAt(plain, '/_status/not-found')).toContain('data-buyer-page="B12_NOT_FOUND_OR_SUSPENDED"')
    expect(fileAt(plain, '/zh-CN/inquiry-basket')).toMatch(/<html lang="zh-CN"/)
  })

  it('没有商户资料时不生成需要资料的页面（不造假数据）', () => {
    for (const route of ['/products', '/factory', '/oem-odm', '/downloads', '/privacy-center', `/quote/${QUOTE_TOKEN}`]) {
      expect(plain.files[`${route.slice(1)}/index.html`], route).toBeUndefined()
    }
  })

  it('给了资料就生成 B06/B07/B08/B09/B11，可收录页每个语言都进站点地图并带规范地址', () => {
    const pages: Array<[string, string]> = [
      ['/products', 'B06_CATALOG_SEARCH'],
      ['/factory', 'B07_FACTORY_CAPABILITIES'],
      ['/oem-odm', 'B08_OEM_ODM'],
      ['/downloads', 'B09_DOWNLOADS_FAQ'],
      ['/privacy-center', 'B11_PRIVACY_DSAR'],
    ]
    for (const [route, id] of pages) {
      for (const prefix of ['', '/zh-CN']) {
        const html = fileAt(full, prefix + route)
        expect(html, prefix + route).toContain(`data-buyer-page="${id}"`)
        expect(robots(html)).toBe('index, follow')
        expect(html).toContain(`<link rel="canonical" href="${BASE}${prefix}${route}">`)
        expect(sitemapLocs(full)).toContain(BASE + prefix + route)
      }
    }
  })

  it('报价、结账、核验与支付结果页（P01–P04）只在给了报价资料时按令牌生成，noindex 且不进站点地图', () => {
    const pages: Array<[string, string]> = [
      [`/quote/${QUOTE_TOKEN}`, 'P01_QUOTE_PI'],
      [`/quote/${QUOTE_TOKEN}/checkout`, 'P02_MILESTONE_CHECKOUT'],
      [`/quote/${QUOTE_TOKEN}/verify-account`, 'P03_ANTIFRAUD_BANK_VERIFY'],
      [`/quote/${QUOTE_TOKEN}/payment`, 'P04_PAYMENT_OUTCOME'],
    ]
    for (const [route, id] of pages) {
      const html = fileAt(full, route)
      expect(html).toContain(`data-buyer-page="${id}"`)
      expect(robots(html)).toContain('noindex')
      expect(sitemapLocs(full).some((loc) => loc.includes('/quote/'))).toBe(false)
    }
  })

  it('报价令牌太短或含非法字符时拒绝编译', () => {
    const quotes = FULL_BUYER_PAGES.quotes ?? []
    for (const token of ['short', '../../etc/passwd-aaaaaaaaaaaaa', 'a b c d e f g h i j k l m n']) {
      const bad = { ...FULL_BUYER_PAGES, quotes: quotes.map((q) => ({ ...q, token })) }
      expect(() => renderer.compileStaticSiteRelease(demoInput({ buyerPages: bad })), token).toThrow()
    }
  })

  it('站点自己的页面占用同一路由时以站点页为准，不被买家模板覆盖', () => {
    const base = demoInput()
    const contact = base.site.pages.find((p) => p.type === 'CONTACT')
    if (!contact) throw new Error('demo contact page missing')
    const site = { ...base.site, pages: base.site.pages.map((p) => (p.id === contact.id ? { ...p, route: '/products' } : p)) }
    const out = renderer.compileStaticSiteRelease({ ...base, site, buyerPages: FULL_BUYER_PAGES })
    expect(fileAt(out, '/products')).not.toContain('data-buyer-page=')
    expect(fileAt(out, '/products')).toContain('data-inquiry-form')
  })

  it('站点不可收录（T0）时买家页也全部 noindex，站点地图里没有它们', () => {
    const out = renderer.compileStaticSiteRelease(demoInput({ trustLevel: 'T0', buyerPages: FULL_BUYER_PAGES }))
    expect(robots(fileAt(out, '/products'))).toContain('noindex')
    expect(sitemapLocs(out).some((loc) => /\/(products|factory|oem-odm|downloads|privacy-center)$/.test(loc))).toBe(false)
  })

  it('买家页没有内联可执行脚本（满足 script-src self），外链脚本都在产物里', () => {
    for (const [path, file] of Object.entries(full.files)) {
      if (!path.endsWith('.html')) continue
      const inline = [...file.content.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)].filter(
        ([, attrs = '', body = '']) => !/type="application\/ld\+json"/.test(attrs) && !/\ssrc="/.test(attrs) && body.trim().length > 0,
      )
      expect(inline, path).toEqual([])
      for (const [, src] of file.content.matchAll(/<script[^>]*\ssrc="\/([^"]+)"/g)) {
        expect(full.files[src ?? ''], `${path} -> ${src}`).toBeDefined()
      }
    }
  })

  it('买家页里的站内链接按语言加前缀，且只指向产物里真实存在的页面', () => {
    for (const route of ['/inquiry-basket', '/zh-CN/inquiry-basket', '/zh-CN/products', '/factory', `/quote/${QUOTE_TOKEN}`]) {
      const html = fileAt(full, route)
      for (const href of internalHrefs(html)) {
        expect(routeExists(full, href), `${route} -> ${href}`).toBe(true)
      }
    }
    const zh = fileAt(full, '/zh-CN/products')
    expect(zh).toContain('href="/zh-CN/factory"')
    expect(zh).not.toMatch(/href="\/factory"/)
    const plainBasket = fileAt(plain, '/inquiry-basket')
    expect(plainBasket).not.toContain('href="/factory"')
    expect(plainBasket).not.toContain('href="/zh-TW/"')
  })

  it('商户文字照常转义', () => {
    const html = fileAt(full, '/factory')
    expect(html).not.toContain('<b>Lighting</b>')
    expect(html).toContain('Northlight &lt;b&gt;Lighting&lt;/b&gt;')
  })

  it('增量编译只改了内容页时，买家页与全量编译逐字节一致', () => {
    const prevInput = demoInput({ buyerPages: FULL_BUYER_PAGES })
    const next = demoInput({ buyerPages: FULL_BUYER_PAGES })
    const terms = next.site.pages.find((p) => p.type === 'TERMS')
    if (!terms) throw new Error('demo terms page missing')
    const nextSite = {
      ...next.site,
      pages: next.site.pages.map((p) =>
        p.id === terms.id ? { ...p, document: JSON.parse(JSON.stringify(p.document).replace('quotations', 'all quotations')) } : p,
      ),
    }
    const nextInput = { ...next, site: nextSite }
    const inc = compileIncrementalSiteRelease(full, prevInput, nextInput, renderer.fullBlockRegistry)
    const fresh = renderer.compileStaticSiteRelease(nextInput)
    expect(inc.mode).toBe('INCREMENTAL')
    expect(Object.keys(inc.artifact.files).sort()).toEqual(Object.keys(fresh.files).sort())
    for (const path of ['inquiry/index.html', 'products/index.html', 'zh-CN/downloads/index.html', 'sitemap.xml']) {
      expect(inc.artifact.files[path], path).toEqual(fresh.files[path])
    }
  })
})

describe('P0-3 买家三步询盘（Figma BM/T01/*/09–11）', () => {
  const en = fileAt(plain, '/inquiry')
  const zh = fileAt(plain, '/zh-CN/inquiry')
  const main = en.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''

  it('在站点外壳里渲染（站点页头、页脚和站点样式），提交到既有的 /_api/inquiry', () => {
    expect(en).toContain('class="site-header"')
    expect(en).toContain('class="site-footer"')
    expect(en).toMatch(/<link rel="stylesheet" href="\/assets\/site\.[0-9a-f]+\.css">/)
    expect(main).toMatch(/<form\b[^>]*method="post"[^>]*action="\/_api\/inquiry"|<form\b[^>]*action="\/_api\/inquiry"[^>]*method="post"/)
  })

  it('三步都在页面里：核对/编辑、预览、已发送；首屏只显示第一步，进度用 aria-current="step"', () => {
    for (const step of ['edit', 'review', 'sent']) expect(main).toContain(`data-step="${step}"`)
    expect(main).toMatch(/<[a-z]+\b[^>]*data-step="review"[^>]*\shidden/)
    expect(main).toMatch(/<[a-z]+\b[^>]*data-step="sent"[^>]*\shidden/)
    expect(main).not.toMatch(/<[a-z]+\b[^>]*data-step="edit"[^>]*\shidden/)
    expect(main.match(/aria-current="step"/g)).toHaveLength(1)
  })

  it('字段有可见标签、必填与自动填充提示；同意框必须由买家自己勾选', () => {
    for (const [name, type] of [
      ['name', 'text'],
      ['email', 'email'],
    ] as const) {
      const input = main.match(new RegExp(`<input\\b[^>]*name="${name}"[^>]*>`))?.[0] ?? ''
      expect(input, name).toContain(`type="${type}"`)
      expect(input, name).toContain('required')
      const id = input.match(/\bid="([^"]+)"/)?.[1]
      expect(main).toContain(`<label for="${id}"`)
    }
    expect(main).toMatch(/<input\b[^>]*name="email"[^>]*autocomplete="email"/)
    const message = main.match(/<textarea\b[^>]*name="message"[^>]*>/)?.[0] ?? ''
    expect(message).toContain('required')
    const consent = main.match(/<input\b[^>]*name="consent"[^>]*>/)?.[0] ?? ''
    expect(consent).toContain('type="checkbox"')
    expect(consent).toContain('required')
    expect(consent).not.toContain('checked')
    expect(main).toMatch(/role="status"|aria-live="polite"/)
  })

  it('英文与中文文案取自 Figma，且不声称已发确认邮件（发信未接入）', () => {
    for (const text of ['Check your inquiry', 'Review inquiry', 'Inquiry sent', 'Send inquiry', 'Edit inquiry', 'Return to homepage', 'Reference number']) {
      expect(main, text).toContain(text)
    }
    for (const text of ['检查询盘', '核对询盘', '询盘已发送', '提交询盘', '返回修改', '返回首页']) expect(zh, text).toContain(text)
    expect(main).not.toMatch(/confirmation is on its way/i)
    expect(zh).not.toContain('确认邮件已发到')
    expect(main).not.toMatch(/INQ-\d/)
  })

  it('询盘流程样式与脚本是同源哈希文件；按钮与输入框点击区不小于 44px', () => {
    const css = en.match(/<link rel="stylesheet" href="\/(assets\/inquiry-flow\.[0-9a-f]+\.css)">/)?.[1]
    const js = en.match(/<script src="\/(assets\/inquiry-flow\.[0-9a-f]+\.js)" defer><\/script>/)?.[1]
    expect(css && plain.files[css]?.content).toMatch(/min-block-size:\s*44px/)
    expect(js && plain.files[js]?.content).toBeTruthy()
    expect(plain.files[js ?? '']?.content).not.toMatch(/https?:\/\//)
  })
})

describe('P1-3 演示站修正', () => {
  const home = fileAt(plain, '/')
  const css = plain.files[home.match(/href="\/(assets\/site\.[0-9a-f]+\.css)"/)?.[1] ?? '']?.content ?? ''

  it('按钮与表单输入框最小点击高度 44px', () => {
    expect(home).toMatch(/<button type="submit" class="btn btn-primary">Send inquiry<\/button>/)
    expect(css).toMatch(/\.btn \{[^}]*min-block-size: 44px/)
    expect(css).toMatch(/\.form-field input, \.form-field textarea \{[^}]*min-block-size: 44px/)
  })

  it('素材缺失时不输出指向 /media 的坏图', () => {
    const missingAssetId = '00000000-0000-4000-8000-000000009999'
    const base = demoInput()
    const pages = base.site.pages.map((p) => {
      if (p.type !== 'HOME') return p
      const doc = JSON.parse(JSON.stringify(p.document))
      doc.locales.en.content[0].props.media = { kind: 'image', image: { assetId: missingAssetId, alt: 'Hero' } }
      return { ...p, document: doc }
    })
    const out = renderer.compileStaticSiteRelease({ ...base, site: { ...base.site, pages } })
    for (const [path, file] of Object.entries(out.files)) {
      if (path.endsWith('.html')) expect(file.content, path).not.toContain(`/media/${missingAssetId}`)
    }
  })

  it('面向买家的标题、表单、回执、正文与版权里不再出现“演示/demo”字样', () => {
    const pages = Object.entries(plain.files).filter(([p]) => p.endsWith('.html'))
    for (const [path, file] of pages) {
      for (const banned of [
        'This is a demo site',
        'Send a test inquiry',
        'Demo Lighting Co.',
        'Demo content. All rights reserved.',
        '演示灯饰公司',
        '这是演示站点',
        '演示内容，保留所有权利',
        '发一条测试询盘',
        '演示站点的联系表单',
        '演示站点（示例内容）',
        '演示内容：商务联系方式只用于回复询盘。',
      ]) {
        expect(file.content, `${path}: ${banned}`).not.toContain(banned)
      }
      expect(file.content.match(/<title>[^<]*<\/title>/)?.[0] ?? '', path).not.toMatch(/demo|演示/i)
      if (path.startsWith('zh-CN/')) {
        const visibleText = file.content
          .replace(/<!--[\s\S]*?-->/g, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
        expect(visibleText, `${path} body`).not.toMatch(/演示|示例内容/)
      }
    }
  })
})
