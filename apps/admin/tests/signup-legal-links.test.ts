import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: async () => null }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }) }))

import SignupPage from '@/app/signup/page'

let tdb: TestDb
beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
})
afterAll(async () => tdb.close())

it('links every published agreement before any code is requested', async () => {
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [type, version] of [
      ['TERMS', 'v3.0'],
      ['PRIVACY', 'v3.1'],
      ['DPA', 'v3.2'],
      ['AUP', 'v3.3'],
    ])
      await tx.query(
        `INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance, summary) VALUES ($1, $2, now() - interval '1 minute', true, 'test')`,
        [type, version],
      )
  })
  const html = renderToStaticMarkup(createElement('div', null, await SignupPage({})))
  for (const link of ['terms?version=v3.0', 'privacy?version=v3.1', 'dpa?version=v3.2', 'aup?version=v3.3'])
    expect(html).toContain(`href="https://residential-agent.com/legal/${link}"`)
  expect(html).not.toContain('data-legal-finalized="false"')
  // D-01: opening one in the same tab would wipe the form and the code already sent
  const agreementLinks = html.match(/<a\b[^>]*\/legal\/[^>]*>/g) ?? []
  expect(agreementLinks.length).toBeGreaterThanOrEqual(4)
  for (const link of agreementLinks) expect(link).toContain('target="_blank"')
})
