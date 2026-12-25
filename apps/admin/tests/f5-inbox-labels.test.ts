import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { sessionRef, getDbMock, localeRef } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
  localeRef: { current: 'en' },
}))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({ currentSession: async () => sessionRef.current, requireSession: async () => sessionRef.current }))
vi.mock('next-intl/server', () => ({ getLocale: async () => localeRef.current }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: React.ReactNode }) => createElement('div', null, children) }))

import SocialInteractionsPage from '@/app/marketing/interactions/page'
import { executeF5InteractionAction } from '@/server/f5-interactions-pg'

describe('F5 inbox wording and approved replies', () => {
  let tdb: TestDb
  const tenantId = randomUUID()
  const owner = { tenantId, userId: randomUUID() }

  const act = async (fields: Record<string, string>) => {
    const result = await executeF5InteractionAction(owner, new Map(Object.entries(fields)))
    if (!result.ok) throw new Error(JSON.stringify(result.body))
    return result.data
  }
  const render = async (locale: string, view = 'ACTIVE') => {
    localeRef.current = locale
    return renderToStaticMarkup(await SocialInteractionsPage({ searchParams: Promise.resolve({ view }) }))
  }

  beforeAll(async () => {
    tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
    getDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    sessionRef.current = owner
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, 'f5-labels', 'Labels Co', '标签公司', 'SG', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId],
      )
      await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, 'f5-labels@example.test', 'Owner')", [owner.userId])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, owner.userId])
    })
  }, 180_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('shows codes and server notes in the reader language and keeps a converted reply approved', async () => {
    await act({ action: 'create_rule', ruleName: 'Hours', keywordPattern: 'business hours', actionKind: 'AUTO_REPLY_FAQ', replyTemplate: '9-18' })
    await act({ action: 'create_interaction', platform: 'LINKEDIN', interactionKind: 'DIRECT_MESSAGE', senderDisplayName: 'Dm', bodyText: 'business hours?' })
    await act({ action: 'create_interaction', platform: 'X', senderDisplayName: 'Bot', bodyText: 'free bitcoin now' })
    const lead = await act({ action: 'create_interaction', platform: 'X', senderDisplayName: 'Lead', bodyText: 'price please' })
    const interactionId = String(lead.interactionId)
    await act({ action: 'approve_reply', interactionId, replyDraft: 'Approved text' })
    await act({ action: 'convert_to_inquiry', interactionId })

    const zh = (await render('zh-CN')) + (await render('zh-CN', 'SPAM'))
    for (const raw of ['HIGH_INTENT ·', '· DRAFTED', 'AUTO_REPLY_FAQ ·', 'Platform DM automation restricted', 'Built-in spam filter']) {
      expect(zh).not.toContain(raw)
    }
    for (const text of ['高意向 · 已转询盘', '草稿待确认', '常见问题自动回复 ·', '该平台限制私信自动化', '加密货币赠送或空投诈骗']) {
      expect(zh).toContain(text)
    }
    const en = await render('en')
    expect(en).toContain('High intent · Converted to inquiry')
    expect(en).not.toContain(`reply-draft-${interactionId}`)
    expect(en).toContain('Approved text')
  })
})
