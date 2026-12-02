// FRZ-09 验收：登录、平台官网、运营台三组新文案在中文与英文里齐全且已翻译。
import { describe, expect, it } from 'vitest'
import { flattenMessages, MESSAGES } from '../src/index.ts'

const zh = flattenMessages(MESSAGES['zh-CN'])
const en = flattenMessages(MESSAGES.en)
const CJK = /[㐀-鿿豈-﫿]/

const REQUIRED: Record<string, readonly string[]> = {
  auth: ['title', 'email', 'code', 'sendCode', 'signIn', 'signOut', 'invalidEmail', 'invalidCode', 'unavailable', 'devCodeNotice'],
  www: ['title', 'tagline'],
  ops: ['title', 'notConnected'],
}

describe('FRZ-09 新增文案命名空间', () => {
  it('FRZ-09 中文与英文的键集合完全一致', () => {
    const zhKeys = Object.keys(zh).sort()
    const enKeys = Object.keys(en).sort()
    expect(
      zhKeys.filter((k) => !enKeys.includes(k)),
      '英文缺这些键',
    ).toEqual([])
    expect(
      enKeys.filter((k) => !zhKeys.includes(k)),
      '英文多出这些键',
    ).toEqual([])
  })

  for (const [ns, keys] of Object.entries(REQUIRED)) {
    it(`FRZ-09 命名空间 ${ns} 存在，且必需键在中英文里都有非空文案`, () => {
      for (const messages of [MESSAGES['zh-CN'], MESSAGES.en]) {
        const value = (messages as Record<string, unknown>)[ns]
        expect(value, `${ns} 应是对象`).toBeTypeOf('object')
        expect(value).not.toBeNull()
      }
      for (const key of keys) {
        const full = `${ns}.${key}`
        expect(zh[full]?.trim(), `zh-CN ${full}`).toBeTruthy()
        expect(en[full]?.trim(), `en ${full}`).toBeTruthy()
      }
    })

    it(`FRZ-09 命名空间 ${ns} 的英文没有中文字符（没有漏译）`, () => {
      const leaked = Object.entries(en)
        .filter(([k, v]) => k.startsWith(`${ns}.`) && CJK.test(v))
        .map(([k]) => k)
      expect(leaked).toEqual([])
    })

    it(`FRZ-09 命名空间 ${ns} 的中文确实是中文（不是照抄英文）`, () => {
      for (const key of keys) {
        const full = `${ns}.${key}`
        // www.title 可能是品牌名，不强制含中文；其余必需键应含中文
        if (full === 'www.title' || full === 'ops.title') continue
        expect(zh[full], `zh-CN ${full}`).toMatch(CJK)
      }
    })
  }

  it('FRZ-09 新命名空间里的占位符在中英文一致', () => {
    const placeholders = (s: string) => (s.match(/\{[a-zA-Z0-9_]+\}/g) ?? []).sort()
    for (const ns of Object.keys(REQUIRED)) {
      for (const key of Object.keys(zh).filter((k) => k.startsWith(`${ns}.`))) {
        expect(placeholders(en[key] ?? ''), key).toEqual(placeholders(zh[key] ?? ''))
      }
    }
  })

  it('FRZ-09 三种登录错误提示彼此不同（用户能分清是邮箱错、验证码错还是当前环境不可登录）', () => {
    for (const flat of [zh, en]) {
      const texts = [flat['auth.invalidEmail'], flat['auth.invalidCode'], flat['auth.unavailable']]
      expect(new Set(texts).size).toBe(3)
    }
  })
})
