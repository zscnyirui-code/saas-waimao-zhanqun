// @vitest-environment happy-dom
// Batch 42: the short document form comes first and its files are listed at once; a refusal after the appeal names only
// the support ticket; a mail too large to copy does not send the merchant to the copy. Real migrations and routes.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

import { GET as status } from '@/app/api/merchant/kyb/status/route'
import { POST as submit } from '@/app/api/merchant/kyb/submissions/route'
import SettingsVerificationPage from '@/app/settings/verification/page'
import { VerificationWorkbench } from '@/app/settings/verification/verification-workbench'
import { InquiryThread } from '@/components/inquiries/inquiry-thread'
import { readInquiryThreadInTx } from '@/server/inquiry-thread'
import { sendDueNotificationMails } from '@/server/notification-sweep'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `b4200000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, OWNER, INQUIRY] = [uid(1), uid(11), uid(31)]
const pdf = (text: string) => ({ name: `${text}.pdf`, type: 'application/pdf', contentBase64: Buffer.from(`%PDF-1.4 ${text}`).toString('base64') })

describe('batch 42 verification and thread', () => {
  let tdb: TestDb
  let root: string
  const sent: { subject: string; text: string }[] = []
  const platform = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const owner = () => createEntryDb(tdb.appDriver, 'admin')
  const post = async (body: unknown) => {
    const request = new Request(`${ORIGIN}/api/merchant/kyb/submissions`, { method: 'POST', body: JSON.stringify(body) })
    // happy-dom drops an origin header set by hand
    Object.defineProperty(request, 'headers', { value: new Map([['origin', ORIGIN]]) })
    const res = await submit(request)
    return res.status
  }
  const decide = (status: 'NEEDS_INFO' | 'REJECTED') =>
    platform(
      `UPDATE kyb_case SET status = $2, decision_reason = 'x', decided_at = clock_timestamp(), merchant_request = $3::text::jsonb WHERE tenant_id = $1`,
      [A, status, JSON.stringify({ items: ['ADDRESS_UTILITY_STATEMENT'], note: 'n' })],
    )
  const reopen = () =>
    owner().asTenant({ tenantId: A, userId: OWNER, actor: 'MEMBER' }, (tx) => tx.query("UPDATE kyb_case SET status = 'IN_REVIEW' WHERE tenant_id = $1", [A]))
  const mail = async () => {
    sent.length = 0
    await platform('SELECT a6_announce_kyb()')
    await platform("UPDATE notification_delivery SET not_before = now() WHERE status = 'QUEUED'")
    await sendDueNotificationMails(createEntryDb(tdb.appDriver, 'worker'))
    return sent
      .map((m) => m.text)
      .filter((text) => text.includes('/settings/verification'))
      .join('')
  }

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'kyb42-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('FIELD_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'))
    vi.stubEnv('DATABASE_URL', 'postgres://configured.invalid/platform')
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', ORIGIN)
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    ctx.session = { tenantId: A, userId: OWNER }
    await tdb.admin.query(`CREATE OR REPLACE FUNCTION a6_activated_at() RETURNS timestamptz LANGUAGE sql AS 'SELECT now() - interval ''1 day'''`)
    await platform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'acme', 'acme', 'acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [A],
    )
    await platform("INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, 'o@t.test', 'o', 'en')", [OWNER])
    await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [A, OWNER])
    await platform("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [A, OWNER])
    await platform(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id) VALUES ($1, 'USD', 'ONLINE', 9999, 'stripe', 'pi_42')`,
      [A],
    )
    await platform("UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1", [A])
    expect(
      await post({
        legalName: 'Acme',
        countryRegion: 'MY',
        registrationNumber: '202601000001',
        legalRepresentative: 'Lee',
        registeredAddress: 'Street 1',
        licenseFile: pdf('reg'),
        ubos: [{ fullName: 'Lee', nationality: 'MY', residenceCountry: 'MY', ownershipBasisPoints: 10_000, isController: true }],
        uboDeclaration: true,
        supplementRemark: '',
      }),
    ).toBe(201)
    await decide('NEEDS_INFO')
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('puts the short form first and lists what was sent without a reload', async () => {
    const page = (await SettingsVerificationPage()) as ReactElement<{ children: ReactElement<{ children: ReactElement[] }> }>
    const workbench = [page.props.children.props.children].flat().find((el) => el.type === VerificationWorkbench) as ReactElement
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
      const request = new Request(`${ORIGIN}${url}`, init?.body ? { method: 'POST', body: init.body } : {})
      Object.defineProperty(request, 'headers', { value: new Map([['origin', ORIGIN]]) })
      return init?.body ? submit(request) : status(request)
    })
    const host = document.body.appendChild(document.createElement('div'))
    const view = createRoot(host)
    await act(async () => {
      view.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en }, workbench))
    })
    const until = (check: () => void) =>
      vi.waitFor(async () => {
        await act(async () => {})
        check()
      })
    await until(() => expect(host.querySelector('[data-slot="kyb-document-only"]'), host.textContent ?? '').not.toBeNull())
    const panel = host.querySelector('[data-slot="kyb-document-only"]') as HTMLElement
    const materials = host.querySelector('[data-slot="verification-materials-section"]') as HTMLElement
    expect(panel.compareDocumentPosition(materials) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const input = panel.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(input, 'files', { value: [new File(['%PDF-1.4 bill'], 'bill.pdf', { type: 'application/pdf' })] })
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      panel.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await until(() => expect(host.querySelector('[data-slot="kyb-uploaded-files"]')?.textContent).toContain('bill.pdf'))
    await act(async () => view.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('offers the appeal on a first refusal only', async () => {
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body))
      return Response.json({ id: `m-${Math.random()}` })
    })
    await reopen()
    await decide('REJECTED')
    expect(await mail()).toContain('appeal once')
    await reopen()
    await decide('REJECTED')
    const second = await mail()
    expect(second).toContain('support ticket')
    expect(second).not.toContain('appeal once')
    vi.unstubAllGlobals()
  })

  it('says that files too large to copy are not in the copy', async () => {
    await platform(`INSERT INTO inquiry (id, tenant_id, channel, message, buyer_email) VALUES ($1, $2, 'WEB_FORM', 'hello', 'b@b.test')`, [INQUIRY, A])
    const big = 'Buyer reply from b@b.test.\nAttachments too large to copy 附件过大未随信转发: big.zip\n\nhi'
    for (const [n, body] of [
      ['big', big],
      // the buyer's own words say nothing about the copy
      ['small', 'Buyer reply from b@b.test.\n\nAttachments too large to copy 附件过大未随信转发: x'],
    ]) {
      const [copy] = await platform<{ id: string }>(
        `INSERT INTO outbound_message (tenant_id, inquiry_id, kind, from_email, from_name, to_email, subject, body_text, idempotency_key)
         VALUES ($1, $2, 'FORWARD', 'no-reply@p.test', 'b', 'o@t.test', $3, $4, $5) RETURNING id::text AS id`,
        [A, INQUIRY, n, body, `forward:${n}-0000000000000000`],
      )
      await platform(
        `INSERT INTO inbound_message (tenant_id, inquiry_id, provider_email_id, from_email, subject, body_text, attachment_names, copy_message_id)
         VALUES ($1, $2, $3, 'b@b.test', $3, 'hi', '["a.zip"]', $4)`,
        [A, INQUIRY, n, copy?.id],
      )
    }
    const entries = await owner().asTenant({ tenantId: A, userId: OWNER, actor: 'MEMBER', readOnly: true }, (tx) =>
      readInquiryThreadInTx(tx, { id: INQUIRY, message: 'hello', receivedAt: new Date('2026-01-01T00:00:00Z') }, false),
    )
    const flags = Object.fromEntries(entries.filter((e) => e.subject).map((e) => [e.subject, e.copyWithoutFiles ?? false]))
    expect(flags).toEqual({ big: true, small: false })
    for (const [locale, words] of [
      ['en', 'were not sent with the copy'],
      ['zh-CN', '没有随副本发送'],
    ] as const) {
      const html = renderToStaticMarkup(h(InquiryThread, { entries: entries.filter((e) => e.subject === 'big'), locale }))
      expect(html).toContain(words)
      expect(html).not.toMatch(/Look in the copy|请查看转到你邮箱的副本/)
    }
  })
})
