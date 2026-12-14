// B4-07/12/13 × B7-01/02/03：商户逐语采纳译名、显式留版，规格书读的是当时的商品文案。
// 仅进程内 PIM 和中英 HTML；不自动翻译、生成 PDF 或发布。繁中从商品历史回读。
import { expect, it, vi } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type LocalizedProductCopy } from '../src/index.ts'

const tenantId = 'fixture-lighting'
const modelCode = 'Lp-007'
const enabledLocales = ['zh-CN', 'en', 'zh-TW'] as const
type Locale = (typeof enabledLocales)[number]
const original = { 'zh-CN': 'Lp-007 面板灯', en: 'Lp-007 panel light', 'zh-TW': 'Lp-007 面板燈' }
const revised = { 'zh-CN': 'Lp-007 嵌入式面板灯', en: 'Lp-007 recessed panel luminaire', 'zh-TW': 'Lp-007 嵌入式平板燈' }

function copy(locale: Locale, title: string): LocalizedProductCopy {
  const category = { 'zh-CN': '室内照明', en: 'Indoor lighting', 'zh-TW': '室內照明' }[locale]
  return { title, descriptionBody: category + ' · ' + title, bulletPoints: [category] }
}

it('主语言改名后，按英、繁顺序确认长术语，各语种只在采纳后更新，旧版快照不变', async () => {
  const audit = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date('2026-12-14T12:00:00Z') })
  const { id: productId } = catalogFacts.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants: [{ sku: 'Lp-007-W', attributes: {} }] })
  catalogFacts.upsertGlossaryTerm({ tenantId, termKey: modelCode, lockedDoNotTranslate: true, translations: {}, sourceFactId: null })
  // 故意先录入短词，两个译名都与长词不同，不能把短词替换后残留的前缀当成合格标题。
  catalogFacts.upsertGlossaryTerm({
    tenantId,
    termKey: '面板灯',
    lockedDoNotTranslate: false,
    translations: { en: 'panel light', 'zh-TW': '面板燈' },
    sourceFactId: null,
  })
  catalogFacts.upsertGlossaryTerm({
    tenantId,
    termKey: '嵌入式面板灯',
    lockedDoNotTranslate: false,
    translations: { en: 'recessed panel luminaire', 'zh-TW': '嵌入式平板燈' },
    sourceFactId: null,
  })

  const save = (locale: Locale, title: string) =>
    studio.upsertProductLocalizedCopy({ tenantId, productId, locale, primaryLocale: 'zh-CN', enabledLocales, copy: copy(locale, title) }).staleLocales
  const versions = () => studio.listProductVersions(tenantId, productId)
  function sheet(locale: 'zh-CN' | 'en', title: string) {
    const { html } = studio.generateProductDatasheetHtml({
      tenantId,
      productId,
      locale,
      today: '2026-12-14',
      confirmedFacts: [],
      verificationUrl: 'https://catalog.example.invalid/verify/' + productId,
    })
    expect(html).toContain('<html lang="' + locale + '">')
    expect([...html.matchAll(/<h1>([^<]*)<\/h1>/g)].map((match) => match[1])).toEqual([title])
    expect(html).toContain('<p>Model: Lp-007</p>')
    expect(html).toContain('<p>' + copy(locale, title).descriptionBody + '</p>')
    expect(html).not.toContain('__GLOSSARY_')
    return html
  }
  function checkpoint(version: number, names: Record<Locale, string>, pending: Locale[]) {
    const snap = studio.saveProductVersionSnapshot(tenantId, 'fixture-editor', productId)
    expect(snap.version).toBe(version)
    expect(snap.product).toMatchObject({ id: productId, modelCode, variants: [{ sku: 'Lp-007-W' }] })
    expect([...snap.staleLocales].sort()).toEqual([...pending].sort())
    expect(snap.localizedCopy).toStrictEqual(Object.fromEntries(enabledLocales.map((locale) => [locale, copy(locale, names[locale])])))
    const pages = { cn: sheet('zh-CN', names['zh-CN']), en: sheet('en', names.en) }
    return { snapshot: structuredClone(snap), pages }
  }

  for (const locale of enabledLocales) expect(save(locale, original[locale])).toEqual([])
  const first = checkpoint(1, original, [])
  expect([...save('zh-CN', revised['zh-CN'])].sort()).toEqual(['en', 'zh-TW'])
  const changed = checkpoint(2, { ...original, 'zh-CN': revised['zh-CN'] }, ['en', 'zh-TW'])
  expect(changed.pages.en).toBe(first.pages.en)

  const rewrite = vi.fn(async () => {
    throw new Error('整段均已在型号与标准词范围内')
  })
  async function suggestion(locale: 'en' | 'zh-TW') {
    const source = versions().at(-1)?.localizedCopy['zh-CN']?.title
    if (!source) throw new Error('缺少中文品名')
    const locks = catalogFacts.applyGlossaryLocks(tenantId, locale, source)
    expect(locks.protectedText).not.toMatch(/Lp-007|嵌入式|面板灯/)
    const accepted = await locks.restoreWithOneRewrite(locks.protectedText, rewrite)
    expect(accepted).toEqual({ status: 'ok', text: revised[locale], rewritten: false, missingTerms: [] })
    return accepted.text
  }
  const en = await suggestion('en')
  const tw = await suggestion('zh-TW')
  // 候选文案不等于保存：准备好两份译名时，企业英文规格书仍沿用旧文案。
  expect(sheet('en', original.en)).toBe(first.pages.en)
  expect(save('en', en)).toEqual(['zh-TW'])
  const english = checkpoint(3, { ...revised, 'zh-TW': original['zh-TW'] }, ['zh-TW'])
  expect(english.pages.cn).toBe(changed.pages.cn)
  expect(save('zh-TW', tw)).toEqual([])
  const all = checkpoint(4, revised, [])
  expect(all.pages).toEqual(english.pages)
  expect(versions()).toStrictEqual([first.snapshot, changed.snapshot, english.snapshot, all.snapshot])
  expect(rewrite).not.toHaveBeenCalled()
})
