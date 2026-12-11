// C5-01 / C1-05: check what the buyer can read in the compiled form, without sending an inquiry.
import { pageDocumentSchema } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

const locales = ['en', 'zh-CN', 'zh-TW'] as const
type Locale = (typeof locales)[number]
const extras = ['company', 'phone', 'country', 'quantity', 'attachment'] as const
const fields = ['name', 'email', 'message', ...extras] as const
const labels = {
  en: [/^Name$/, /^Email$/, /^Message$/, /^Company$/, /^Phone$/, /^Country$/, /^Quantity$/, /^Attachment$/],
  'zh-CN': [/姓名|称呼/, /邮箱|电子邮件/, /留言|消息|询盘|询价/, /公司|企业/, /电话|手机/, /国家|国别/, /数量/, /附件|上传文件/],
  'zh-TW': [/姓名|稱呼/, /信箱|郵箱|電子郵件/, /留言|訊息|消息|詢盤|詢價/, /公司|企業/, /電話|手機/, /國家|國別/, /數量/, /附件|上傳檔案/],
}

function compile(selected: readonly (typeof extras)[number][]) {
  const input = buildDemoCompileInput()
  const pages = input.site.pages.map((page) => {
    const doc = pageDocumentSchema.parse(page.document)
    const cn = doc.locales['zh-CN']
    if (!cn) throw new Error('missing demo page locale')
    doc.locales['zh-TW'] = cn
    if (page.type === 'CONTACT') {
      for (const locale of locales) {
        doc.locales[locale] = {
          root: { props: { title: 'Synthetic contact page' } },
          content: [
            {
              type: 'InquiryForm',
              props: {
                id: 'buyer-inquiry',
                _v: 1,
                title: `Merchant title ${locale}`,
                intro: `Merchant intro ${locale}`,
                extraFields: [...selected],
                submitLabel: `Merchant submit ${locale}`,
                successMessage: `Merchant success ${locale}`,
                consentText: `Merchant consent ${locale}`,
              },
            },
          ],
        }
      }
    }
    return { ...page, document: doc }
  })
  return createStaticSiteRenderer().compileStaticSiteRelease({ ...input, site: { settings: { ...input.site.settings, locales: [...locales] }, pages } }).files
}

const files = compile(extras)
function formAt(locale: Locale, compiled = files) {
  const html = compiled[`${locale === 'en' ? '' : `${locale}/`}contact/index.html`]?.content ?? ''
  const form = html.match(/<form\b([^>]*)>([\s\S]*?)<\/form>/i)
  if (!form?.[1] || !form[2]) throw new Error(`missing ${locale} inquiry form`)
  const controls = [...form[2].matchAll(/<(input|textarea)\b([^>]*)>/gi)].map(([, tag, attrs]) => ({ tag, attrs: attrs ?? '' }))
  const descriptions = [...form[2].matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/gi)]
  return { html, formAttrs: form[1], body: form[2], controls, descriptions }
}
function attr(attrs: string, key: string) {
  return new RegExp(`(?:^|\\s)${key}="([^"]*)"`, 'i').exec(attrs)?.[1]
}

it.each(locales)('associates every chosen field with its visible %s label', (locale) => {
  const { controls, descriptions } = formAt(locale)
  fields.forEach((field, i) => {
    const control = controls.find(({ attrs }) => attr(attrs, 'name') === field)
    const id = control && attr(control.attrs, 'id')
    expect(id).toBeTruthy()
    const associated = descriptions.filter(([, attrs]) => attr(attrs ?? '', 'for') === id)
    expect(associated).toHaveLength(1)
    const label = associated[0]?.[2]?.replace(/<[^>]+>/g, '').trim() ?? ''
    expect.soft(label, field).toMatch(labels[locale][i] as RegExp)
  })
})

it.each(locales)('preserves the merchant copy and wire fields of the %s form', (locale) => {
  const { html, formAttrs, body, controls } = formAt(locale)
  expect(attr(formAttrs, 'action')).toBe('/_api/inquiry')
  expect(attr(formAttrs, 'method')?.toUpperCase()).toBe('POST')
  expect(controls.map(({ attrs }) => attr(attrs, 'name')).sort()).toEqual([...fields, 'consent'].sort())
  for (const [field, type] of [
    ['email', 'email'],
    ['phone', 'tel'],
    ['attachment', 'file'],
    ['consent', 'checkbox'],
  ]) {
    expect(controls.find(({ attrs }) => attr(attrs, 'name') === field)?.attrs).toContain(`type="${type}"`)
  }
  expect(controls.find(({ attrs }) => attr(attrs, 'name') === 'message')?.tag).toBe('textarea')
  for (const prop of ['title', 'intro']) expect(html).toContain(`Merchant ${prop} ${locale}`)
  for (const prop of ['submit', 'consent']) expect(body).toContain(`Merchant ${prop} ${locale}`)
  expect(attr(formAttrs, 'data-success-message')).toBe(`Merchant success ${locale}`)
})

it('does not add optional controls to a form that did not ask for them', () => {
  const { controls } = formAt('zh-TW', compile([]))
  expect(controls.map(({ attrs }) => attr(attrs, 'name')).sort()).toEqual(['consent', 'email', 'message', 'name'])
})
