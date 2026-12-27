// @vitest-environment happy-dom
// 收件箱抽屉的状态按钮经 PATCH 落库；失败时保持原状态并报错；实时模式下导出只指向受权限、两步验证与审计约束的导出页。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { getSalesDesktopCopy } from '@/components/desktop/sales-messages'

const ID = '11111111-1111-4111-8111-111111111177'
const row = {
  id: ID,
  status: 'processing' as const,
  mine: true,
  buyerName: 'Elena Vance',
  company: 'Nordic Lighting AB',
  country: 'SE',
  summary: 'Need floodlights.',
  receivedLabel: '2026-12-15 09:30',
  channel: 'FORM',
  email: 'elena@nordic-lighting.example',
  phone: '—',
  source: 'FORM',
  history: '—',
  owner: '—',
}

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function mount(patchStatus: number) {
  const patches: unknown[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PATCH') return new Response('{}', { status: 404 })
      patches.push(JSON.parse(String(init.body)))
      return new Response('{}', { status: patchStatus })
    }),
  )
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () =>
    root?.render(
      h(SalesInquiriesDesktop, { locale: 'en', escalationHref: '/inquiries/escalation', escalationLabel: 'Escalation', items: [row], liveEnabled: true }),
    ),
  )
  return { patches, host }
}

const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)?.click())
const current = () => document.querySelector('[data-inquiry-current-status]')?.getAttribute('data-inquiry-current-status')

describe('inquiry inbox status and export', () => {
  it.each([
    ['spam', 'SPAM'],
    ['quoted', 'QUOTED'],
    ['negotiating', 'NEGOTIATING'],
    ['won', 'WON'],
  ])('saves %s through PATCH', async (key, stored) => {
    const { patches } = await mount(200)
    await click('[data-action="open-inquiry-studio"]')
    await click(`[data-inquiry-followup-action="status-${key}"]`)
    expect(patches).toEqual([{ status: stored }])
    expect(current()).toBe(key)
    expect(document.querySelector('[data-inquiry-followup-receipt="persisted"]')).not.toBeNull()
  })

  it.each(['won', 'negotiating'])('keeps the old status and says so when saving %s is refused', async (key) => {
    await mount(409)
    await click('[data-action="open-inquiry-studio"]')
    await click(`[data-inquiry-followup-action="status-${key}"]`)
    expect(current()).toBe('processing')
    expect(document.querySelector('[data-inquiry-followup-error]')?.textContent).toMatch(/Not saved/)
  })

  it('quarantines from the inbox, and takes a quarantined or spam inquiry out through the release step', async () => {
    const { patches } = await mount(200)
    await click('[data-action="open-inquiry-studio"]')
    await click('[data-inquiry-followup-action="status-quarantine"]')
    expect(patches).toEqual([{ status: 'quarantine' }])
    expect(document.querySelector('[data-inquiry-followup-receipt="persisted"]')?.textContent).toMatch(/Quarantined for review/)
    expect(document.querySelector('[data-inquiry-current-status]')?.textContent).toContain('Quarantined')

    const posts: string[] = []
    let released = 403
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') posts.push(url.split('/').at(-1) ?? '')
        return new Response('{}', { status: url.endsWith('/release') ? released : 200 })
      }),
    )
    await click('[data-inquiry-followup-action="status-processing"]')
    expect(posts).toEqual(['release'])
    expect(document.querySelector('[data-inquiry-followup-error]')?.textContent).toMatch(/Not restored/)
    expect(document.querySelector('[data-inquiry-current-status]')?.textContent).toContain('Quarantined')

    released = 200
    await click('[data-inquiry-followup-action="status-processing"]')
    expect(posts).toEqual(['release', 'release', 'assign'])
    expect(document.querySelector('[data-inquiry-current-status]')?.textContent).not.toContain('Quarantined')

    await click('[data-inquiry-followup-action="status-spam"]')
    await click('[data-inquiry-followup-action="status-processing"]')
    expect(posts.slice(3)).toEqual(['release', 'assign'])
    expect(current()).toBe('processing')
  })

  it('says negotiating is not saved when the server cannot be reached', async () => {
    await mount(200)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') throw new Error('offline')
        return new Response('{}', { status: 404 })
      }),
    )
    await click('[data-action="open-inquiry-studio"]')
    await click('[data-inquiry-followup-action="status-negotiating"]')
    expect(document.querySelector('[data-inquiry-followup-receipt="persisted"]')).toBeNull()
    expect(document.querySelector('[data-inquiry-followup-receipt="local"]')?.textContent).toMatch(/not confirmed as saved/)
  })

  it('Export CSV links to the permissioned export page', async () => {
    const { host } = await mount(200)
    const label = getSalesDesktopCopy('en').inquiries.actions.exportCsv
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === label)?.click())
    expect(document.querySelector('a[href="/dialogs/export-spam-product?scope=INQUIRIES_LEADS"]')).not.toBeNull()
  })
})
