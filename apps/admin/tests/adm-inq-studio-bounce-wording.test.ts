// D3-10: in the reply studio a mail that the buyer's side refused for good (permanent bounce, spam complaint) says so in
// words, shows no raw code and offers no retry to the same address; a temporary failure keeps Retry.
import { createElement as h, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, locale: 'en', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ requireSession: async () => ctx.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import InquiryStudioPage from '@/app/inquiries/studio/page'

const INQUIRY = '44000000-0000-4000-8000-000000000001'

function studio(locale: 'en' | 'zh-CN', reason: string, status: string): string {
  return renderToStaticMarkup(
    h(InquiryStudioWorkbench, {
      locale,
      initialSnapshot: {
        actorRole: 'admin',
        channelConfigured: true,
        initialSelectedInquiryId: INQUIRY,
        inquiries: [
          {
            id: INQUIRY,
            status: 'IN_PROGRESS',
            isMine: true,
            message: 'hi',
            draft: { id: '', status: 'FAILED', subject: 'Re: pumps', body: 'Hello', failureReason: reason },
            deliveries: [{ id: 'delivery-a', channel: 'email', status, failureReason: reason }],
            events: [],
          },
        ],
      },
    }),
  )
}

const RETRY = /data-studio-action="retry-send"|data-delivery-retry|recovery_temp_rejected/
const TEMPORARY = { en: 'temporary upstream gateway', 'zh-CN': '' }

describe('reply studio wording for a refused mail', () => {
  it.each([
    ['en', 'bounce:permanent', 'bounced', /permanent bounce/i, /Check the address or use another contact/],
    ['zh-CN', 'bounce:permanent', 'bounced', /永久退信/, /核对邮箱地址，或改用其他联系方式/],
    ['en', 'complaint', 'complained', /reported this mail as spam/i, /cannot be sent to this address again/],
    ['zh-CN', 'complaint', 'complained', /垃圾邮件/, /不能再向该地址发送/],
    ['en', 'suppressed:hard_bounce', 'failed', /permanent bounce/i, /use another contact/],
    ['en', 'suppressed:manual', 'failed', /do-not-send list/i, /use another contact/],
  ] as const)('%s %s: says why, no raw code, no retry', (locale, reason, status, why, advice) => {
    const html = studio(locale, reason, status)
    expect(html).toMatch(why)
    expect(html).toMatch(advice)
    expect(html).not.toContain(reason)
    expect(html).not.toMatch(RETRY)
    if (TEMPORARY[locale]) expect(html).not.toContain(TEMPORARY[locale])
  })

  it.each([
    ['bounce:permanent', 'Bounced'],
    ['suppressed:hard_bounce', 'Bounced'],
    ['complaint', 'Reported as spam'],
    ['bounce:transient', 'Send Failed · Retry'],
  ])('the queue card of a %s reply reads "%s"', (reason, label) => {
    const card = /data-inquiry-select=.*?<\/button>/s.exec(studio('en', reason, 'failed'))?.[0] ?? ''
    expect(card).toContain(label)
    if (label !== 'Send Failed · Retry') expect(card).not.toContain('Retry')
  })

  it('a temporary bounce keeps the present text and Retry, without the raw code', () => {
    const html = studio('en', 'bounce:transient', 'bounced')
    expect(html).toContain(TEMPORARY.en)
    expect(html).toContain('data-studio-action="retry-send"')
    expect(html).toContain('data-delivery-retry')
    expect(html).not.toContain('bounce:transient')
  })

  describe('after the page reads the stored mail', () => {
    let tdb: TestDb
    const tenant = '44000000-0000-4000-8000-000000000010'
    const user = '44000000-0000-4000-8000-000000000011'
    const sql = (text: string) =>
      tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query(text)
      })

    beforeAll(async () => {
      vi.stubEnv('DATABASE_URL', 'postgres://configured')
      tdb = await createTestDb()
      ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
      ctx.session = { tenantId: tenant, userId: user }
      await sql(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status) VALUES ('${tenant}', 'refused', 'T', 'T', 'CN', 'ONBOARDING')`)
      await sql(`INSERT INTO user_account (id, email, display_name) VALUES ('${user}', 'o@t.example', 'O')`)
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${tenant}', '${user}', 'OWNER', 'ACTIVE')`)
      await sql(`INSERT INTO inquiry (id, tenant_id, channel, buyer_email, message) VALUES ('${INQUIRY}', '${tenant}', 'MANUAL', 'b@x.example', 'hi')`)
      await sql(`INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, language, subject, body, created_by)
        VALUES ('${tenant}', '${INQUIRY}', 'USER', 'en', 'Re: pumps', 'Hello', '${user}')`)
      await sql(`INSERT INTO outbound_message
          (tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
        SELECT tenant_id, inquiry_id, id, 'REPLY', 'i@mail.platform.example', 'b@x.example', 'Re: pumps', 'Hello', 'refused-reply-key-0001', '${user}', now() FROM reply_draft`)
      await sql(`UPDATE outbound_message SET status = 'SENT', provider = 'resend', provider_message_id = 'm1'`)
      await sql(`SELECT d3_record_delivery_event('m1', 'COMPLAINT')`)
    }, 120_000)
    afterAll(async () => {
      vi.unstubAllEnvs()
      await tdb.close()
    })

    it('a spam complaint is not shown as a sent reply', async () => {
      const html = renderToStaticMarkup((await InquiryStudioPage()) as never)
      expect(html).toContain('reported this mail as spam')
      expect(html).not.toMatch(RETRY)
    })
  })
})
