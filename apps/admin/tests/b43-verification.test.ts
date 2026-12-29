// @vitest-environment happy-dom
// Batch 43: the material list says what the stored case says, a duplicate names the file, and each kind of document has
// one name on merchant pages and in Ops. Real migrations, route and panel.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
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
import kybEn from '@/app/settings/kyb/messages.en.json'
import kybZh from '@/app/settings/kyb/messages.zh-CN.json'
import en from '@/app/settings/verification/messages.en.json'
import zh from '@/app/settings/verification/messages.zh-CN.json'
import SettingsVerificationPage from '@/app/settings/verification/page'
import { SupplementDocumentPanel } from '@/app/settings/verification/supplement-document-panel'
import { VerificationWorkbench } from '@/app/settings/verification/verification-workbench'
import opsEn from '../../ops/src/app/kyb/messages.en.json'
import opsZh from '../../ops/src/app/kyb/messages.zh-CN.json'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `b4300000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, OWNER] = [uid(1), uid(11)]
const pdf = (text: string) => ({ name: `${text}.pdf`, type: 'application/pdf', contentBase64: Buffer.from(`%PDF-1.4 ${text}`).toString('base64') })

describe('batch 43 verification page', () => {
  let tdb: TestDb
  let root: string
  const platform = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const post = async (body: unknown) => {
    const request = new Request(`${ORIGIN}/api/merchant/kyb/submissions`, { method: 'POST', body: JSON.stringify(body) })
    // happy-dom drops an origin header set by hand
    Object.defineProperty(request, 'headers', { value: new Map([['origin', ORIGIN]]) })
    return submit(request)
  }
  const send = async (body: unknown) => (await post(body)).status
  const ask = () => platform("UPDATE kyb_case SET status = 'NEEDS_INFO', decision_reason = 'x' WHERE tenant_id = $1", [A])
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
      await send({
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
    await ask()
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  const pageHtml = async () => {
    const page = (await SettingsVerificationPage()) as ReactElement<{ children: ReactElement<{ children: ReactElement[] }> }>
    const workbench = [page.props.children.props.children].flat().find((el) => el.type === VerificationWorkbench) as ReactElement
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string) => {
      const request = new Request(`${ORIGIN}${url}`)
      Object.defineProperty(request, 'headers', { value: new Map([['origin', ORIGIN]]) })
      return status(request)
    })
    const host = document.body.appendChild(document.createElement('div'))
    const view = createRoot(host)
    await act(async () => {
      view.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en }, workbench))
    })
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelector('[data-slot="material-item"]'), host.textContent ?? '').not.toBeNull()
    })
    const html = host.innerHTML
    await act(async () => view.unmount())
    host.remove()
    vi.unstubAllGlobals()
    return html
  }
  const states = (html: string) => Object.fromEntries([...html.matchAll(/data-material-slot="(\w+)" data-material-status="(\w+)"/g)].map((m) => [m[1], m[2]]))

  it('lists each item as the stored case has it, in plain words', async () => {
    // beforeAll filed the company with a registration file and then staff asked for more
    await platform(`UPDATE kyb_case SET merchant_request = $2::text::jsonb WHERE tenant_id = $1`, [
      A,
      JSON.stringify({ items: ['BUSINESS_REGISTRATION_PROOF', 'ADDRESS_UTILITY_STATEMENT'], note: 'n' }),
    ])
    const html = await pageHtml()
    expect(states(html)).toEqual({ REGISTRATION_CERT: 'ASKED_AGAIN', LEGAL_REP_ID: 'SENT', UBO_DECLARATION: 'SENT', ADDRESS_PROOF: 'ASKED' })
    expect(html).not.toMatch(/status unavailable|server-reported|client-side|data-material-status="ACCEPTED"/)
    // no screen records this yet; as the table owner, standing for a reviewer's mark
    await tdb.admin.query('ALTER TABLE kyb_document NO FORCE ROW LEVEL SECURITY')
    await tdb.admin.query('ALTER TABLE kyb_document DISABLE TRIGGER USER')
    await tdb.admin.query("UPDATE kyb_document SET review_status = 'ACCEPTED'")
    await tdb.admin.query('ALTER TABLE kyb_document FORCE ROW LEVEL SECURITY')
    await tdb.admin.query('ALTER TABLE kyb_document ENABLE TRIGGER USER')
    await platform('UPDATE kyb_case SET merchant_request = NULL WHERE tenant_id = $1', [A])
    expect(states(await pageHtml()).REGISTRATION_CERT).toBe('ACCEPTED')
  })

  it('names the file that was already uploaded', async () => {
    const res = await post({ documentOnly: true, documents: [{ docType: 'ADDRESS_PROOF', ...pdf('reg') }], supplementRemark: '' })
    expect(await res.json()).toMatchObject({ reason: 'same_file', files: ['reg.pdf'] })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => post(JSON.parse(init.body)))
    const host = document.body.appendChild(document.createElement('div'))
    const view = createRoot(host)
    await act(async () => {
      view.render(
        h(SupplementDocumentPanel, {
          copy: en.submission.documentOnly,
          itemLabels: en.branches.kybmore.items,
          requestedItems: ['ADDRESS_UTILITY_STATEMENT'],
          onFiled: () => {},
        }),
      )
    })
    const input = host.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(input, 'files', { value: [new File(['%PDF-1.4 reg'], 'old-scan.pdf', { type: 'application/pdf' })] })
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('old-scan.pdf')
    })
    await act(async () => view.unmount())
    host.remove()
  })

  it('has one name per kind of document on merchant pages and in Ops', () => {
    // biome-ignore format: one row per language
    const locales: [typeof en, typeof kybEn, typeof opsEn][] = [[en, kybEn, opsEn], [zh, kybZh, opsZh]]
    for (const [verification, kyb, ops] of locales) {
      const items = verification.branches.kybmore.items
      expect(kyb.supplementItemLabels).toEqual(items)
      expect(ops.decisions.supplementItems).toEqual(items)
      expect(verification.submission.documentOnly.types).toEqual({
        REGISTRATION_CERT: items.BUSINESS_REGISTRATION_PROOF,
        OWNERSHIP_PROOF: items.BENEFICIAL_OWNER_DECLARATION,
        ADDRESS_PROOF: items.ADDRESS_UTILITY_STATEMENT,
        OTHER: items.AUTHORIZED_SIGNATORY_LETTER,
      })
      const ticket = readFileSync(join(process.cwd(), 'src/server/kyb-submission.ts'), 'utf8')
      const opsList = readFileSync(join(process.cwd(), '../ops/src/app/kyb/[caseId]/manual-screening.tsx'), 'utf8')
      for (const name of Object.values(items)) {
        expect(ticket).toContain(name)
        expect(opsList).toContain(name)
      }
    }
  })
})
