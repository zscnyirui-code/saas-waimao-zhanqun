// C3-12 / D1-12 (C3-INQUIRY-SETTINGS-PUBLISH):
// 显式 configureInquiryForm 后，双语预览立即生效、已发布旧版保持不动，
// site.compileAndPublish 后 Worker 与预览一致；保留固定必填且未配置租户沿用原模板。
import { randomUUID } from 'node:crypto'
import { buildDemoSiteSpec } from '@platform/renderer/demo-site'
import { type ComponentData, type PageData, pageDocumentSchema } from '@platform/sitespec'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

interface ParsedFormControl {
  readonly tag: 'input' | 'textarea'
  readonly id: string
  readonly name: string
  readonly type: string
  readonly required: boolean
  readonly label: string
}

interface ParsedInquiryForm {
  readonly action: string
  readonly method: string
  readonly successMessage: string
  readonly controls: readonly ParsedFormControl[]
}

function readAttr(openTag: string, attrName: string): string | null {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`\\b${escaped}="([^"]*)"`, 'i').exec(openTag)
  return match ? (match[1] ?? '') : null
}

function hasBooleanAttr(openTag: string, attrName: string): boolean {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`\\b${escaped}(?:\\b|=)`, 'i').test(openTag)
}

function decodeEntities(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function stripTags(raw: string): string {
  return decodeEntities(raw.replace(/<[^>]+>/g, '')).trim()
}

function parseInquiryForm(html: string): ParsedInquiryForm {
  const formMatch = /<form\b([^>]*\bdata-inquiry-form="true"[^>]*)>([\s\S]*?)<\/form>/i.exec(html)
  if (!formMatch) {
    throw new Error('Expected <form data-inquiry-form="true"> in HTML')
  }
  const formAttrs = formMatch[1] ?? ''
  const formBody = formMatch[2] ?? ''

  const labelsByFor = new Map<string, string>()
  for (const labelMatch of formBody.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/gi)) {
    const forId = readAttr(labelMatch[1] ?? '', 'for')
    if (forId) {
      labelsByFor.set(forId, stripTags(labelMatch[2] ?? ''))
    }
  }

  const controls: ParsedFormControl[] = []
  for (const ctrlMatch of formBody.matchAll(/<(input|textarea)\b([^>]*)>/gi)) {
    const tag = (ctrlMatch[1] ?? 'input').toLowerCase() as 'input' | 'textarea'
    const attrs = ctrlMatch[2] ?? ''
    const id = readAttr(attrs, 'id') ?? ''
    const name = readAttr(attrs, 'name') ?? ''
    const type = tag === 'textarea' ? 'textarea' : (readAttr(attrs, 'type') ?? 'text').toLowerCase()
    const required = hasBooleanAttr(attrs, 'required')

    let label = id ? (labelsByFor.get(id) ?? '') : ''
    if (!label && name === 'consent') {
      const wrappedMatch = /<label\b[^>]*>\s*<input\b[^>]*\bname="consent"[^>]*>([\s\S]*?)<\/label>/i.exec(formBody)
      if (wrappedMatch) {
        label = stripTags(wrappedMatch[1] ?? '')
      }
    }

    controls.push({ tag, id, name, type, required, label })
  }

  return {
    action: readAttr(formAttrs, 'action') ?? '',
    method: (readAttr(formAttrs, 'method') ?? '').toLowerCase(),
    successMessage: decodeEntities(readAttr(formAttrs, 'data-success-message') ?? ''),
    controls,
  }
}

