// A7-01: the help center ships task guides (domain, social, payments) in zh-CN and en, each with screenshots of our own pages.
import { existsSync, statSync } from 'node:fs'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

let tdb: TestDb
beforeAll(async () => {
  tdb = await createTestDb()
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

it('publishes each task guide in both languages with small screenshot files and alt text', async () => {
  const rows = await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query<{ locale: string; body_md: string; context_keys: string[] }>(
        "SELECT locale, body_md, context_keys FROM help_article WHERE status = 'PUBLISHED' AND kind = 'GUIDE'",
      )
    ).rows
  })
  for (const task of ['task:bind_domain', 'task:connect_social', 'task:connect_payments']) {
    for (const locale of ['zh-CN', 'en']) {
      const guide = rows.filter((r) => r.locale === locale && r.context_keys.includes(task))
      expect(guide, `${task} ${locale}`).toHaveLength(1)
      const shots = [...(guide[0]?.body_md ?? '').matchAll(/^!\[([^\]]*)\]\((\/help-images\/[a-z0-9-]+\.jpg)\)$/gm)]
      expect(shots.length, `${task} ${locale}`).toBeGreaterThan(0)
      for (const [, alt, path] of shots) {
        expect(alt?.trim().length, path).toBeGreaterThan(8)
        const file = new URL(`../public${path}`, import.meta.url)
        expect(existsSync(file), path).toBe(true)
        expect(statSync(file).size, path).toBeLessThan(120_000)
      }
    }
  }
})
