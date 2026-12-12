import { describe, expect, it, vi } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

function glossary() {
  const service = createCatalogFactsService({ audit: { record: async () => {} } })
  service.upsertGlossaryTerm({ tenantId: 'shop-a', termKey: 'AX-1', lockedDoNotTranslate: true, translations: {}, sourceFactId: null })
  service.upsertGlossaryTerm({ tenantId: 'shop-a', termKey: '面板灯', lockedDoNotTranslate: false, translations: { en: 'panel light' }, sourceFactId: null })
  service.upsertGlossaryTerm({ tenantId: 'shop-b', termKey: '面板灯', lockedDoNotTranslate: false, translations: { en: 'private term' }, sourceFactId: null })
  return service
}

describe('B7-03 · 对当前段落强制术语；最多重写一次', () => {
  it('占位符还原或直接写出准确译名，都不调用重写；不索要未在原文命中的词', async () => {
    const locked = glossary().applyGlossaryLocks('shop-a', 'en-GB', '面板灯')
    const rewrite = vi.fn(async () => 'unused')
    for (const draft of [locked.protectedText, 'panel light']) {
      expect(await locked.restoreWithOneRewrite(draft, rewrite)).toEqual({ text: 'panel light', status: 'ok', missingTerms: [], rewritten: false })
    }
    expect(rewrite).not.toHaveBeenCalled()
  })

  it('仅向重写器传递当前草稿和缺失的准确术语，不重复、不跨租户；重写成功后返回新草稿', async () => {
    const locked = glossary().applyGlossaryLocks('shop-a', 'en', 'AX-1 面板灯；面板灯')
    const rewrite = vi.fn(async () => 'AX-1 panel light')
    expect(await locked.restoreWithOneRewrite('AX-1 panel lighting', rewrite)).toEqual({
      text: 'AX-1 panel light',
      status: 'ok',
      missingTerms: [],
      rewritten: true,
    })
    expect(rewrite).toHaveBeenCalledExactlyOnceWith('AX-1 panel lighting', ['panel light'])
  })

  it('重写丢掉原来达标的品牌名时也标记人工复核，不做第二次重写', async () => {
    const locked = glossary().applyGlossaryLocks('shop-a', 'en', 'AX-1 面板灯')
    const rewrite = vi.fn(async () => 'ax-1 or AX-10 panel light')
    expect(await locked.restoreWithOneRewrite('AX-1 lamp', rewrite)).toEqual({
      text: 'ax-1 or AX-10 panel light',
      status: 'needs_review',
      missingTerms: ['AX-1'],
      rewritten: true,
    })
    expect(rewrite).toHaveBeenCalledExactlyOnceWith('AX-1 lamp', ['panel light'])
  })

  it('原文已有的短占位符不能伪装成命中；兼容旧客户端回传的无冲突短占位符', async () => {
    const service = glossary()
    const rewrite = vi.fn(async (draft: string) => draft)
    const literal = service.applyGlossaryLocks('shop-a', 'en', '__GLOSSARY_0__ AX-1')
    expect(literal.restore(literal.protectedText)).toBe('__GLOSSARY_0__ AX-1')
    expect(await literal.restoreWithOneRewrite('__GLOSSARY_0__', rewrite)).toMatchObject({
      text: '__GLOSSARY_0__',
      status: 'needs_review',
      missingTerms: ['AX-1'],
    })
    const normal = service.applyGlossaryLocks('shop-a', 'en', 'AX-1')
    expect(await normal.restoreWithOneRewrite('__GLOSSARY_0__', rewrite)).toMatchObject({ text: 'AX-1', status: 'ok', rewritten: false })
  })

  it('没有适用的语言或租户术语时原样返回；重写服务出错不伪造结果或重复请求', async () => {
    const service = glossary()
    const rewrite = vi.fn(async () => {
      throw new Error('rewrite unavailable')
    })
    for (const [tenant, locale] of [
      ['shop-b', 'de'],
      ['shop-c', 'en'],
    ] as const) {
      expect((await service.applyGlossaryLocks(tenant, locale, '面板灯').restoreWithOneRewrite('other', rewrite)).text).toBe('other')
    }
    expect(rewrite).not.toHaveBeenCalled()
    await expect(service.applyGlossaryLocks('shop-a', 'en', '面板灯').restoreWithOneRewrite('lamp', rewrite)).rejects.toThrow('rewrite unavailable')
    expect(rewrite).toHaveBeenCalledOnce()
  })
})
