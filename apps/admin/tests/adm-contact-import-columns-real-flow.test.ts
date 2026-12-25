// @vitest-environment node
// Ledger #20 /customers/import/preview: the company, country and phone columns a merchant maps are stored and shown.
// The real import page and the real customer directory page talk to the real route handlers on migrated PostgreSQL
// (PGlite, `admin` entry). Only the signed-in session, the locale and the browser transport are supplied.
import { act, type ReactElement, type ReactNode } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
// The page frame (navigation, sign-out) is not part of this flow; the page body is rendered as it is.
vi.mock('@/components/app-shell', () => ({ AppShell: () => null }))

import { GET as contactDetail } from '@/app/api/crm/contacts/[contactId]/route'
import { GET as importFailures } from '@/app/api/crm/contacts/import/[jobId]/failures/route'
import { POST as importContacts } from '@/app/api/crm/contacts/import/route'
import { GET as listContacts } from '@/app/api/crm/contacts/route'
import directoryEn from '@/app/customers/directory/messages.en.json'
import directoryZh from '@/app/customers/directory/messages.zh-CN.json'
import uploadEn from '@/app/customers/import/en.json'
import previewEn from '@/app/customers/import/preview/messages.en.json'
import uploadZh from '@/app/customers/import/zh-CN.json'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a2000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER_A, OWNER_B] = [uid(1), uid(2), uid(11), uid(21)]
const HEADER = 'Full Name,Email,Company,Country,Phone'

/** What the browser does with the page's requests: same origin, real handlers, 404 for anything else. */
async function transport(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  if (init.method === 'POST') headers.set('origin', ORIGIN)
  const url = new URL(input, ORIGIN)
  const request = new Request(url, { method: init.method ?? 'GET', headers, body: init.body })
  const path = url.pathname.replace(/^\/api\/crm\/contacts/, '')
  if (path === '/import' && request.method === 'POST') return importContacts(request)
  if (path === '') return listContacts(request)
  const jobId = /^\/import\/([^/]+)\/failures$/.exec(path)?.[1]
  if (jobId) return importFailures(request, { params: Promise.resolve({ jobId }) })
  const contactId = /^\/([^/]+)$/.exec(path)?.[1]
  if (contactId) return contactDetail(request, { params: Promise.resolve({ contactId }) })
  return new Response('no such route', { status: 404 })
}