function withContactOptionalQuantity(pageData: PageData): PageData {
  return {
    ...pageData,
    content: pageData.content.map((block): ComponentData => {
      if (block.type !== 'InquiryForm') return block
      const props = block.props as Record<string, unknown>
      const existing = Array.isArray(props.extraFields) ? props.extraFields.map(String) : []
      const nextExtra = existing.includes('quantity') ? existing : [...existing, 'quantity']
      return {
        ...block,
        props: {
          ...block.props,
          extraFields: nextExtra,
        },
      }
    }),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('C3-INQUIRY-SETTINGS-PUBLISH 询价表单设置进入双语预览与发布快照', () => {
  it('显式 configureInquiryForm 后双语预览即见、旧版不动，重发后英简首页新增必填 quantity、联系页改必填不重复且提示按语种生效', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('local cluster test must not access external network')
      }),
    )

    let nowMs = Date.parse('2026-12-14T08:00:00.000Z')
    const cluster = createLocalPlatformCluster({ now: () => new Date(nowMs) })
    const { editor, runtime } = cluster

    const ip = '192.0.2.61'
    const otp = await runtime.tenancy.requestLoginOtp({ ip, email: 'owner@northlight-lamps.test' })
    const { tenant, owner } = await runtime.tenancy.registerWithOtp({
      ip,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: 'owner-northlight',
      tenantName: 'Northlight Lamps',
      tenantSlug: 'northlight-lamps',
      idempotencyKey: 'reg-northlight-lamps',
    })
    const ctx = runtime.tenancy.switchTenantContext({
      userId: owner.userId,
      targetTenantId: tenant.id,
      requestId: 'req-c3-inquiry-settings',
    })
    const bearer = randomUUID()
    cluster.registerAdminBearerToken(bearer, { userId: owner.userId, tenantId: tenant.id, locale: 'en' })
    runtime.orchestration.startOrResumeOnboarding(ctx, 'lighting')
    runtime.orchestration.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')

    async function rpc(name: string, input: unknown) {
      const res = await cluster.fetch(
        new Request(`https://admin.platform.local/api/rpc/${name}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
          body: JSON.stringify(input),
        }),
      )
      const body: unknown = await res.json()
      expect(res.status, `${name}: ${JSON.stringify(body)}`).toBe(200)
      expect(body).toMatchObject({ ok: true })
      return body
    }

    const hostname = 'northlight-lamps.sites.neutral-host.test'
    const origin = `https://${hostname}`

    async function getBuyerHtml(pathname: string): Promise<string> {
      const res = await cluster.fetch(new Request(new URL(pathname, origin).href))
      expect(res.status, pathname).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/html')
      return res.text()
    }

    const demoSite = buildDemoSiteSpec()
    editor.seedSiteSettings(ctx, demoSite.settings)

    for (const page of demoSite.pages) {
      const parsed = pageDocumentSchema.parse(page.document).locales
      if (!parsed.en || !parsed['zh-CN']) {
        throw new Error(`Missing bilingual locale fixture on ${page.type}`)
      }
      const enData = page.type === 'CONTACT' ? withContactOptionalQuantity(parsed.en) : parsed.en
      const zhData = page.type === 'CONTACT' ? withContactOptionalQuantity(parsed['zh-CN']) : parsed['zh-CN']

      await rpc('editor.createPage', {
        pageId: page.id,
        pageType: page.type,
        route: page.route,
        locale: 'en',
        sourceMode: 'TEMPLATE',
        initialData: enData,
      })
      const saved = editor.autosaveDraft(ctx, {
        pageId: page.id,
        expectedVersion: 1,
        locale: 'zh-CN',
        pendingData: zhData,
      })
      expect(saved.saved).toBe(true)
    }

    // 1. 未配置 configureInquiryForm 时：预览与首次发布均沿用原模板
    const previewGrant = editor.createPreviewLink(ctx, 7)
    const initialPreview = editor.renderPreviewByToken({ token: previewGrant.token, industry: 'lighting' })

    await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })

    const origSuccessEn = 'Thank you. Your inquiry has been received.'
    const origSuccessZh = '感谢联系，我们已收到您的询盘。'

    for (const source of [
      {
        label: 'initial-preview',
        homeEn: initialPreview.files['index.html']?.content ?? '',
        contactEn: initialPreview.files['contact/index.html']?.content ?? '',
        homeZh: initialPreview.files['zh-CN/index.html']?.content ?? '',
        contactZh: initialPreview.files['zh-CN/contact/index.html']?.content ?? '',
      },
      {
        label: 'initial-worker',
        homeEn: await getBuyerHtml('/'),
        contactEn: await getBuyerHtml('/contact'),
        homeZh: await getBuyerHtml('/zh-CN'),
        contactZh: await getBuyerHtml('/zh-CN/contact'),
      },
    ]) {
      const fHomeEn = parseInquiryForm(source.homeEn)
      const fHomeZh = parseInquiryForm(source.homeZh)
      const fContactEn = parseInquiryForm(source.contactEn)
      const fContactZh = parseInquiryForm(source.contactZh)

      expect(fHomeEn.successMessage, source.label).toBe(origSuccessEn)
      expect(fHomeZh.successMessage, source.label).toBe(origSuccessZh)
      expect(fContactEn.successMessage, source.label).toBe(origSuccessEn)
      expect(fContactZh.successMessage, source.label).toBe(origSuccessZh)

      expect(
        fHomeEn.controls.filter((c) => c.name === 'quantity'),
        source.label,
      ).toHaveLength(0)
      expect(
        fHomeZh.controls.filter((c) => c.name === 'quantity'),
        source.label,
      ).toHaveLength(0)

      expect(
        fContactEn.controls.filter((c) => c.name === 'quantity'),
        source.label,
      ).toEqual([expect.objectContaining({ name: 'quantity', required: false, label: 'Quantity' })])
      expect(
        fContactZh.controls.filter((c) => c.name === 'quantity'),
        source.label,
      ).toEqual([expect.objectContaining({ name: 'quantity', required: false, label: 'Quantity' })])
    }

    // 2. 显式配置询价表单：采购数量必填、双语标签（Requested units／本次采购数量）与双语回执提示
    const nextSuccessEn = 'Inquiry logged. Our lighting engineer will reply within 4 business hours.'
    const nextSuccessZh = '询盘已登记，照明工程师将在 4 个工作小时内回复报价。'
    const configured = editor.configureInquiryForm(ctx, {
      fields: [
        { key: 'name', labelEn: 'Full Name', labelZh: '联系人姓名', required: true },
        { key: 'email', labelEn: 'Work Email', labelZh: '商务邮箱', required: true },
        { key: 'company', labelEn: 'Company', labelZh: '公司名称', required: false },
        { key: 'quantity', labelEn: 'Requested units', labelZh: '本次采购数量', required: true },
        { key: 'message', labelEn: 'Project Requirements', labelZh: '项目需求说明', required: true },
      ],
      postSubmitMessageEn: nextSuccessEn,
      postSubmitMessageZh: nextSuccessZh,
    })
    expect(editor.getInquiryFormSettings(ctx)).toEqual(configured)

    function assertConfiguredForms(bundle: {
      readonly label: string
      readonly homeEn: string
      readonly contactEn: string
      readonly homeZh: string
      readonly contactZh: string
    }) {
      const pages = [
        { key: `${bundle.label}:homeEn`, html: bundle.homeEn, expectedQtyLabel: 'Requested units', expectedSuccess: nextSuccessEn },
        { key: `${bundle.label}:contactEn`, html: bundle.contactEn, expectedQtyLabel: 'Requested units', expectedSuccess: nextSuccessEn },
        { key: `${bundle.label}:homeZh`, html: bundle.homeZh, expectedQtyLabel: '本次采购数量', expectedSuccess: nextSuccessZh },
        { key: `${bundle.label}:contactZh`, html: bundle.contactZh, expectedQtyLabel: '本次采购数量', expectedSuccess: nextSuccessZh },
      ]

      for (const entry of pages) {
        const parsed = parseInquiryForm(entry.html)
        expect(parsed.action, entry.key).toBe('/_api/inquiry')
        expect(parsed.method, entry.key).toBe('post')
        expect(parsed.successMessage, entry.key).toBe(entry.expectedSuccess)

        // 姓名、邮箱、留言、同意均保持必填且唯一
        for (const fixedName of ['name', 'email', 'message', 'consent'] as const) {
          const matches = parsed.controls.filter((c) => c.name === fixedName)
          expect(matches, `${entry.key}:${fixedName}`).toHaveLength(1)
          expect(matches[0]?.required, `${entry.key}:${fixedName}:required`).toBe(true)
        }

        // 首页新增必填 quantity；联系页原可选 quantity 改必填且不重复
        const qtyMatches = parsed.controls.filter((c) => c.name === 'quantity')
        expect(qtyMatches, `${entry.key}:quantity`).toHaveLength(1)
        expect(qtyMatches[0], `${entry.key}:quantity:detail`).toMatchObject({
          name: 'quantity',
          required: true,
          label: entry.expectedQtyLabel,
        })
      }
    }

    // 预览即见
    const updatedPreview = editor.renderPreviewByToken({ token: previewGrant.token, industry: 'lighting' })
    assertConfiguredForms({
      label: 'configured-preview',
      homeEn: updatedPreview.files['index.html']?.content ?? '',
      contactEn: updatedPreview.files['contact/index.html']?.content ?? '',
      homeZh: updatedPreview.files['zh-CN/index.html']?.content ?? '',
      contactZh: updatedPreview.files['zh-CN/contact/index.html']?.content ?? '',
    })

    // 重发前线上旧版保持不动
    const staleHomeEn = parseInquiryForm(await getBuyerHtml('/'))
    const staleContactEn = parseInquiryForm(await getBuyerHtml('/contact'))
    const staleHomeZh = parseInquiryForm(await getBuyerHtml('/zh-CN'))
    const staleContactZh = parseInquiryForm(await getBuyerHtml('/zh-CN/contact'))

    expect(staleHomeEn.controls.filter((c) => c.name === 'quantity')).toHaveLength(0)
    expect(staleHomeZh.controls.filter((c) => c.name === 'quantity')).toHaveLength(0)
    expect(staleContactEn.controls.filter((c) => c.name === 'quantity')[0]?.required).toBe(false)
    expect(staleContactZh.controls.filter((c) => c.name === 'quantity')[0]?.required).toBe(false)
    expect(staleHomeEn.successMessage).toBe(origSuccessEn)
    expect(staleHomeZh.successMessage).toBe(origSuccessZh)

    // 3. 显式重发后 Worker 四份页面与新预览完全一致
    nowMs += 60_000
    await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })

    assertConfiguredForms({
      label: 'republished-worker',
      homeEn: await getBuyerHtml('/'),
      contactEn: await getBuyerHtml('/contact'),
      homeZh: await getBuyerHtml('/zh-CN'),
      contactZh: await getBuyerHtml('/zh-CN/contact'),
    })
  })

  it('固定必填字段（name/email/message/consent）不可被配置削弱，且未调用 configureInquiryForm 的其他租户沿用原模板', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('local cluster test must not access external network')
      }),
    )

    const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-14T09:00:00.000Z') })
    const { editor, runtime } = cluster

    async function setupMerchant(slug: string, ip: string) {
      const otp = await runtime.tenancy.requestLoginOtp({ ip, email: `${slug}@merchant.test` })
      const { tenant, owner } = await runtime.tenancy.registerWithOtp({
        ip,
        challengeId: otp.challengeId,
        code: otp.codeForLocalDevOnly ?? '',
        userId: `user-${slug}`,
        tenantName: slug,
        tenantSlug: slug,
        idempotencyKey: `reg-${slug}`,
      })
      const ctx = runtime.tenancy.switchTenantContext({
        userId: owner.userId,
        targetTenantId: tenant.id,
        requestId: `req-${slug}`,
      })
      const token = randomUUID()
      cluster.registerAdminBearerToken(token, { userId: owner.userId, tenantId: tenant.id, locale: 'en' })
      runtime.orchestration.startOrResumeOnboarding(ctx, 'lighting')
      runtime.orchestration.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')

      const site = buildDemoSiteSpec()
      editor.seedSiteSettings(ctx, site.settings)
      for (const page of site.pages) {
        const locales = pageDocumentSchema.parse(page.document).locales
        if (!locales.en || !locales['zh-CN']) throw new Error('missing demo locales')
        await cluster.fetch(
          new Request('https://admin.platform.local/api/rpc/editor.createPage', {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: JSON.stringify({
              pageId: page.id,
              pageType: page.type,
              route: page.route,
              locale: 'en',
              sourceMode: 'TEMPLATE',
              initialData: locales.en,
            }),
          }),
        )
        editor.autosaveDraft(ctx, { pageId: page.id, expectedVersion: 1, locale: 'zh-CN', pendingData: locales['zh-CN'] })
      }

      return { ctx, token, host: `${slug}.sites.neutral-host.test` }
    }

    const merchantA = await setupMerchant('alpha-lighting', '192.0.2.71')
    const merchantB = await setupMerchant('beta-lighting', '192.0.2.72')

    // 租户 A 传入尝试把 name/email 设为非必填、漏传 message、甚至夹带 consent 的配置
    editor.configureInquiryForm(merchantA.ctx, {
      fields: [
        { key: 'name', labelEn: 'Buyer Name', labelZh: '买家姓名', required: false },
        { key: 'email', labelEn: 'Buyer Email', labelZh: '买家邮箱', required: false },
        { key: 'consent', labelEn: 'Consent', labelZh: '同意', required: false },
        { key: 'quantity', labelEn: 'Requested units', labelZh: '本次采购数量', required: true },
      ],
      postSubmitMessageEn: 'Custom EN receipt.',
      postSubmitMessageZh: '自定义中文回执。',
    })

    for (const m of [merchantA, merchantB]) {
      const pubRes = await cluster.fetch(
        new Request('https://admin.platform.local/api/rpc/site.compileAndPublish', {
          method: 'POST',
          headers: { authorization: `Bearer ${m.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ domainHostname: m.host, industry: 'lighting' }),
        }),
      )
      expect(pubRes.status).toBe(200)
    }

    const htmlA = await (await cluster.fetch(new Request(`https://${merchantA.host}/`))).text()
    const formA = parseInquiryForm(htmlA)
    for (const fixed of ['name', 'email', 'message', 'consent'] as const) {
      const matches = formA.controls.filter((c) => c.name === fixed)
      expect(matches, `tenantA:${fixed}`).toHaveLength(1)
      expect(matches[0]?.required, `tenantA:${fixed}:required`).toBe(true)
    }
    expect(formA.controls.filter((c) => c.name === 'quantity')).toEqual([
      expect.objectContaining({ name: 'quantity', required: true, label: 'Requested units' }),
    ])

    // 租户 B 从未调用 configureInquiryForm，不受租户 A 污染，完全沿用原模板
    const htmlB = await (await cluster.fetch(new Request(`https://${merchantB.host}/`))).text()
    const formB = parseInquiryForm(htmlB)
    expect(formB.controls.filter((c) => c.name === 'quantity')).toHaveLength(0)
    expect(formB.successMessage).toBe('Thank you. Your inquiry has been received.')
  })
})
