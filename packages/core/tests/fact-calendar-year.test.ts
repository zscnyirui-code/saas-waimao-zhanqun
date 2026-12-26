// C1-03: a fact is formatted by language, but a calendar year is not a quantity and takes no thousands separator.
import { describe, expect, it } from 'vitest'
import { factRef, formatFactValue, resolveFactRefs } from '../src/index.ts'

const LOCALES = ['en', 'zh-CN', 'zh-TW', 'es', 'fr', 'de', 'pt', 'ru', 'ja', 'ko', 'vi', 'th', 'id', 'ms', 'it', 'tr', 'ar']
const ID = '00000000-0000-4000-8000-000000000001'
const digits = (locale: string, n: number) => new Intl.NumberFormat(locale, { useGrouping: false }).format(n)

describe('calendar years', () => {
  it.each(LOCALES)('%s: a founding year prints without a separator, a quantity keeps it', (locale) => {
    const resolve = (attributeKey: string, n: number) =>
      resolveFactRefs(factRef(ID), new Map([[ID, { attributeKey, status: 'CONFIRMED' as const, valid_until: null, value: { t: 'number' as const, n } }]]), {
        locale,
        today: '2026-12-26',
      })
    expect(resolve('founded_year', 1987)).toBe(digits(locale, 1987))
    expect(resolve('established_year', 2004)).toBe(digits(locale, 2004))
    expect(resolve('employee_count', 12500)).toBe(new Intl.NumberFormat(locale).format(12500))
    expect(resolve('units_per_year', 12500)).toBe(new Intl.NumberFormat(locale).format(12500))
  })

  it('keeps the separator when no attribute says the number is a year', () => {
    expect(formatFactValue({ t: 'number', n: 1987 }, 'en')).toBe('1,987')
    expect(formatFactValue({ t: 'number', n: 1987 }, 'en', { attributeKey: 'founded_year' })).toBe('1987')
  })
})
