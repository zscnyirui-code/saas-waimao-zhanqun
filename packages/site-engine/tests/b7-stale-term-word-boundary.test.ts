import { createDomainHealthAndBatchPatchSuite } from '@platform/site-engine'
import { CORE_BLOCKS, createRegistry } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'

const engine = createDomainHealthAndBatchPatchSuite({ blockRegistry: createRegistry(CORE_BLOCKS) })

function scan(locale: string, previousTranslation: string, updatedTranslation: string, text: string) {
  const otherLocale = locale === 'zh-CN' ? 'en' : 'zh-CN'
  return engine.scanStaleGlossaryUsagesAcrossContent({
    locale,
    previousTranslation,
    updatedTranslation,
    publishedPages: [{ pageId: 'spec-sheet', route: '/spec-sheet', renderedTextByLocale: { [locale]: text, [otherLocale]: previousTranslation } }],
    socialPosts: [
      { postId: 'localized-post', locale, captionText: text },
      { postId: 'other-post', locale: otherLocale, captionText: previousTranslation },
    ],
  })
}

const none = { affectedPages: [], affectedSocialPostIds: [] }
const expected = (occurrences: number) => ({
  affectedPages: [{ pageId: 'spec-sheet', route: '/spec-sheet', occurrences }],
  affectedSocialPostIds: ['localized-post'],
})

describe('B7-05 · 英文旧译法按词界检测', () => {
  it('仅有普通英文词内子串或编号前后缀时，不报告页面和帖子', () => {
    expect(scan('en', 'lamp', 'fixture', 'clamp / lampshade / lamp2 / main_lamp / lamp_body')).toEqual(none)
  })

  it('区域英文中仅数独立词，保留大小写与标点语义', () => {
    expect(scan('en-US', 'lamp', 'fixture', 'clamp / lampshade / Lamp / (LAMP)')).toEqual(expected(2))
    expect(scan('en', 'AX.1', 'AX.2', 'AXx1 / AX.10 / old_AX.1 / (AX.1)')).toEqual(expected(1))
  })

  it('已替换的长译名和仅大小写变更仍沿用现有抵扣规则', () => {
    expect(scan('en', 'lamp', 'LED lamp', 'LED lamp; standalone lamp; LAMPSHADE.')).toEqual(expected(1))
    expect(scan('en', 'lamp', 'LED lamp', 'coLED lamp; LED lamp')).toEqual(expected(1))
    expect(scan('en', 'acme', 'ACME', 'Acme / ACME / acme / XAcme / ACME2')).toEqual(expected(2))
  })

  it('中文以连续文本匹配，不套用英文词界', () => {
    expect(scan('zh-CN', '灯', '光源', '旧灯固件 / 灯具')).toEqual(expected(2))
  })
})
