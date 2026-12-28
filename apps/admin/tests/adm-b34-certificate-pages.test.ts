// @vitest-environment happy-dom
// Batch 34: the certificate details are recorded at the evidence step, shown with their state, and corrected. Real
// pages, routes and migrations.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/facts',
  useSearchParams: () => new URLSearchParams(),
}))

import { FactAdjudicateWorkbench } from '@/app/facts/adjudicate/fact-adjudicate-workbench'
import { CertificatesPanel } from '@/components/certificates-panel'
import { listFactCertificates } from '@/server/fact-certificates'
import { callFactRoute, openFactEvidenceDb } from './fact-evidence-fixture'

describe('certificate details on the fact pages', () => {
  let env: Awaited<ReturnType<typeof openFactEvidenceDb>>
  let host: HTMLDivElement
  let root: Root | null = null

  const settle = (check: () => void) =>
    vi.waitFor(
      async () => {
        await act(async () => {})
        check()
      },
      { timeout: 5_000 },
    )
  const open = async (locale: 'en' | 'zh-CN', page: ReactElement) => {
    await act(async () => root?.unmount())
    host?.remove()
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const props = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: page }
    await act(async () => root?.render(h(NextIntlClientProvider, props)))
  }
  const find = <T extends HTMLElement>(selector: string): T => {
    const el = host.querySelector<T>(selector) ?? document.querySelector<T>(selector)
    if (!el) throw new Error(`missing on the page: ${selector}`)
    return el
  }
  const set = (selector: string, value: string) =>
    act(async () => {
      const el = find<HTMLInputElement>(selector)
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
  const click = (selector: string) => act(async () => find(selector).click())

  beforeAll(async () => {
    env = await openFactEvidenceDb()
    ctx.getDb.mockResolvedValue(env.db)
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => callFactRoute(url, init))
  }, 120_000)
  afterAll(async () => {
    await act(async () => root?.unmount())
    vi.unstubAllGlobals()
    await env?.tdb.close()
  })

  it('records them with the confirmation, shows the state, and saves a correction', async () => {
    const ws = await env.workspace('certificate-pages')
    ctx.session = ws.OWNER
    const fileId = await env.file(ws, 'ce-report.pdf')
    const added = await callFactRoute('/api/merchant/facts', {
      method: 'POST',
      body: JSON.stringify({ subjectType: 'COMPANY', subjectId: null, attributeKey: 'cert_ce', value: { t: 'text', text: 'yes' }, validUntil: null }),
    })
    expect(added.status).toBeLessThan(300)

    await open('en', h(FactAdjudicateWorkbench, { locale: 'en' }))
    await settle(() => expect(host.querySelector('[data-certificate-fields]')).toBeTruthy())
    // the number is asked for once, in the evidence step
    expect(host.querySelector('[data-certificate-field="number"]')).toBeNull()
    await set('input[data-evidence-input]', 'CE-PAGE-001')
    await set('select[data-evidence-file]', fileId)
    await set('[data-certificate-field="holderName"]', 'My Factory')
    await set('[data-certificate-field="validUntil"]', '2099-01-31')
    await click('button[data-adjudicate-action="confirm"], button[data-adjudicate-action="adopt-a"]')
    await click('button[data-dialog-submit="confirm"]')
    let listed = await listFactCertificates(env.db, ws.OWNER)
    await vi.waitFor(async () => {
      await act(async () => {})
      listed = await listFactCertificates(env.db, ws.OWNER)
      expect(listed).toHaveLength(1)
    })
    expect(listed[0]?.record).toMatchObject({ number: 'CE-PAGE-001', holderName: 'My Factory', validUntil: '2099-01-31', state: 'waiting' })

    await open('zh-CN', h(CertificatesPanel, { items: listed, locale: 'zh-CN', canWrite: true, specNames: { cert_ce: 'CE' } }))
    expect(find('[data-certificate-state]').textContent).toBe('等待核对')
    await set('[data-certificate-field="number"]', 'CE-PAGE-002')
    await act(async () => find<HTMLFormElement>('form').requestSubmit())
    await settle(() => expect(host.textContent).toContain('已保存，等待核对。'))
    expect((await listFactCertificates(env.db, ws.OWNER))[0]?.record).toMatchObject({ number: 'CE-PAGE-002', state: 'waiting' })
  }, 60_000)

  it('names the field instead of dropping or sending details that cannot be saved', async () => {
    const ws = await env.workspace('certificate-fields')
    ctx.session = ws.OWNER
    const fileId = await env.file(ws, 'ul-report.pdf')
    await callFactRoute('/api/merchant/facts', {
      method: 'POST',
      body: JSON.stringify({ subjectType: 'COMPANY', subjectId: null, attributeKey: 'cert_ul', value: { t: 'text', text: 'yes' }, validUntil: null }),
    })
    await open('en', h(FactAdjudicateWorkbench, { locale: 'en' }))
    await settle(() => expect(host.querySelector('[data-certificate-fields]')).toBeTruthy())
    await set('input[data-evidence-input]', 'UL-PAGE-001')
    await set('select[data-evidence-file]', fileId)
    const confirmButton = 'button[data-adjudicate-action="confirm"], button[data-adjudicate-action="adopt-a"]'
    const dialog = () => host.querySelector('dialog[data-adjudicate-dialog="confirm"][open]')

    await set('[data-certificate-field="issuer"]', 'SGS')
    await click(confirmButton)
    expect(dialog()).toBeNull()
    expect(find('[data-certificate-problem="holder"]').getAttribute('role')).toBe('alert')
    expect(find('[data-certificate-field="holderName"]').getAttribute('aria-invalid')).toBe('true')
    expect(find<HTMLInputElement>('[data-certificate-field="issuer"]').value).toBe('SGS')

    await set('[data-certificate-field="holderName"]', 'My Factory')
    await set('[data-certificate-field="validFrom"]', '2030-05-01')
    await set('[data-certificate-field="validUntil"]', '2030-01-01')
    await click(confirmButton)
    expect(dialog()).toBeNull()
    expect(find('[data-certificate-problem="dates"]').textContent).toContain('valid from')
    expect(await listFactCertificates(env.db, ws.OWNER)).toHaveLength(0)
  }, 60_000)

  it('repairs a certification of a newly recognised kind that was confirmed without any file', async () => {
    const ws = await env.workspace('certificate-legacy')
    ctx.session = ws.OWNER
    await env.confirmed(ws, 'x_ukca', 'yes')
    const listed = await listFactCertificates(env.db, ws.OWNER)
    expect(listed).toMatchObject([{ attributeKey: 'x_ukca', record: null }])
    const fileId = await env.file(ws, 'ukca.pdf')
    const res = await callFactRoute(`/api/merchant/facts/${listed[0]?.factId}/certificate`, {
      method: 'POST',
      body: JSON.stringify({ certificate: { number: 'UKCA-001', holderName: 'My Factory', holderIsSelf: true }, sourceFileId: fileId }),
    })
    expect(res.status, await res.clone().text()).toBe(200)
    expect((await listFactCertificates(env.db, ws.OWNER))[0]?.record).toMatchObject({ number: 'UKCA-001', state: 'waiting' })
  }, 60_000)

  it('says a number alone stays off the website, carries it into the details, and says when the file is not scanned', async () => {
    const ws = await env.workspace('certificate-number-only')
    ctx.session = ws.OWNER
    const fileId = await env.file(ws, 'iso-report.pdf')
    await callFactRoute('/api/merchant/facts', {
      method: 'POST',
      body: JSON.stringify({ subjectType: 'COMPANY', subjectId: null, attributeKey: 'cert_iso_9001', value: { t: 'text', text: 'yes' }, validUntil: null }),
    })
    await open('en', h(FactAdjudicateWorkbench, { locale: 'en' }))
    await settle(() => expect(host.querySelector('[data-certificate-fields]')).toBeTruthy())
    await set('input[data-evidence-input]', 'ISO-ONLY-001')
    await set('select[data-evidence-file]', fileId)
    await click('button[data-adjudicate-action="confirm"], button[data-adjudicate-action="adopt-a"]')
    await click('button[data-dialog-submit="confirm"]')
    await settle(() => expect(find('[data-receipt-no-certificate]').textContent).toContain('stays off your website'))

    let listed = await listFactCertificates(env.db, ws.OWNER)
    expect(listed).toMatchObject([{ record: null, evidenceNumber: 'ISO-ONLY-001' }])
    await open('en', h(CertificatesPanel, { items: listed, locale: 'en', canWrite: true, specNames: {} }))
    expect(find<HTMLInputElement>('[data-certificate-field="number"]').value).toBe('ISO-ONLY-001')

    await set('[data-certificate-field="holderName"]', 'My Factory')
    await act(async () => find<HTMLFormElement>('form').requestSubmit())
    await settle(() => expect(host.textContent).toContain('waiting for check'))
    await env.sql("UPDATE source_file SET scan_status = 'PENDING' WHERE id = $1", [fileId])
    listed = await listFactCertificates(env.db, ws.OWNER)
    expect(listed[0]?.record).toMatchObject({ state: 'waiting', unscanned: true })
    await open('en', h(CertificatesPanel, { items: listed, locale: 'en', canWrite: true, specNames: {} }))
    expect(find('[data-certificate-unscanned]').textContent).toContain('virus')
  }, 60_000)
})
