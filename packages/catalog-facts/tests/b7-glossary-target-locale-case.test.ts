import { describe, expect, it, vi } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

function fixture() {
  const svc = createCatalogFactsService({ audit: { record: async () => {} } })
  svc.upsertGlossaryTerm({
    tenantId: 'shop-a',
    termKey: 'paint',
    translations: { zh: '通用译名', 'zh-TW': '臺灣漆', en: 'coating' },
    lockedDoNotTranslate: false,
    sourceFactId: null,
  })
  svc.upsertGlossaryTerm({ tenantId: 'shop-a', termKey: 'AX-1', translations: { fr: 'unused' }, lockedDoNotTranslate: true, sourceFactId: null })
  return svc
}

describe('B7-03 · 目标语言标签的大小写不改变术语锁', () => {
  it.each(['zh-TW', 'zh-tw', 'ZH-TW'])('%s 优先使用完整标签的标准译名，而不是通用译名', async (locale) => {
    const lock = fixture().applyGlossaryLocks('shop-a', locale, 'paint')
    expect(lock.restore(lock.protectedText)).toBe('臺灣漆')
    const rewrite = vi.fn(async () => '臺灣漆')
    expect(await lock.restoreWithOneRewrite('通用译名', rewrite)).toEqual({ text: '臺灣漆', missingTerms: [], status: 'ok', rewritten: true })
    expect(rewrite).toHaveBeenCalledExactlyOnceWith('通用译名', ['臺灣漆'])
  })

  it.each(['en-GB', 'EN-GB'])('%s 没有完整译名则按原有规则回退到基础语言', async (locale) => {
    const lock = fixture().applyGlossaryLocks('shop-a', locale, 'paint')
    expect(lock.restore(lock.protectedText)).toBe('coating')
    const rewrite = vi.fn(async () => 'unused')
    expect(await lock.restoreWithOneRewrite('coating', rewrite)).toEqual({ text: 'coating', missingTerms: [], status: 'ok', rewritten: false })
    expect(rewrite).not.toHaveBeenCalled()
  })

  it('未配置的语言不借用其他语言的标准译名', async () => {
    const lock = fixture().applyGlossaryLocks('shop-a', 'fr-CA', 'paint')
    expect(lock.protectedText).toBe('paint')
    const rewrite = vi.fn(async () => 'unused')
    expect(await lock.restoreWithOneRewrite('peinture', rewrite)).toEqual({ text: 'peinture', missingTerms: [], status: 'ok', rewritten: false })
    expect(rewrite).not.toHaveBeenCalled()
  })

  it('禁译词在任意目标标签下仍保持原词', async () => {
    const lock = fixture().applyGlossaryLocks('shop-a', 'FR-CA', 'AX-1')
    expect(lock.protectedText).not.toBe('AX-1')
    expect(lock.restore(lock.protectedText)).toBe('AX-1')
    const rewrite = vi.fn(async () => 'AX-1')
    expect(await lock.restoreWithOneRewrite('different', rewrite)).toEqual({ text: 'AX-1', missingTerms: [], status: 'ok', rewritten: true })
    expect(rewrite).toHaveBeenCalledExactlyOnceWith('different', ['AX-1'])
  })
})
