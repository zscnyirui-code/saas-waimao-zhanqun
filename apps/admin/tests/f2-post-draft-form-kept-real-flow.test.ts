// @vitest-environment happy-dom
// F2-04 /marketing/posts: withdrawing an old draft must not throw away the text being written in the form above it.
// The rendered page talks to the real route handlers on migrated tables through the `admin` database entry; only the session is supplied.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Person = { tenantId: string; userId: string }
const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { PUT } from '@/app/api/merchant/social-post-drafts/[draftId]/route'
import { GET, POST } from '@/app/api/merchant/social-post-drafts/route'
import { PostDrafts } from '@/app/marketing/posts/post-drafts'

const ORIGIN = 'https://admin.neutral-host.test'

describe('post drafts keep what the merchant is writing', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root | null = null
  let started = 0
  let pending = 0
  const people: Record<string, Person> = {}

  const send = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const request = new Request(ORIGIN + path, {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json' },
      ...(typeof init.body === 'string' ? { body: init.body } : {}),
    })
    // The browser adds Origin itself; the DOM Request constructor drops it when a script passes it.
    request.headers.set('origin', ORIGIN)
    const draftId = path.match(/^\/api\/merchant\/social-post-drafts\/([^/]+)$/)?.[1]
    if (draftId && request.method === 'PUT') return PUT(request, { params: Promise.resolve({ draftId }) })
    if (path === '/api/merchant/social-post-drafts' && request.method === 'POST') return POST(request)
    if (path === '/api/merchant/social-post-drafts' && request.method === 'GET') return GET()
    return new Response(null, { status: 404 })
  }
  const as = (who: string) => {
    const found = people[who]
    if (!found) throw new Error(who)
    ctx.session = found
  }
  /** Waits until every request the page made has been answered and drawn. */
  const settle = async () => {
    let quiet = 0
    for (let i = 0; i < 400; i += 1) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10))
      })
      quiet = started > 0 && pending === 0 ? quiet + 1 : 0
      if (quiet >= 3) return
    }
    throw new Error(`page did not settle: ${host.textContent}`)
  }
  const close = async () => {
    const current = root
    root = null
    if (current) await act(async () => current.unmount())
    host?.remove()
  }
  const open = async (who: string, locale: 'en' | 'zh-CN' = 'en') => {
    await close()
    as(who)
    started = 0
    host = document.createElement('div')
    document.body.append(host)
    const next = createRoot(host)
    root = next
    await act(async () => next.render(h(PostDrafts, { locale })))
    await settle()
  }
  const field = <E extends HTMLElement>(selector: string): E => {
    const found = host.querySelector<E>(selector)
    if (!found) throw new Error(`${selector} is not on the page: ${host.textContent}`)
    return found
  }
  const type = async (selector: string, value: string) => {
    const input = field<HTMLTextAreaElement>(selector)
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set?.call(input, value)
      input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
    })
  }
  const form = () => ({
    platform: field<HTMLSelectElement>('#draft-platform').value,
    plannedAt: field<HTMLInputElement>('#draft-planned').value,
    body: field<HTMLTextAreaElement>('#draft-body').value,
  })
  const press = async (name: string, inDraft?: string) => {
    const scope = inDraft ? [...host.querySelectorAll('[data-draft-status]')].find((li) => li.textContent?.includes(inDraft)) : host
    const button = [...(scope?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === name)
    if (!button) throw new Error(`no "${name}" button: ${host.textContent}`)
    await act(async () => button.click())
    await settle()
  }
  const write = async (who: string, body: string) => {
    as(who)
    const res = await send('/api/merchant/social-post-drafts', { method: 'POST', body: JSON.stringify({ platform: 'LINKEDIN', body, plannedAt: null }) })
    expect(res.status).toBe(201)
  }
  const stored = async (who: string) => {
    as(who)
    const { drafts } = (await (await GET()).json()) as { drafts: { platform: string; body: string; status: string }[] }
    return drafts.map((d) => `${d.status} ${d.platform} ${d.body}`).sort()
  }

  beforeAll(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      started += 1
      pending += 1
      try {
        return await send(input, init)
      } finally {
        pending -= 1
      }
    })
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      for (const slug of ['acme', 'other']) {
        const tenantId = await one(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        for (const role of ['EDITOR', 'SALES']) {
          const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${role.toLowerCase()}@${slug}.test`])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
          people[`${slug}:${role}`] = { tenantId, userId }
        }
      }
    })
  }, 120_000)

  afterEach(close)
  afterAll(async () => {
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('keeps a new post in the form when an older draft is withdrawn, and saves it afterwards', async () => {
    await write('acme:EDITOR', 'Old lamp post')
    await write('other:EDITOR', 'Old lamp post')
    await open('acme:EDITOR')
    const writing = { platform: 'FACEBOOK', plannedAt: '2027-01-05T09:30', body: 'Our new street lamp passed the salt spray test' }
    await type('#draft-platform', writing.platform)
    await type('#draft-planned', writing.plannedAt)
    await type('#draft-body', writing.body)
    expect(form()).toEqual(writing)

    await press('Withdraw', 'Old lamp post')
    expect(host.querySelector('[data-draft-counts]')?.textContent).toBe('Drafts 0 · Withdrawn 1')
    expect(form()).toEqual(writing)

    await press('Save draft')
    expect(await stored('acme:EDITOR')).toEqual([`DRAFT FACEBOOK ${writing.body}`, 'WITHDRAWN LINKEDIN Old lamp post'])
    // The other workspace's draft with the same text is untouched.
    expect(await stored('other:EDITOR')).toEqual(['DRAFT LINKEDIN Old lamp post'])
  })

  it('keeps unsaved changes to one draft when another draft is withdrawn', async () => {
    await write('acme:EDITOR', 'Panel light post')
    await write('acme:EDITOR', 'Outdated price post')
    await open('acme:EDITOR')
    await press('Edit', 'Panel light post')
    await type('#draft-body', 'Panel light post, second version')

    await press('Withdraw', 'Outdated price post')
    expect(form().body).toBe('Panel light post, second version')

    await press('Save changes')
    const rows = await stored('acme:EDITOR')
    expect(rows).toContain('DRAFT LINKEDIN Panel light post, second version')
    expect(rows).not.toContain('DRAFT LINKEDIN Panel light post')
    expect(rows).toContain('WITHDRAWN LINKEDIN Outdated price post')
  })

  it('empties the form when the draft being edited is the one withdrawn, and after a save', async () => {
    await write('acme:EDITOR', 'Bulb post to drop')
    await open('acme:EDITOR')
    await press('Edit', 'Bulb post to drop')
    await press('Withdraw', 'Bulb post to drop')
    // A withdrawn draft can no longer be saved, so the form goes back to a new draft.
    expect(form().body).toBe('')
    expect(host.textContent).toContain('New draft')

    await type('#draft-body', 'Fresh bulb post')
    await press('Save draft')
    expect(form().body).toBe('')
  })

  it('a role without the right sees the refusal and no form', async () => {
    await open('acme:SALES')
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Your role cannot view or change post drafts. Ask a workspace owner.')
    expect(host.querySelector('#draft-body')).toBeNull()
  })
})
