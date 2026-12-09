import { describe, expect, it } from 'vitest'
import { flattenMessages, MESSAGES } from '../src/index.ts'

const units = ['TOKEN', 'IMAGE', 'VIDEO_SECOND', 'COUNT'] as const
const samples = {
  en: {
    check: 'Pass',
    gate: 'Passed',
    quantities: ['{n} tokens', '{n} images', '{n} s', '{n} calls'],
    rates: ['Per 1M tokens', 'Per image', 'Per second', 'Per call'],
  },
  'zh-CN': {
    check: '通过',
    gate: '通过',
    quantities: ['{n} token', '{n} 张', '{n} 秒', '{n} 次'],
    rates: ['每百万 token', '每张', '每秒', '每次'],
  },
} as const

describe('商户界面状态与计费单位的显示文案', () => {
  for (const locale of ['en', 'zh-CN'] as const) {
    const flat = flattenMessages(MESSAGES[locale])
    const expected = samples[locale]

    it(`${locale} 报价检查与营销门禁的状态保持原文`, () => {
      expect(flat['quotes.checkPassed']).toBe(expected.check)
      expect(flat['marketing.gatePassed']).toBe(expected.gate)
    })

    it.each(units)(`${locale} 每种计费枚举均有用量和价目两种文案: %s`, (unit) => {
      const index = units.indexOf(unit)
      expect(flat[`wallet.unit.${unit}_LABEL`]).toBe(expected.quantities[index])
      expect(flat[`wallet.prices.unit.${unit}_LABEL`]).toBe(expected.rates[index])
    })
  }
})
