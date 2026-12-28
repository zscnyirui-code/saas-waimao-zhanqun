// OPS wording: no database name in a success message, and no talk of filters where there may simply be nothing yet.
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')

it('says an appeal decision was saved without naming the database', () => {
  expect(read('app/appeals/appeals-decision-workbench.tsx')).not.toContain('PostgreSQL.')
})

it.each([
  'wallet-metering',
  'chargeback-cases',
  'dsar-workflow',
  'enforcement',
  'notice-authority',
  'automation-control',
  'tenant-directory',
  'tenant-offboard',
])('the empty text of %s is also true when no filter is set', (page) => {
  const en = JSON.parse(read(`app/${page}/messages.en.json`)) as Record<string, Record<string, string>>
  const zh = JSON.parse(read(`app/${page}/messages.zh-CN.json`)) as Record<string, Record<string, string>>
  for (const text of [en.states?.emptyTitle, en.states?.emptyBody]) expect(text ?? '').not.toMatch(/(match|matched)[^.]*(active|current) filters?/i)
  expect(zh.states?.emptyTitle ?? '').not.toContain('当前筛选')
})
