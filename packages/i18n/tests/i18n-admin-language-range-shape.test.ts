import { describe, expect, it } from 'vitest'
import { negotiateAdminLocale } from '../src/index.ts'

// R-014: filter malformed basic ranges before language lookup, not after truncating a range.
// This is a shape check, not a registry of valid regions, scripts or variants.
describe('后台语言：先筛选完整的语言范围，再按偏好查找', () => {
  it.each([
    ['en--US, zh-CN;q=0.4', 'zh-CN'],
    ['zh-, en-US;q=0.001', 'en'],
    ['en-abcdefghi, zh-Hans;q=0.9', 'zh-CN'],
    ['zh-汉, en;q=0.5', 'en'],
    ['zh-Hans--CN ; Q=1, en-GB;q=0.6', 'en'],
    ['en-US_, zh-CN;q=0.1', 'zh-CN'],
    ['en-, *', 'zh-CN'],
  ])('不把缺段或非法子段缩成可用语言：%s', (header, expected) => {
    expect(negotiateAdminLocale(null, header)).toBe(expected)
  })

  it.each([
    ['EN-Latn-US, zh-CN;q=0.8', 'en'],
    ['zh-Hant-HK, en;q=0.7', 'zh-CN'],
    ['en-abc12345;q=0.5, zh-CN;q=0.5', 'en'],
    ['zh-SG;q=0.5, en-US;q=0.5', 'zh-CN'],
    ['*, en-001;q=0.001', 'en'],
    ['zh-Hans;q=1.001, en-US;q=0.5', 'en'],
    ['en-US;q=0, zh-CN;q=0.4', 'zh-CN'],
    ['fr-FR, *', 'zh-CN'],
  ])('保留合法标签、同权原序、权重边界与通配符回退：%s', (header, expected) => {
    expect(negotiateAdminLocale(undefined, header)).toBe(expected)
  })

  it('仅已开放的个人设置优先于浏览器偏好', () => {
    expect(negotiateAdminLocale('en', 'zh-CN, en-')).toBe('en')
    expect(negotiateAdminLocale('zh-CN', 'en-US, zh-')).toBe('zh-CN')
    expect(negotiateAdminLocale('vi', 'fr-FR, en-US;q=0.1')).toBe('en')
  })
})
