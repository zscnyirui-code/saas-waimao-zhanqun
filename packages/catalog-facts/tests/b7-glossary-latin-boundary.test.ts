import { describe, expect, it, vi } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

function glossary(termKey: string, standard?: string) {
  const service = createCatalogFactsService({ audit: { record: async () => {} } })
  service.upsertGlossaryTerm({
    tenantId: 'shop',
    termKey,
    lockedDoNotTranslate: standard === undefined,
    translations: standard === undefined ? {} : { fr: standard },
    sourceFactId: null,
  })
  return (source: string) => service.applyGlossaryLocks('shop', 'fr', source)
}

describe('B7-01/02/03 · 拉丁术语在词边界才算命中', () => {
  it('标准词以重音字母结尾时不截断更长的原词；独立词可忽略大小写', () => {
    const lock = glossary('café', 'bistrot')('cafétéria; (CAFÉ).')
    expect(lock.restore(lock.protectedText)).toBe('cafétéria; (bistrot).')
  })

  it('原词左右紧邻重音字母时都不是边界，标点仍是边界', () => {
    const lock = glossary('LED', 'DEL')('préLED, LEDécran, [LED].')
    expect(lock.restore(lock.protectedText)).toBe('préLED, LEDécran, [DEL].')
  })

  it('译后不能以较长词中的标准译名冒充准确命中；只重写一次', async () => {
    const lock = glossary('咖啡', 'café')('浓咖啡豆')
    const rewrite = vi.fn(async () => 'Un café.')
    expect(await lock.restoreWithOneRewrite('Une cafétéria.', rewrite)).toEqual({ text: 'Un café.', status: 'ok', missingTerms: [], rewritten: true })
    expect(rewrite).toHaveBeenCalledExactlyOnceWith('Une cafétéria.', ['café'])
  })

  it('未分词的中文仍可匹配；准确品牌在汉字间保留大小写', () => {
    const chinese = glossary('面板灯', 'luminaire')('选购面板灯系列')
    expect(chinese.restore(chinese.protectedText)).toBe('选购luminaire系列')
    const brand = glossary('ÉcoLux')('新ÉcoLux款、écolux款')
    expect(brand.protectedText).not.toContain('ÉcoLux')
    expect(brand.protectedText).toContain('écolux')
    expect(brand.restore(brand.protectedText)).toBe('新ÉcoLux款、écolux款')
  })
})
