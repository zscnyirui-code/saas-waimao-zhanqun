// @vitest-environment happy-dom
// OPS-QUEUES-EXPORT-REAL: independent acceptance tests. The real pages are mounted on PGlite and every
// browser request is answered by the real route handler that owns its path (a missing route is a 404).
// 1. /kyb lists the stored cases waiting for review, and each one can be opened.
// 2. /staff-audit really exports: a CSV file, an audit entry, one entry per request key.
// 3. /compliance-map shows what is stored, never invented legal cases.
// 4. /compliance-registry offers the allowed data categories and says why a save was refused.

import { randomBytes, randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import SectionPage from '../src/app/[section]/page'
import ComplianceMapPage from '../src/app/compliance-map/page'
import ComplianceRegistryPage from '../src/app/compliance-registry/page'
import { toShortKybRef } from '../src/app/kyb/kyb-review-model'
import StaffAuditPage from '../src/app/staff-audit/page'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const SYSTEM = '00000000-0000-4000-8000-000000000000'
const ADMIN = 'e5000000-0000-4000-8000-000000000501'
const FINANCE = 'e5000000-0000-4000-8000-000000000502'
const CASE_REVIEW = 'a5110000-0000-4000-8000-000000000501'
const CASE_INFO = 'b5110000-0000-4000-8000-000000000502'
const CASE_DRAFT = 'c5110000-0000-4000-8000-000000000503'
const ORIGIN = 'https://ops.example.test'
const API_DIR = join(dirname(fileURLToPath(import.meta.url)), '../src/app/api')

const { dbMock, token } = vi.hoisted(() => ({ dbMock: vi.fn(), token: { value: '' } }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE ? { name, value: token.value } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`)
  },
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let fx: TestDb
let tokens: { admin: string; finance: string }

type Tx = { query: <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> }

/** Fixture and check access as the platform role; the code under test only ever sees the ops entry. */
async function sql<R = Record<string, unknown>>(text: string, params: unknown[] = [], staffId = ADMIN): Promise<R[]> {
  return fx.admin.transaction(async (raw) => {
    const tx = raw as unknown as Tx
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("SELECT set_config('app.staff_id',$1,true), set_config('app.access_reason','Acceptance test fixture',true)", [staffId])
    return (await tx.query<R>(text, params)).rows
  })
}

async function addTenant(name: string, slug: string): Promise<string> {
  const id = randomUUID()
  await sql(
    "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,$3,$3,'MY','lighting','1.0','ACTIVE')",
    [id, slug, name],
  )
  return id
}

async function addSubmittedCase(caseId: string, name: string, slug: string): Promise<void> {
  const tenantId = await addTenant(name, slug)
  const owner = randomUUID()
  await sql("INSERT INTO kyb_case(id,tenant_id,status) VALUES ($1,$2,'NOT_SUBMITTED')", [caseId, tenantId], SYSTEM)
  await sql(
    "INSERT INTO beneficial_owner(id,tenant_id,case_id,full_name,is_ubo,ownership_pct,nationality,residence_country) VALUES ($1,$2,$3,'QA Owner',true,100,'MY','MY')",
    [owner, tenantId, caseId],
    SYSTEM,
  )
  await sql(
    "INSERT INTO kyb_document(tenant_id,case_id,doc_type,storage_key,file_name,mime_type,size_bytes,sha256) VALUES ($1,$2,'REGISTRATION_CERT',$3,'reg.pdf','application/pdf',16384,repeat('b',64))",
    [tenantId, caseId, `qa/${slug}/reg.pdf`],
    SYSTEM,
  )
  await sql(
    "UPDATE kyb_case SET status='IN_REVIEW',registration_country='MY',registration_no=$2,legal_name=$3,legal_representative='QA Owner',registered_address='QA Test Address',risk_level='MEDIUM' WHERE id=$1",
    [caseId, `TEST-REG-${slug}`, name],
    SYSTEM,
  )
}

beforeAll(async () => {
  const key = randomBytes(32).toString('hex')
  vi.stubEnv('OPS_SESSION_SECRET', key)
  vi.stubEnv('APP_PROFILE', 'local')
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  dbMock.mockResolvedValue(createEntryDb(fx.appDriver, 'ops'))
  for (const [id, email, role] of [
    [ADMIN, 'qa-admin@example.test', 'PLATFORM_ADMIN'],
    [FINANCE, 'qa-finance@example.test', 'FINANCE_OPS'],
  ]) {
    await sql("INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,$2,'QA Operator',now())", [id, email], SYSTEM)
    await sql('INSERT INTO staff_account(user_id,role) VALUES ($1,$2)', [id, role], SYSTEM)
  }
  const iat = Math.floor(Date.now() / 1000)
  const sign = (staffId: string, email: string, role: 'OPS_SUPER_ADMIN' | 'OPS_READONLY') =>
    signOpsSession({ staffId, email, role, mfaVerified: true, iat, exp: iat + 3600 }, key)
  tokens = {
    admin: await sign(ADMIN, 'qa-admin@example.test', 'OPS_SUPER_ADMIN'),
    finance: await sign(FINANCE, 'qa-finance@example.test', 'OPS_READONLY'),
  }
  token.value = tokens.admin
}, 180_000)

afterAll(async () => {
  await fx?.close()
  vi.unstubAllEnvs()
})

// ---------- browser ----------

interface SentRequest {
  readonly method: string
  readonly url: string
  readonly body: string | null
  readonly status: number
}

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

/** Finds the route file that owns a path, exact segments before [param] segments, as Next does. */
async function dispatch(method: string, url: string, body: string | null): Promise<Response> {
  const target = new URL(url, ORIGIN)
  const parts = target.pathname.split('/').filter(Boolean).slice(1)
  const candidates = readdirSync(API_DIR, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('route.ts'))
    .map((file) => ({ file, segments: relative('.', dirname(file)).split('/') }))
    .filter(({ segments }) => segments.length === parts.length && segments.every((s, i) => s.startsWith('[') || s === parts[i]))
    .sort((a, b) => a.segments.filter((s) => s.startsWith('[')).length - b.segments.filter((s) => s.startsWith('[')).length)
  const match = candidates[0]
  if (!match) return new Response('{}', { status: 404 })
  const mod = (await import(/* @vite-ignore */ join(API_DIR, match.file))) as Record<string, Handler | undefined>
  const handler = mod[method]
  if (!handler) return new Response('{}', { status: 405 })
  const params = Object.fromEntries(match.segments.flatMap((s, i) => (s.startsWith('[') ? [[s.slice(1, -1), decodeURIComponent(parts[i] ?? '')]] : [])))
  // The DOM Request drops the browser-controlled Origin header; restore what the server would receive.
  const headers = new Headers({ origin: ORIGIN, ...(body === null ? {} : { 'content-type': 'application/json' }) })
  const request = new Request(target.href, { method, ...(body === null ? {} : { body }) })
  Object.defineProperty(request, 'headers', { value: headers })
  return handler(request, { params: Promise.resolve(params) })
}

let cleanup: (() => Promise<void>) | null = null
afterEach(async () => {
  await cleanup?.()
  cleanup = null
  token.value = tokens.admin
})

async function mount(page: Promise<React.ReactNode>) {
  const host = document.createElement('div')
  document.body.append(host)
  const root: Root = createRoot(host)
  const sent: SentRequest[] = []
  const files: { name: string; text: string }[] = []
  const blobs = new Map<string, Blob>()
  const reading: Promise<void>[] = []

  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      const body = typeof init?.body === 'string' ? init.body : null
      const response = await dispatch(method, String(input), body)
      sent.push({ method, url: String(input), body, status: response.status })
      return response
    }),
  )
  const spies = [
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      const url = `blob:${ORIGIN}/${randomUUID()}`
      blobs.set(url, blob as Blob)
      return url
    }),
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {}),
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) {
      const blob = blobs.get(this.href)
      if (blob) reading.push(blob.text().then((text) => void files.push({ name: this.download, text })))
    }),
    vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '')
    }),
    vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function close(this: HTMLDialogElement) {
      this.removeAttribute('open')
      this.dispatchEvent(new Event('close'))
    }),
  ]
  cleanup = async () => {
    await act(async () => root.unmount())
    host.remove()
    for (const spy of spies) spy.mockRestore()
    vi.unstubAllGlobals()
  }
  const element = await page
  await act(async () => root.render(element))
  await settle()
  return { host, sent, files, settle }

  async function settle() {
    await act(async () => {
      for (let i = 0; i < 15; i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
      await Promise.all(reading)
    })
  }
}

function must<T extends Element>(host: Element, selector: string): T {
  const found = host.querySelector<T>(selector)
  if (!found) throw new Error(`not on the page: ${selector}`)
  return found
}

function type(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

const submit = (form: Element) => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))

// ---------- 1. KYB queue ----------

describe('/kyb review queue', () => {
  beforeAll(async () => {
    await addSubmittedCase(CASE_REVIEW, 'Queue Alpha Lighting', 'queue-alpha')
    await addSubmittedCase(CASE_INFO, 'Queue Beta Lighting', 'queue-beta')
    await sql(
      "UPDATE kyb_case SET status='NEEDS_INFO',decided_by=$2,decided_at=now(),decision_reason='Customs declaration missing' WHERE id=$1",
      [CASE_INFO, ADMIN],
      SYSTEM,
    )
    await sql("INSERT INTO kyb_case(id,tenant_id,status) VALUES ($1,$2,'NOT_SUBMITTED')", [CASE_DRAFT, await addTenant('Queue Draft Lighting', 'queue-draft')])
  }, 60_000)

  it('lists every case waiting for review with a link that opens it', async () => {
    const { host } = await mount(SectionPage({ params: Promise.resolve({ section: 'kyb' }) }))
    for (const [caseId, company] of [
      [CASE_REVIEW, 'Queue Alpha Lighting'],
      [CASE_INFO, 'Queue Beta Lighting'],
    ]) {
      const link = host.querySelector(`table a[href="/kyb/${caseId}"]`)
      expect(link, `${company} has no link in the queue`).not.toBeNull()
      expect(link?.closest('tr')?.textContent).toContain(company)
      expect(link?.textContent?.trim()).toBe(toShortKybRef(caseId ?? ''))
    }
    expect(host.textContent).not.toContain('No KYB or high-risk payout tickets match')
    expect(host.textContent).not.toContain('Queue Draft Lighting')
    expect(host.querySelector(`a[href="/kyb/${CASE_DRAFT}"]`)).toBeNull()
  })

  it('counts the cases held for a supplement', async () => {
    const { host } = await mount(SectionPage({ params: Promise.resolve({ section: 'kyb' }) }))
    const label = [...host.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent?.trim() === 'Supplement Requested · Held')
    const numberIn = (el: Element | null) =>
      [...(el?.querySelectorAll('*') ?? [])].find((n) => n.children.length === 0 && /^\d+$/.test(n.textContent?.trim() ?? ''))
    let card = label?.parentElement ?? null
    while (card && !numberIn(card)) card = card.parentElement
    expect(numberIn(card)?.textContent?.trim()).toBe('1')
  })

  it('does not call a connected source pending', async () => {
    const { host } = await mount(SectionPage({ params: Promise.resolve({ section: 'kyb' }) }))
    expect(host.textContent).not.toContain('pending connection')
  })

  it('says how many cases there are when only the oldest 20 are listed', async () => {
    for (let i = 0; i < 19; i += 1) await addSubmittedCase(randomUUID(), `Queue Extra ${i}`, `queue-extra-${i}`)
    const { host } = await mount(SectionPage({ params: Promise.resolve({ section: 'kyb' }) }))
    expect(host.textContent).toContain('20 of 21')
  }, 60_000)
})

// ---------- 2. Audit export ----------

const exportEntries = (reason: string) =>
  sql<{ id: string; staff_id: string | null; actor_id: string | null }>(
    "SELECT id::text, staff_id::text, actor_id::text FROM audit_log WHERE action='DATA_EXPORT' AND access_reason=$1",
    [reason],
  )

describe('/staff-audit "Record Audit & Export CSV"', () => {
  beforeAll(async () => {
    for (const [action, reason] of [
      ['TICKET_NOTE', 'Ticket note kept in the export'],
      ['TENANT_UNFREEZE', 'Unfreeze outside the filter'],
    ]) {
      await sql(
        `INSERT INTO audit_log(actor_type,actor_id,action,target_type,access_reason,request_id,metadata)
         VALUES ('STAFF',$1,$2,'ticket',$3,$4,'{}'::jsonb)`,
        [ADMIN, action, reason, `req_${randomUUID().slice(0, 8)}`],
      )
    }
  }, 60_000)

  async function exportWith(view: Awaited<ReturnType<typeof mount>>, reason: string) {
    await act(async () => must<HTMLButtonElement>(view.host, 'button[data-staff-audit-action="open-export"]').click())
    await act(async () => type(must<HTMLTextAreaElement>(view.host, 'textarea[data-audit-export-reason]'), reason))
    await act(async () => void submit(must(view.host, 'form[data-audit-export-form]')))
    await view.settle()
  }

  it('saves the filtered entries as a CSV file, records who exported and why, and shows the receipt', async () => {
    const reason = 'Quarterly review of ticket notes'
    const view = await mount(StaffAuditPage({ searchParams: Promise.resolve({ actionType: 'TICKET_NOTE' }) }))
    await exportWith(view, reason)

    expect(view.files).toHaveLength(1)
    expect(view.files[0]?.name).toMatch(/^ops-staff-audit-\d{8}\.csv$/)
    expect(view.files[0]?.text).toContain('occurred_at_malaysia,operator_ref')
    expect(view.files[0]?.text).toContain('Ticket note kept in the export')
    expect(view.files[0]?.text).not.toContain('Unfreeze outside the filter')

    const stored = await exportEntries(reason)
    expect(stored).toHaveLength(1)
    expect(stored[0]?.staff_id ?? stored[0]?.actor_id).toBe(ADMIN)
    expect(must(view.host, '[data-audit-export-receipt]').textContent).toContain(view.files[0]?.name)
  })

  it('records one export when the same request arrives again', async () => {
    const reason = 'Export repeated by a flaky network'
    const view = await mount(StaffAuditPage({}))
    await exportWith(view, reason)
    const post = view.sent.find((request) => request.method === 'POST')
    if (!post) throw new Error('the export sent no request to the server')
    expect(post.status).toBeLessThan(300)
    for (let i = 0; i < 2; i += 1) expect((await dispatch('POST', post.url, post.body)).status).toBeLessThan(300)
    expect(await exportEntries(reason)).toHaveLength(1)
  })

  it('refuses the same request key with another reason or other filters', async () => {
    const reason = 'Export whose key is reused'
    const view = await mount(StaffAuditPage({}))
    await exportWith(view, reason)
    const post = view.sent.find((request) => request.method === 'POST')
    if (!post?.body) throw new Error('the export sent no request to the server')
    const sentBody = JSON.parse(post.body) as { filters: Record<string, string> }
    for (const change of [{ reason: 'A different reason' }, { filters: { ...sentBody.filters, actionType: 'TICKET_NOTE' } }]) {
      const response = await dispatch('POST', post.url, JSON.stringify({ ...sentBody, ...change }))
      expect(response.status).toBe(409)
      expect(await response.text()).not.toContain('occurred_at_malaysia')
    }
  })

  it('writes the CSV with a UTF-8 byte order mark', async () => {
    const view = await mount(StaffAuditPage({}))
    await exportWith(view, 'Export opened in a spreadsheet')
    const blob = vi.mocked(URL.createObjectURL).mock.calls.at(-1)?.[0] as Blob
    expect([...new Uint8Array(await blob.arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
  })

  it('exports every matching row beyond the first 100, and says when the 5,000 limit cuts it off', async () => {
    const addRows = (from: number, to: number) =>
      sql(
        `INSERT INTO audit_log(actor_type,actor_id,action,target_type,access_reason,request_id,metadata,created_at)
         SELECT 'STAFF',$1,'TENANT_UNFREEZE','ticket','Bulk row ' || i,'req_bulk_' || i,'{}'::jsonb, now() - i * interval '1 second'
           FROM generate_series($2::int,$3::int) AS i`,
        [ADMIN, from, to],
      )
    const exportUnfreezes = async (reason: string) => {
      const view = await mount(StaffAuditPage({ searchParams: Promise.resolve({ actionType: 'TENANT_UNFREEZE' }) }))
      await act(async () => must<HTMLButtonElement>(view.host, 'button[data-staff-audit-action="open-export"]').click())
      await act(async () => type(must<HTMLTextAreaElement>(view.host, 'textarea[data-audit-export-reason]'), reason))
      await act(async () => void submit(must(view.host, 'form[data-audit-export-form]')))
      await vi.waitFor(() => expect(view.sent.some((request) => request.method === 'POST')).toBe(true), { timeout: 120_000, interval: 200 })
      await view.settle()
      const receipt = must(view.host, '[data-audit-export-receipt]').textContent ?? ''
      const rows = (view.files[0]?.text.trim().split('\n').length ?? 1) - 1
      const post = view.sent.find((request) => request.method === 'POST')
      const reply = (await (await dispatch('POST', post?.url ?? '', post?.body ?? null)).json()) as Record<string, unknown>
      await cleanup?.()
      cleanup = null
      return { receipt, rows, reply }
    }

    await addRows(1, 250)
    const all = await exportUnfreezes('Export of more than one page')
    expect(all.rows).toBe(251)
    expect(all.receipt).not.toContain('5,000')
    expect(all.reply).toMatchObject({ rowCount: 251, truncated: false })

    await addRows(251, 5005)
    const cut = await exportUnfreezes('Export beyond the limit')
    expect(cut.rows).toBe(5000)
    expect(cut.receipt).toContain('5,000')
    expect(cut.reply).toMatchObject({ rowCount: 5000, truncated: true })
  }, 400_000)

  it('refuses a read-only role: 403, nothing stored, no file, and the dialog says so', async () => {
    const reason = 'Export by a read-only account'
    const view = await mount(StaffAuditPage({}))
    token.value = tokens.finance
    await exportWith(view, reason)
    expect(view.sent.filter((request) => request.method === 'POST').map((request) => request.status)).toEqual([403])
    expect(must(view.host, '[data-audit-export-error]').textContent?.trim()).toBeTruthy()
    expect(view.host.querySelector('[data-audit-export-receipt]')).toBeNull()
    expect(view.files).toHaveLength(0)
    expect(await exportEntries(reason)).toHaveLength(0)
  })
})

// ---------- 3. Compliance map ----------

/** Text of the page with every tab opened once. */
async function readAllTabs(host: HTMLElement): Promise<string> {
  let text = host.textContent ?? ''
  for (let i = 0; i < host.querySelectorAll('[role="tab"]').length; i += 1) {
    await act(async () => host.querySelectorAll<HTMLElement>('[role="tab"]')[i]?.click())
    text += `\n${host.textContent ?? ''}`
  }
  return text
}

const INVENTED = [
  'Nordic Commercial Luminaire',
  'Apex Commercial Kitchen',
  'Pacific Precision Valves',
  'Buyer Inquiry & Business Card',
  'Postmark Transactional',
  'dpo@platform-compliance.example',
]

describe('/compliance-map', () => {
  it('shows no invented cases, data categories or vendors while nothing is stored', async () => {
    const { host } = await mount(ComplianceMapPage({}))
    const text = await readAllTabs(host)
    expect(INVENTED.filter((sample) => text.includes(sample))).toEqual([])
    expect(host.querySelector('[data-ops-compliance-map-root]')).not.toBeNull()
  })

  it('shows the stored copyright notice, processing activity and subprocessor', async () => {
    const tenantId = await addTenant('Stored Notice Lighting', 'stored-notice')
    await sql(
      `INSERT INTO abuse_report(tenant_id,source,category,target_url,description,reporter_email,dedupe_key)
       VALUES ($1,'SITE_FOOTER','COPYRIGHT','https://stored-notice.example.test/products/pendant-7','Catalogue photo copied','claimant.private@example.test','map-notice-0001')`,
      [tenantId],
    )
    await sql(
      `INSERT INTO processing_activity(code,version,name,purpose,legal_basis,data_categories,data_subjects,locations,effective_from,created_by)
       VALUES ('stored_quotes',1,'Stored quotation handling','Answer buyer requests','CONTRACT','{PERSONAL}','{BUYER}','{SG}',now() - interval '1 day',$1)`,
      [ADMIN],
    )
    await sql(
      `INSERT INTO subprocessor(code,version,name,purpose,data_levels,locations,announced_at,effective_from,created_by)
       VALUES ('stored_mail',1,'Stored Mail Vendor','Deliver notices','{PERSONAL}','{DE}',now() - interval '40 days',now() - interval '5 days',$1)`,
      [ADMIN],
    )
    const { host } = await mount(ComplianceMapPage({}))
    const text = await readAllTabs(host)
    const stored = ['Stored Notice Lighting', '/products/pendant-7', 'Stored quotation handling', 'Stored Mail Vendor']
    expect(
      stored.filter((entry) => !text.includes(entry)),
      'stored but not shown',
    ).toEqual([])
    expect(INVENTED.filter((sample) => text.includes(sample))).toEqual([])
    expect(text.includes('claimant.private@example.test'), 'complainant address must stay masked').toBe(false)
  })
})

// ---------- 4. Compliance registry ----------

const DATA_LEVELS = ['PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED']

describe('/compliance-registry', () => {
  /** Works for a (multiple) select or for checkboxes named dataCategories. */
  async function chooseCategories(host: HTMLElement, wanted: readonly string[]) {
    const select = host.querySelector<HTMLSelectElement>('select[name="dataCategories"]')
    const boxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][name="dataCategories"]')]
    const offered = (select ? [...select.options].map((o) => o.value) : boxes.map((b) => b.value)).filter(Boolean)
    expect(offered, 'data categories must be offered as choices').toEqual(DATA_LEVELS)
    if (select) {
      await act(async () => {
        for (const option of select.options) option.selected = wanted.includes(option.value)
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
      return
    }
    for (const box of boxes) if (box.checked !== wanted.includes(box.value)) await act(async () => box.click())
  }

  async function fillAndSave(view: Awaited<ReturnType<typeof mount>>, values: Record<string, string>, categories: readonly string[]) {
    const form = must<HTMLFormElement>(view.host, 'form:has([name="effectiveFromIso"])')
    await chooseCategories(view.host, categories)
    const basis = [...form.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'LEGAL_OBLIGATION'))
    if (!basis) throw new Error('legal basis select missing')
    await act(async () => type(basis, 'CONTRACT'))
    for (const [name, value] of Object.entries(values)) await act(async () => type(must<HTMLInputElement>(form, `input[name="${name}"]`), value))
    await act(async () => void submit(form))
    await view.settle()
  }

  const notice = (host: HTMLElement) => [...host.querySelectorAll('[role="status"],[role="alert"]')].map((el) => el.textContent).join(' ')
  const versions = (code: string) =>
    sql<{ version: number; data_categories: string[] }>('SELECT version, data_categories FROM processing_activity WHERE code=$1 ORDER BY version', [code])
  const base = {
    name: 'Registry flow activity',
    purpose: 'Handle quotation requests',
    dataSubjects: 'BUYER',
    locations: 'SG',
    effectiveFromIso: '2026-12-10T00:00:00.000Z',
    reason: 'Registry flow acceptance',
  }

  it('stores a new activity with the categories chosen from the allowed list', async () => {
    const view = await mount(ComplianceRegistryPage({}))
    await fillAndSave(view, { ...base, code: 'flow_new' }, ['PERSONAL', 'RESTRICTED'])
    const stored = await versions('flow_new')
    expect(stored).toHaveLength(1)
    expect([...(stored[0]?.data_categories ?? [])].sort()).toEqual(['PERSONAL', 'RESTRICTED'])
    expect(notice(view.host)).toContain('Persisted version read back successfully.')
    expect(view.host.textContent).toContain('Registry flow activity')
  })

  it('names the unknown subprocessor when the save is refused, keeping what was typed', async () => {
    const view = await mount(ComplianceRegistryPage({}))
    await fillAndSave(view, { ...base, code: 'flow_vendor', subprocessorCodes: 'nosuch_vendor' }, ['PERSONAL'])
    expect(view.sent.filter((r) => r.method === 'POST').map((r) => r.status)).toEqual([422])
    expect(notice(view.host)).toContain('nosuch_vendor')
    expect(must<HTMLInputElement>(view.host, 'input[name="code"]').value).toBe('flow_vendor')
    expect(await versions('flow_vendor')).toHaveLength(0)
  })

  it('says from when a new version may start when it begins before the previous one', async () => {
    await sql(
      `INSERT INTO processing_activity(code,version,name,purpose,legal_basis,data_categories,data_subjects,effective_from,created_by)
       VALUES ('flow_early',1,'Earlier activity','Purpose','CONTRACT','{PERSONAL}','{BUYER}','2026-12-20T00:00:00Z',$1)`,
      [ADMIN],
    )
    const view = await mount(ComplianceRegistryPage({}))
    await fillAndSave(view, { ...base, code: 'flow_early' }, ['PERSONAL'])
    expect(view.sent.filter((r) => r.method === 'POST').map((r) => r.status)).toEqual([409])
    expect(notice(view.host)).toContain('2026-12-20')
    expect(await versions('flow_early')).toHaveLength(1)
  })
})
