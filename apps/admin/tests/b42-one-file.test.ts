// @vitest-environment happy-dom
// Batch 42: one combined scan answers several requested items. It is stored once, the note tells staff which items it
// answers, and a file from an earlier upload is still refused. Real migrations, route and panel.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, createElement as h } from 'react'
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

import { POST as submit } from '@/app/api/merchant/kyb/submissions/route'
import messages from '@/app/settings/verification/messages.en.json'
import { SupplementDocumentPanel } from '@/app/settings/verification/supplement-document-panel'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `b4210000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, OWNER] = [uid(1), uid(11)]
const pdf = (text: string) => ({ name: `${text}.pdf`, type: 'application/pdf', contentBase64: Buffer.from(`%PDF-1.4 ${text}`).toString('base64') })

describe('batch 42 one file for several items', () => {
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
  const count = async () =>
    (
      await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: A, userId: OWNER, actor: 'MEMBER', readOnly: true }, (tx) =>
        tx.query('SELECT 1 FROM kyb_document WHERE tenant_id = $1', [A]),
      )
    ).rows.length
  const onDisk = () => readdirSync(join(root, 'objects', 'kyb', A)).filter((name) => name.endsWith('.enc')).length
  const lastNote = async () =>
    (await platform<{ body: string }>('SELECT body FROM ticket_message WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1', [A]))[0]?.body ?? ''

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

  it('stores one scan once and says which items it answers', async () => {
    const before = [await count(), onDisk()]
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const bodies: { documents: unknown[] }[] = []
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body))
      return post(bodies.at(-1))
    })
    const host = document.body.appendChild(document.createElement('div'))
    const view = createRoot(host)
    let listed: readonly unknown[] | null = null
    await act(async () => {
      view.render(
        h(SupplementDocumentPanel, {
          copy: messages.submission.documentOnly,
          itemLabels: messages.branches.kybmore.items,
          requestedItems: ['BUSINESS_REGISTRATION_PROOF', 'ADDRESS_UTILITY_STATEMENT'],
          onFiled: (documents) => {
            listed = documents
          },
        }),
      )
    })
    for (const input of host.querySelectorAll<HTMLInputElement>('input[type="file"]')) {
      Object.defineProperty(input, 'files', { value: [new File(['%PDF-1.4 combined'], 'combined.pdf', { type: 'application/pdf' })] })
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }
    await act(async () => {
      host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(listed, host.textContent ?? '').toHaveLength(1)
    })
    // sent once, so two items do not count its size twice
    expect(bodies[0]?.documents).toHaveLength(1)
    expect([await count(), onDisk()]).toEqual([(before[0] as number) + 1, (before[1] as number) + 1])
    const note = await lastNote()
    for (const part of ['combined.pdf', 'business registration extract', '企业注册登记证明', 'address', '经营场所']) expect(note).toContain(part)
    await act(async () => view.unmount())
    host.remove()
  })

  it('takes the same content sent twice, and still refuses a file from an earlier upload', async () => {
    await ask()
    const before = [await count(), onDisk()]
    const twice = [
      { docType: 'OWNERSHIP_PROOF', ...pdf('both') },
      { docType: 'OTHER', ...pdf('both') },
    ]
    expect(await send({ documentOnly: true, documents: twice, supplementRemark: 'see page 2' })).toBe(201)
    expect([await count(), onDisk()]).toEqual([(before[0] as number) + 1, (before[1] as number) + 1])
    expect(await lastNote()).toMatch(/see page 2[\s\S]*both\.pdf/)
    await ask()
    const again = await post({ documentOnly: true, documents: twice, supplementRemark: '' })
    expect([again.status, (await again.json()).reason]).toEqual([409, 'same_file'])
    expect(onDisk()).toBe((before[1] as number) + 1)
  })
})
