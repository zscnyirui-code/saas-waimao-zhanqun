// The seven-day visitor card is the sum of the daily counts (salted per day), so its title must not claim unique visitors.
import { expect, it } from 'vitest'
import en from '@/app/dashboard-summary/messages.en.json'
import zh from '@/app/dashboard-summary/messages.zh-CN.json'

function visitorCard(node: unknown): { title: string; readyHint: string } {
  const found = (value: unknown): unknown =>
    value && typeof value === 'object' ? ((value as Record<string, unknown>).uniqueVisitors ?? Object.values(value).map(found).find(Boolean)) : undefined
  return found(node) as { title: string; readyHint: string }
}

it('the card is titled as a sum of daily visitors in both languages', () => {
  expect(visitorCard(en).title).toBe('Daily visitors, added up')
  expect(visitorCard(zh).title).toBe('每日访客数累计')
  expect(visitorCard(en).readyHint).toMatch(/added up/)
  expect(visitorCard(zh).readyHint).toMatch(/相加/)
})
