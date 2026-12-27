// The home page number is a seven-day count of storefront events, so its label must not say visitors.
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import en from '../../../packages/i18n/messages/en.json'
import zh from '../../../packages/i18n/messages/zh-CN.json'

it('labels the seven-day event count as events in both languages', () => {
  expect(en.home.statVisitors).toBe('Site events')
  expect(zh.home.statVisitors).toBe('站点事件数')
  const page = readFileSync(new URL('../src/app/page.tsx', import.meta.url), 'utf8')
  expect(page).toContain("'Recorded storefront events (7d)' : '近 7 天买家站访问事件'")
})
