import { describe, expect, it } from 'vitest'
import { negotiateAdminLocale } from '../src/index.ts'

// J2-03：浏览器权重超过 1 的项应丢弃，不可截成 1 或使整条请求头失效。
describe('后台语言：只在现有候选中按有效质量值协商', () => {
  it.each([
    ['en;q=2, zh-CN;q=0.2', 'zh-CN'],
    ['zh-CN \t;\tQ=1.001, en-US;q=0.001', 'en'],
    ['en;q=1.001', 'zh-CN'],
    ['en;q=2, zh-CN;q=1.001', 'zh-CN'],
    ['zh-CN;q=0, en;q=2', 'zh-CN'],
  ])('忽略越界项，其余候选为空则回退：%s', (header, expected) => {
    expect(negotiateAdminLocale(null, header)).toBe(expected)
  })

  it.each([
    ['zh-CN;q=0.999, en ; Q=1.000', 'en'],
    ['en-US;q=0.9, zh-CN;q=1', 'zh-CN'],
    ['en-US, zh-CN;q=1.000', 'en'],
    ['zh-CN;q=0.8, en;q=0.800', 'zh-CN'],
    ['en;q=0.8, zh-CN;q=0.800', 'en'],
    ['zh-TW;q=0, en;q=0.001', 'en'],
    ['vi, fr;q=1', 'zh-CN'],
  ])('保留合法权重、同权原序和已有语言回退：%s', (header, expected) => {
    expect(negotiateAdminLocale(undefined, header)).toBe(expected)
  })

  it('已启用的显式选择优先，未启用的选择不应跳过浏览器协商', () => {
    expect(negotiateAdminLocale('en', 'zh-CN;q=1, en;q=2')).toBe('en')
    expect(negotiateAdminLocale('zh-CN', 'en;q=1, zh-CN;q=0')).toBe('zh-CN')
    expect(negotiateAdminLocale('vi', 'zh-CN;q=1.001, en;q=0.5')).toBe('en')
  })
})
