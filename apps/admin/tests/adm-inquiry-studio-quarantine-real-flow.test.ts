// D-53: the reply studio shows an inquiry held for review as quarantined, as the inbox does, with the step in its timeline,
// both right after the click and after a reload. Real page loader, routes and migrations; the real page in a browser DOM.
// @vitest-environment happy-dom
import { act, createElement, isValidElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('@/components/app-shell', () => ({ AppShell: (props: { children: ReactNode }) => props.children }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

import { GET as readDeliveries } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/route'
import { GET as readEvents } from '@/app/api/merchant/inquiries/[inquiryId]/events/route'
import { PATCH as patchInquiry } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import InquiryStudioPage from '@/app/inquiries/studio/page'

type Snapshot = Parameters<typeof InquiryStudioWorkbench>[0]['initialSnapshot']

const ORIGIN = 'https://admin.neutral-host.test'
let tdb: TestDb
let root: Root | null = null

const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false
  }
  tdb = await createTestDb()
  ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  const [tenant] = await sql<{ id: string }>(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ('studio-hold', 'hold', 'hold', 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
  )
  const [user] = await sql<{ id: string }>(`INSERT INTO user_account (email, display_name) VALUES ('owner@studio-hold.test', 'Owner') RETURNING id`)
  ctx.session = { tenantId: tenant?.id ?? '', userId: user?.id ?? '' }
  await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [ctx.session.tenantId, ctx.session.userId])
  await sql(
    `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, message, status, assignee_id)
     VALUES ($1, 'WEB_FORM', 'Anna Weber', 'anna@lumen-trade.example', 'Need 500 LED panels', 'IN_PROGRESS', $2)`,
    [ctx.session.tenantId, ctx.session.userId],
  )
  const handlers: Record<string, unknown> = { deliveries: readDeliveries, events: readEvents }
  vi.stubGlobal('fetch', (path: string, init: { method?: string; body?: string } = {}) => {
    const [, id = '', part = ''] = /inquiries\/([^/]+)\/?(.*)$/.exec(path) ?? []
    const handler = (init.method === 'PATCH' ? patchInquiry : handlers[part]) as (r: Request, c: object) => Promise<Response>
    const request = new Request(`${ORIGIN}${path}`, init)
    request.headers.set('origin', ORIGIN)
    return handler(request, { params: Promise.resolve({ inquiryId: id }) })
  })
}, 180_000)
afterAll(async () => {
  await act(async () => root?.unmount())
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await tdb?.close()
})

function snapshotOf(node: unknown): Snapshot {
  if (Array.isArray(node)) return node.map(snapshotOf).find(Boolean)
  if (!isValidElement(node)) return undefined
  const props = node.props as { initialSnapshot?: Snapshot; children?: unknown }
  return props.initialSnapshot ?? snapshotOf(props.children)
}

/** What a member sees after (re)loading the page. */
async function open() {
  await act(async () => root?.unmount())
  document.body.innerHTML = '<div id="app"></div>'
  root = createRoot(document.getElementById('app') as HTMLElement)
  const initialSnapshot = snapshotOf(await InquiryStudioPage())
  await act(async () => root?.render(createElement(InquiryStudioWorkbench, { locale: 'en', initialSnapshot })))
}
const state = () => document.querySelector('[data-inq-state]')?.getAttribute('data-inq-state')
const timeline = () => document.querySelector('[data-events-timeline]')?.textContent ?? ''
async function press(selector: string) {
  const button = document.querySelector<HTMLButtonElement>(selector)
  if (!button) throw new Error(`no ${selector}`)
  await act(async () => button.click())
}

it('shows a quarantined inquiry as quarantined, with the step in the timeline, before and after a reload', async () => {
  await open()
  await press('[data-studio-action="open-quarantine-dialog"]')
  await press('dialog[data-dialog-kind="confirm-quarantine"] [data-dialog-confirm]')
  await vi.waitFor(() => expect(timeline()).toContain('IN_PROGRESS > QUARANTINED'))
  expect(state()).toBe('quarantine')

  await open()
  expect(state()).toBe('quarantine')
  expect(document.querySelector('[data-inq-state-card="spam"]')).toBeNull()
  await vi.waitFor(() => expect(timeline()).toContain('IN_PROGRESS > QUARANTINED'))
})
