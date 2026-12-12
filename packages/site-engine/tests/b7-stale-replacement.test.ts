import { CORE_BLOCKS, createRegistry } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { createDomainHealthAndBatchPatchSuite } from '../src/index.ts'

const suite = createDomainHealthAndBatchPatchSuite({ blockRegistry: createRegistry(CORE_BLOCKS) })

function scan(previousTranslation: string, updatedTranslation: string, text: string) {
  return suite.scanStaleGlossaryUsagesAcrossContent({
    previousTranslation,
    updatedTranslation,
    locale: 'en',
    publishedPages: [{ pageId: 'landing', route: '/', renderedTextByLocale: { en: text, de: previousTranslation } }],
    socialPosts: [
      { postId: 'localized', locale: 'en', captionText: text },
      { postId: 'other-locale', locale: 'de', captionText: previousTranslation },
    ],
  })
}

describe('B7-05 · 术语变更反查只报告还在用旧译文的位置', () => {
  it('新译文包含一个或多个旧译文时不误报，已经更新的页面和帖子均不再提示', () => {
    expect(scan('lamp', 'LED lamp', 'LED lamp; LED LAMP.')).toEqual({ affectedPages: [], affectedSocialPostIds: [] })
    expect(scan('lamp', 'lamp + lamp', 'Lamp; lamp + lamp; LAMP.')).toEqual({
      affectedPages: [{ pageId: 'landing', route: '/', occurrences: 2 }],
      affectedSocialPostIds: ['localized'],
    })
  })

  it('相同译文无需更新；只改大小写时精确区分已经修正的写法', () => {
    expect(scan(' LED ', 'LED', 'LED')).toEqual({ affectedPages: [], affectedSocialPostIds: [] })
    expect(scan('acme', 'ACME', 'acme / ACME / Acme')).toEqual({
      affectedPages: [{ pageId: 'landing', route: '/', occurrences: 2 }],
      affectedSocialPostIds: ['localized'],
    })
  })

  it('新译文较短时不能遮掉仍含整段旧译文的位置；点号等标点按字面匹配', () => {
    expect(scan('AX.1 Pro', 'AX.1', 'AX.1 Pro vs AXx1 Pro vs AX.1')).toEqual({
      affectedPages: [{ pageId: 'landing', route: '/', occurrences: 1 }],
      affectedSocialPostIds: ['localized'],
    })
  })
})
