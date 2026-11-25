// “后台文案中文和英文齐全”是每个模块完成标准里的一条：这里用测试守住，缺一个键就失败。
import { ERROR_CODES, ROLES } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { ENABLED_ADMIN_LOCALES, flattenMessages, MESSAGES, negotiateAdminLocale } from '../src/index.ts'

const flat = Object.fromEntries(ENABLED_ADMIN_LOCALES.map((l) => [l, flattenMessages(MESSAGES[l])])) as Record<string, Record<string, string>>
const keysOf = (l: string) => Object.keys(flat[l] ?? {}).sort()

describe('文案', () => {
  it('每种语言的键完全一致', () => {
    const base = keysOf('zh-CN')
    expect(base.length).toBeGreaterThan(50)
    for (const l of ENABLED_ADMIN_LOCALES) {
      const keys = keysOf(l)
      expect(base.filter((k) => !keys.includes(k)), `${l} 缺这些键`).toEqual([])
      expect(keys.filter((k) => !base.includes(k)), `${l} 多出这些键`).toEqual([])
    }
  })

  it('没有空文案，也没有忘了翻译、照抄中文的英文', () => {
    for (const l of ENABLED_ADMIN_LOCALES) {
      const empty = Object.entries(flat[l] ?? {}).filter(([, v]) => v.trim() === '').map(([k]) => k)
      expect(empty, `${l} 有空文案`).toEqual([])
    }
    // 语言名本身在各语言里写法一样（“简体中文”“English”），不算漏译
    const untranslated = Object.entries(flat.en ?? {}).filter(([k, v]) => !k.startsWith('locale.') && /[一-鿿]/.test(v)).map(([k]) => k)
    expect(untranslated, '英文文案里还有中文').toEqual([])
  })

  it('占位符在各语言里一致', () => {
    const placeholders = (s: string) => (s.match(/\{[a-zA-Z0-9_]+\}/g) ?? []).sort()
    for (const key of keysOf('zh-CN')) {
      for (const l of ENABLED_ADMIN_LOCALES) expect(placeholders(flat[l]?.[key] ?? ''), `${l} ${key}`).toEqual(placeholders(flat['zh-CN']?.[key] ?? ''))
    }
  })

  it('每个错误码、每个角色都有文案', () => {
    for (const l of ENABLED_ADMIN_LOCALES) {
      for (const code of Object.keys(ERROR_CODES)) expect(flat[l]?.[`errors.${code}`], `${l} errors.${code}`).toBeTruthy()
      for (const role of ROLES) expect(flat[l]?.[`roles.${role}`], `${l} roles.${role}`).toBeTruthy()
    }
  })
})

describe('语言协商', () => {
  it('自己选过的优先', () => {
    expect(negotiateAdminLocale('en', 'zh-CN,zh;q=0.9')).toBe('en')
    expect(negotiateAdminLocale('zh-CN', 'en-US')).toBe('zh-CN')
  })
  it('没选过就看浏览器偏好，按权重', () => {
    expect(negotiateAdminLocale(null, 'en-US,en;q=0.9,zh-CN;q=0.8')).toBe('en')
    expect(negotiateAdminLocale(undefined, 'fr;q=0.9,zh;q=0.8,en;q=0.7')).toBe('zh-CN')
    expect(negotiateAdminLocale(null, 'zh-TW')).toBe('zh-CN')
  })
  it('都不认识就用简体中文；选了还没开放的语言也不认', () => {
    expect(negotiateAdminLocale(null, 'ja,ko;q=0.5')).toBe('zh-CN')
    expect(negotiateAdminLocale(null, null)).toBe('zh-CN')
    expect(negotiateAdminLocale('vi', 'en')).toBe('en')
    expect(negotiateAdminLocale('<script>', '')).toBe('zh-CN')
  })
})