describe('#20 mapped company, country and phone reach the customer directory', () => {
  let tdb: TestDb
  let env: { getVmContext(): object; teardown(): unknown }
  let dom: Window & typeof globalThis
  let unmount: (() => Promise<void>) | null = null
  let host: HTMLElement

  const rows = <T extends Record<string, unknown>>(text: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const stored = (tenantId = A) =>
    rows(
      `SELECT c.email, c.name, co.name AS company, c.country, c.phone, c.source, c.data_source
         FROM contact c LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
        WHERE c.tenant_id = $1 ORDER BY c.email`,
      [tenantId],
    )
  const companies = async (tenantId = A) =>
    (await rows<{ name: string }>('SELECT name FROM company WHERE tenant_id = $1 ORDER BY name', [tenantId])).map((r) => r.name)
  const imported = (email: string, name: string, company: string | null, country: string | null, phone: string | null) => ({
    email,
    name,
    company,
    country,
    phone,
    source: 'IMPORT',
    data_source: 'Trade fair list',
  })

  const q = <E extends HTMLElement = HTMLElement>(selector: string): E => {
    const found = host.querySelector<E>(selector)
    if (!found) throw new Error(`Not on the page: ${selector}`)
    return found
  }
  const until = (check: () => void) => act(async () => void (await vi.waitFor(check, { timeout: 10_000 })))
  const click = (selector: string) => act(async () => q(selector).click())
  const type = (selector: string, value: string) =>
    act(async () => {
      const el = q<HTMLInputElement>(selector)
      const proto = el.tagName === 'TEXTAREA' ? dom.HTMLTextAreaElement.prototype : dom.HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
      el.dispatchEvent(new dom.Event('input', { bubbles: true }))
    })

  /** Opens a page the way a (re)load does: nothing survives from the page before it. */
  async function open(page: () => Promise<ReactElement<{ children: ReactNode }>>) {
    await unmount?.()
    const { createRoot } = await import('react-dom/client')
    host = dom.document.createElement('main')
    dom.document.body.append(host)
    const root = createRoot(host)
    unmount = async () => {
      await act(async () => root.unmount())
      host.remove()
      unmount = null
    }
    const body = (await page()).props.children
    await act(async () => root.render(body))
  }

  async function openImport(csv: string) {
    const { default: ImportPage } = await import('@/app/customers/import/preview/page')
    await open(ImportPage as never)
    await type('textarea', csv)
    await act(async () => {
      const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Parse pasted CSV')
      if (!button) throw new Error('No button to parse the pasted CSV')
      button.click()
    })
    await type('input[data-field="data-source"]', 'Trade fair list')
  }
  const resultRow = (n: number) => q(`table[data-slot="results-desktop-table"] tr[data-row-number="${n}"]`)
  const statuses = () =>
    [...host.querySelectorAll('table[data-slot="results-desktop-table"] tr[data-result-row]')].map((r) => r.getAttribute('data-row-status'))
  async function submitImport() {
    await click('button[data-action="submit-import"]')
    await until(() => expect(host.querySelector('[data-slot="results-desktop-table"]'), 'row outcomes after import').not.toBeNull())
  }

  /** The reloaded directory: what each listed customer says, plus the detail panel opened from the row. */
  async function directory() {
    const { default: DirectoryPage } = await import('@/app/customers/directory/page')
    await open((() => DirectoryPage()) as never)
    await until(() => expect(host.querySelectorAll('tr[data-contact-row]').length).toBeGreaterThan(0))
    const row = (email: string) => {
      const found = [...host.querySelectorAll<HTMLElement>('tr[data-contact-row]')].find((r) => r.textContent?.includes(email))
      if (!found) throw new Error(`${email} is not in the directory`)
      return found
    }
    return {
      row: (email: string) => row(email).textContent ?? '',
      async detail(email: string) {
        await act(async () => row(email).querySelector<HTMLElement>('[data-action="open-contact-detail"]')?.click())
        return (host.textContent ?? '').replace(/[\s()-]/g, '')
      },
    }
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://fixture.invalid/crm')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const setup = builtinEnvironments['happy-dom'].setupVM
    if (!setup) throw new Error('Expected the built-in DOM environment')
    env = await setup({ happyDOM: { url: `${ORIGIN}/customers/import/preview` } })
    dom = env.getVmContext() as typeof dom
    vi.stubGlobal('window', dom)
    vi.stubGlobal('self', dom)
    vi.stubGlobal('document', dom.document)
    for (const name of ['HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'Node', 'MutationObserver'] as const) {
      vi.stubGlobal(name, dom[name])
    }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', transport)
  }, 120_000)

  // Every case starts from two empty workspaces.
  beforeEach(async () => {
    ctx.session = { tenantId: A, userId: OWNER_A }
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [tenant, user, slug] of [
        [A, OWNER_A, 'import-a'],
        [B, OWNER_B, 'import-b'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT DO NOTHING`,
          [tenant, slug],
        )
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [user, `${slug}@t.test`, slug])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE') ON CONFLICT DO NOTHING", [tenant, user])
        await tx.query('DELETE FROM contact WHERE tenant_id = $1', [tenant])
        await tx.query('DELETE FROM company WHERE tenant_id = $1', [tenant])
      }
    })
  })
  afterEach(async () => {
    await unmount?.()
  })
  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await env?.teardown()
    await tdb?.close()
  })

  async function existingContact(tenantId: string, createdBy: string, email: string, company: string, country: string, phone: string) {
    await rows(
      `WITH co AS (INSERT INTO company (tenant_id, name, source, created_by) VALUES ($1, $3, 'MANUAL', $6) RETURNING id)
       INSERT INTO contact (tenant_id, company_id, name, email, country, phone, source, created_by)
       SELECT $1, co.id, 'Known buyer', $2, $4, $5, 'MANUAL', $6 FROM co`,
      [tenantId, email, company, country, phone, createdBy],
    )
  }

  it('what the page reports as imported is stored and shown in the directory after a reload; the preflight stores nothing', async () => {
    await openImport(
      `${HEADER}\nCara Weiss,cara@cara-gmbh.test,Cara GmbH,DE,+49 30 901820\nLuc Petit,luc@petit.test,Petit SARL,fr,\nNoor Aziz,noor@aziz.test,,,`,
    )
    await click('button[data-action="dry-run-preflight"]')
    await until(() => expect(host.querySelector('[data-slot="dry-run-banner"]')?.textContent).toContain('3 rows ready to import'))
    expect(await stored()).toEqual([])

    await submitImport()
    expect(statuses()).toEqual(['imported', 'imported', 'imported'])
    expect(await stored()).toEqual([
      imported('cara@cara-gmbh.test', 'Cara Weiss', 'Cara GmbH', 'DE', '+4930901820'),
      imported('luc@petit.test', 'Luc Petit', 'Petit SARL', 'FR', null),
      imported('noor@aziz.test', 'Noor Aziz', null, null, null),
    ])

    const page = await directory()
    expect(page.row('cara@cara-gmbh.test')).toContain('Cara GmbH')
    expect(page.row('cara@cara-gmbh.test')).toContain(directoryEn.filters.countries.DE)
    expect(page.row('luc@petit.test')).toContain('Petit SARL')
    expect(await page.detail('cara@cara-gmbh.test')).toContain('+4930901820')
  })

  it('a country or phone that cannot be stored is named on its row before and after import; the good values are stored', async () => {
    await openImport(
      `${HEADER}\nGood Buyer,good@buyer.test,Good Co,NL,+31 20 7940100\nBad Country,country@buyer.test,Country Co,Atlantis,+46 8 501234\nBad Phone,phone@buyer.test,Phone Co,ES,030 901820`,
    )
    // The cells of a row that carry the "Not imported" warning, by what they hold
    const warned = (n: number, table: string) =>
      [...q(`table[data-slot="${table}"] tr[data-row-number="${n}"]`).querySelectorAll('td')]
        .filter((td) => td.textContent?.includes(previewEn.preview.notImported))
        .map((td) => td.textContent?.replace(previewEn.preview.notImported, ''))
    expect(warned(2, 'preview-desktop-table')).toEqual(['Atlantis'])
    expect(warned(3, 'preview-desktop-table')).toEqual(['030 901820'])
    await submitImport()
    expect([1, 2, 3].map((n) => warned(n, 'results-desktop-table'))).toEqual([[], ['Atlantis'], ['030 901820']])
    expect(await stored()).toEqual([
      imported('country@buyer.test', 'Bad Country', 'Country Co', null, '+468501234'),
      imported('good@buyer.test', 'Good Buyer', 'Good Co', 'NL', '+31207940100'),
      imported('phone@buyer.test', 'Bad Phone', 'Phone Co', 'ES', null),
    ])
  })

  it('the server refuses such a file too, stores no contact and lists row, field and a readable reason', async () => {
    const csv = 'email,name,company,country,phone\nok@buyer.test,Ok,Ok Co,NL,+31207940100\nc@buyer.test,C,C Co,Atlantis,\np@buyer.test,P,P Co,ES,030-901820'
    const res = await transport('/api/crm/contacts/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ csv, dataSource: 'Trade fair list' }),
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 'invalid_input' })
    expect(await stored()).toEqual([])
    expect(await companies()).toEqual([])

    const { activeImportJobId } = (await (await transport('/api/crm/contacts')).json()) as { activeImportJobId: string | null }
    expect(activeImportJobId, 'the refused import is listed in the directory').not.toBeNull()
    const { items } = (await (await transport(`/api/crm/contacts/import/${activeImportJobId}/failures`)).json()) as {
      items: { rowNumber: number; field: string; reason: string }[]
    }
    expect(items.map((r) => [r.rowNumber, r.field])).toEqual([
      [2, 'country'],
      [3, 'phone'],
    ])
    for (const { importFailures: copy } of [directoryEn, directoryZh]) {
      for (const item of items) {
        expect(copy.fields).toHaveProperty(item.field, expect.stringMatching(/\S/))
        expect(copy.reasons).toHaveProperty(item.reason, expect.stringMatching(/\S/))
      }
    }
    // The append-only audit log never holds a CSV cell.
    expect(await rows('SELECT id FROM audit_log WHERE tenant_id = $1 AND metadata::text ~ $2', [A, 'Atlantis|901820'])).toEqual([])
  })

  it('an existing contact keeps its values, and importing the same file again adds nothing', async () => {
    await existingContact(A, OWNER_A, 'known@buyer.test', 'Known Co', 'IT', '+390212345678')
    const [known] = await stored()
    const csv = `${HEADER}\nCara Weiss,cara@cara-gmbh.test,Cara GmbH,DE,+49 30 901820\nBlank Cells,known@buyer.test,,,`
    for (const expected of [
      ['imported', 'skipped_duplicate'],
      ['skipped_duplicate', 'skipped_duplicate'],
    ]) {
      await openImport(csv)
      await submitImport()
      expect(statuses()).toEqual(expected)
      expect(await stored()).toEqual([imported('cara@cara-gmbh.test', 'Cara Weiss', 'Cara GmbH', 'DE', '+4930901820'), known])
      expect(await companies()).toEqual(['Cara GmbH', 'Known Co'])
    }
  })

  it('two people of one company share it, and free-mailbox buyers each keep their own company', async () => {
    await openImport(
      `${HEADER}\nAnn,ann@delta-trade.test,Delta Trade,GB,\nBen,ben@delta-trade.test,Delta Trade,GB,\nEve,eve.buyer@gmail.com,Eve Imports,US,\nFay,fay.buyer@gmail.com,Fay Lighting,CA,`,
    )
    await submitImport()
    expect((await stored()).map((r) => [r.email, r.company, r.country])).toEqual([
      ['ann@delta-trade.test', 'Delta Trade', 'GB'],
      ['ben@delta-trade.test', 'Delta Trade', 'GB'],
      ['eve.buyer@gmail.com', 'Eve Imports', 'US'],
      ['fay.buyer@gmail.com', 'Fay Lighting', 'CA'],
    ])
    expect(await companies()).toEqual(['Delta Trade', 'Eve Imports', 'Fay Lighting'])
  })

  it('another workspace with the same buyer and company neither changes nor sees the import', async () => {
    await existingContact(B, OWNER_B, 'cara@cara-gmbh.test', 'Cara GmbH', 'AT', '+43112345678')
    const before = await stored(B)
    await openImport(`${HEADER}\nCara Weiss,cara@cara-gmbh.test,Cara GmbH,DE,+49 30 901820\nOnly Ours,ours@buyer.test,Ours Ltd,GB,+44 20 7946 0999`)
    await submitImport()
    expect(await stored(A)).toEqual([
      imported('cara@cara-gmbh.test', 'Cara Weiss', 'Cara GmbH', 'DE', '+4930901820'),
      imported('ours@buyer.test', 'Only Ours', 'Ours Ltd', 'GB', '+442079460999'),
    ])
    expect(await stored(B)).toEqual(before)
    expect(await companies(B)).toEqual(['Cara GmbH'])

    ctx.session = { tenantId: B, userId: OWNER_B }
    const listed = (await (await transport('/api/crm/contacts')).json()) as { items: { email: string; country: string }[] }
    expect(listed.items.map((c) => [c.email, c.country])).toEqual([['cara@cara-gmbh.test', 'AT']])
  })

  it('a notes column, which has nowhere to be stored, is marked as not imported', async () => {
    await openImport('Email,Company,Notes\ncara@cara-gmbh.test,Cara GmbH,Met at booth C1')
    await submitImport()
    expect(statuses()).toEqual(['imported'])
    expect(resultRow(1).textContent).toContain(`Met at booth C1${previewEn.preview.notImported}`)
  })

  // The upload page sends the file as it is, so these are the header names the merchant must write
  const UPLOAD_HEADER = 'name,email,company,country,phone'
  async function upload(csv: string) {
    const { default: UploadPage } = await import('@/app/customers/import/page')
    await open(UploadPage as never)
    await type('textarea', 'Trade fair list')
    await act(async () => {
      const picker = q<HTMLInputElement>('input[type="file"]')
      const file = new dom.File([csv], 'buyers.csv', { type: 'text/csv' })
      picker.files = Object.assign(new dom.FileList(), [file]) as unknown as FileList
      picker.dispatchEvent(new dom.Event('change', { bubbles: true }) as unknown as Event)
    })
    await act(async () => {
      const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === uploadEn.confirm)
      if (!button) throw new Error('No button to confirm the import')
      button.click()
    })
  }

  it('the plain upload page names every column it takes, and stores them', async () => {
    await upload(`${UPLOAD_HEADER}\nCara Weiss,cara@cara-gmbh.test,Cara GmbH,DE,+49 30 901820`)
    for (const copy of [uploadEn, uploadZh]) {
      for (const column of UPLOAD_HEADER.split(',')) expect(copy.instructions).toContain(column)
    }
    expect(host.textContent).toContain(uploadEn.instructions)
    await until(() => expect(q('[role="status"]').textContent).toContain('Imported 1'))
    expect(await stored()).toEqual([imported('cara@cara-gmbh.test', 'Cara Weiss', 'Cara GmbH', 'DE', '+4930901820')])
  })

  it('a file refused by the plain upload page names each bad row and field, without repeating cell values', async () => {
    await upload(
      `${UPLOAD_HEADER}\nGood Buyer,good@buyer.test,Good Co,NL,+31207940100\nBad Country,country@buyer.test,Country Co,Atlantis,\nBad Phone,phone@buyer.test,Phone Co,ES,030 901820`,
    )
    await until(() => expect(host.querySelector('[role="alert"] li')).not.toBeNull())
    expect([...host.querySelectorAll('[role="alert"] li')].map((li) => li.textContent)).toEqual([
      `Row 2: ${uploadEn.fields.country}. ${uploadEn.reasons.invalid_country}`,
      `Row 3: ${uploadEn.fields.phone}. ${uploadEn.reasons.invalid_phone}`,
    ])
    expect(q('[role="alert"]').textContent).not.toMatch(/Atlantis|901820|buyer\.test/)
    expect(await stored()).toEqual([])
  })
})
