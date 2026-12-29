// Batch 44: the editor page knows before the click whether this member may publish (site.publish).
import { randomUUID } from 'node:crypto'
import type { ReactElement, ReactNode } from 'react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/app-shell', () => ({ AppShell: (props: { children: ReactNode }) => props.children }))

import { demoHomePage } from '@/app/editor/demo-page'
import EditorPage from '@/app/editor/page'
import { createHomeDraft } from '@/server/pages'

function propsWith(key: string, node: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(node)) return node.map((child) => propsWith(key, child)).find(Boolean)
  const props = (node as ReactElement<Record<string, unknown>> | null)?.props
  if (!props) return undefined
  return key in props ? props : propsWith(key, props.children)
}

describe('b44: who may publish from the editor', () => {
  let tdb: TestDb
  const siteId = randomUUID()
  const tenantId = randomUUID()
  const users = { OWNER: randomUUID(), EDITOR: randomUUID() }

  beforeAll(async () => {
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'b44', 'b44', 'b44', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId],
      )
      for (const [role, userId] of Object.entries(users)) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [userId, `${role}@neutral-host.test`])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, userId, role])
      }
      await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])`, [siteId, tenantId])
    })
    await createHomeDraft(await browser.getDb(), { tenantId, userId: users.OWNER }, siteId, 'en', demoHomePage('en'), 'en')
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it.each([
    ['OWNER', true],
    ['EDITOR', false],
  ] as const)('%s', async (role, canPublish) => {
    browser.session = { tenantId, userId: users[role] }
    const props = propsWith('requiredBlockIds', await EditorPage())
    expect(props).toMatchObject({ canEdit: true })
    expect(props?.canPublish ?? true).toBe(canPublish)
  })
})
