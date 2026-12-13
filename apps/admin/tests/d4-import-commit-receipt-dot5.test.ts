// @vitest-environment node
// D4-06: only the component lives in the DOM fixture. Keep Node Request and the
// real import transaction; the first response is lost AFTER that transaction.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { act, createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import zh from '@/app/customers/import/zh-CN.json'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const path = '/api/crm/contacts/import'
const initial = 'name,email\r\nA,a@example.test\r\nB,b@example.test\r\nDuplicate,A@example.test\r\n'
const supplemental = 'name,email\r\nA2,a@example.test\r\nB2,b@example.test\r\nC,c@example.test\r\n'
const firstCounts = { imported: 2, skipped: 1 }
const nextCounts = { imported: 1, skipped: 2 }

it('联系人导入已提交却丢回执时提示先核实，不重发；显式补录只新增第三位联系人', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Expected the built-in DOM fixture')
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const tenantId = randomUUID()
    const userId = randomUUID()
    const db = createEntryDb(fixture.appDriver, 'admin')
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
        VALUES ('${tenantId}','sample-import','Demo Import','示例商户','MY','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','owner@example.test','Owner');
      INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','OWNER');`)
    currentSession.mockResolvedValue({ tenantId, userId })
    getDb.mockResolvedValue(db)

    // Reconcile in an independent read-only transaction, not from the transport's copy.
    const snapshot = () =>
      db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const contacts = await tx.query(
          'SELECT id,xmin::text AS revision,email,name,data_source,source,created_by FROM contact WHERE tenant_id=$1 ORDER BY email',
          [tenantId],
        )
        const audits = await tx.query("SELECT id,actor_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='contact.csv_import'", [tenantId])
        const messages = await tx.query('SELECT id FROM outbound_message WHERE tenant_id=$1', [tenantId])
        return { contacts: contacts.rows, audits: audits.rows, messages: messages.rows }
      })
    const env = await setup({ happyDOM: { url: origin } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('HTMLInputElement', dom.HTMLInputElement)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const { createRoot } = await import('react-dom/client')
      const { ContactImport } = await import('@/app/customers/import/contact-import')
      const { POST } = await import('@/app/api/crm/contacts/import/route')
      const receipts: unknown[] = []
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        if (input !== path || init?.mode !== 'same-origin' || init.method !== 'POST') throw new Error('Unexpected request')
        // In a browser the same-origin POST carries the document origin.
        const headers = new Headers(init.headers)
        headers.set('Origin', dom.location.origin)
        const response = await POST(new Request(new URL(path, dom.location.href), { ...init, headers }))
        receipts.push({ status: response.status, body: await response.clone().json() })
        if (receipts.length === 1) throw new TypeError('Fixture: response lost after commit')
        return response
      })
      vi.stubGlobal('fetch', transport)
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      try {
        await act(async () => root.render(createElement(ContactImport, { t: zh })))
        const submit = async (csv: string, dataSource: string, prior: number) => {
          const picker = host.querySelector<HTMLInputElement>('input[type=file]')
          const field = host.querySelector('textarea')
          const button = host.querySelector('button')
          const setValue = Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, 'value')?.set
          if (!picker || !field || !button || !setValue) throw new Error('Missing import controls')
          expect(button.disabled).toBe(true)
          expect(field.value).toBe('')
          await act(async () => {
            const file = new dom.File([csv], 'fixture.csv', { type: 'text/csv' })
            picker.files = Object.assign(new dom.FileList(), [file])
            picker.dispatchEvent(new dom.Event('change', { bubbles: true }))
            setValue.call(field, dataSource)
            field.dispatchEvent(new dom.Event('input', { bubbles: true }))
          })
          expect(button.disabled).toBe(false)
          expect(transport).toHaveBeenCalledTimes(prior)
          await act(async () => {
            button.click()
            await vi.waitFor(() => expect(receipts).toHaveLength(prior + 1), { timeout: 10_000 })
          })
          expect(transport).toHaveBeenCalledTimes(prior + 1)
          expect(button.disabled).toBe(true)
          expect(field.value).toBe('')
        }

        await submit(initial, 'Fixture A', 0)
        expect(receipts).toStrictEqual([{ status: 200, body: firstCounts }])
        expect(host.querySelector('[role=alert]')?.textContent).toBe(zh.unknown)
        expect(zh.unknown).toMatch(/先核实/)
        expect(host.querySelector('[role=status]')?.textContent).toBe('')
        const before = await snapshot()
        const contact = (name: string, data_source: string) => ({
          id: expect.any(String),
          revision: expect.any(String),
          name,
          email: name.toLowerCase() + '@example.test',
          source: 'IMPORT',
          data_source,
          created_by: userId,
        })
        expect(before.contacts).toStrictEqual([contact('A', 'Fixture A'), contact('B', 'Fixture A')])
        expect(before.audits).toStrictEqual([{ id: expect.any(String), actor_id: userId, metadata: firstCounts }])
        expect(before.messages).toStrictEqual([])
        expect(transport).toHaveBeenCalledTimes(1)

        await submit(supplemental, 'Fixture B', 1)
        expect(receipts).toStrictEqual([
          { status: 200, body: firstCounts },
          { status: 200, body: nextCounts },
        ])
        expect(host.querySelector('[role=alert]')).toBeNull()
        expect(host.querySelector('[role=status]')?.textContent).toBe('已导入 1，已跳过 2')
        const after = await snapshot()
        expect(after.contacts).toStrictEqual([...before.contacts, contact('C', 'Fixture B')])
        expect(after.audits).toHaveLength(2)
        expect(after.audits).toEqual(expect.arrayContaining([...before.audits, { id: expect.any(String), actor_id: userId, metadata: nextCounts }]))
        expect(after.messages).toStrictEqual([])
        expect(transport).toHaveBeenCalledTimes(2)
      } finally {
        await act(async () => root.unmount())
        host.remove()
      }
    } finally {
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    await fixture.close()
  }
}, 120_000)
