// @vitest-environment happy-dom
// Browser-walk findings on the AI boxes: the real reason when a button is off, a paid answer that survives a remount, and
// a removed list the member can read.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import messages from '@/app/products/new-sku/messages.en.json'
import { TrilingualCopyPanel } from '@/app/products/new-sku/trilingual-copy-panel'
import { MeteredTextBox } from '@/components/ai/metered-text-box'

const ID = '11111111-1111-4111-8111-111111111101'
const ready = { state: 'ready' as const, upTo: null, price: null }

describe('AI boxes', () => {
  let root: Root
  let host: HTMLDivElement
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    sessionStorage.clear()
    vi.unstubAllGlobals()
  })
  const mount = async (node: Parameters<Root['render']>[0]) => {
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(node))
    await act(async () => {})
  }
  const press = (action: string) =>
    act(async () => {
      host.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)?.click()
    })
  const panel = () =>
    createElement(TrilingualCopyPanel, {
      copy: messages,
      products: [{ productRef: 'FL-200', rawProductId: ID, label: 'FL-200' }],
      selectedProductRef: 'FL-200',
      onSelectProductRef: () => {},
    } as never)
  const button = () => host.querySelector<HTMLButtonElement>('[data-action="request-ai-copy"]')

  it('tells a member without the right that their role cannot use it', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.includes('/ai-') ? Response.json({ error: 'forbidden' }, { status: 403 }) : Response.json({ copy: null }),
    )
    await mount(panel())
    expect(button()?.disabled).toBe(true)
    expect(host.textContent).toContain('Your role cannot use this.')
  })

  it('does not call every failure "not connected"', async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return Response.json({ error: 'rate_limited' }, { status: 429 })
      return url.includes('/ai-') ? Response.json({ status: ready }) : Response.json({ copy: null })
    })
    await mount(panel())
    await press('request-ai-copy')
    expect(host.querySelector('[data-ai-copy-degraded="manual"]')).toBeNull()
    expect(host.querySelector('[data-ai-refused="too_many"]')).not.toBeNull()
  })

  it('offers the last paid answer again after a remount', async () => {
    const used: unknown[] = []
    const box = (run: () => Promise<never>) =>
      createElement(MeteredTextBox, {
        locale: 'en',
        status: ready,
        label: 'Write',
        storageKey: 'ai:test',
        run,
        onRestore: (v: unknown) => used.push(v),
      })
    await mount(box(async () => ({ status: 'ok', payload: { text: 'paid' } }) as never))
    await press('ai-run')
    act(() => root.unmount())
    host.remove()
    await mount(box(async () => null as never))
    await press('ai-restore')
    expect(used).toEqual([{ text: 'paid' }])
  })

  it('says so when a request was cut off', async () => {
    sessionStorage.setItem('ai:cut', JSON.stringify({ pending: true }))
    await mount(createElement(MeteredTextBox, { locale: 'en', status: ready, label: 'Write', storageKey: 'ai:cut', run: async () => null }))
    expect(host.textContent).toContain('interrupted')
  })

  it('shows removed sentences with their reason and the blank fields', async () => {
    await mount(
      createElement(MeteredTextBox, {
        locale: 'en',
        status: ready,
        label: 'Write',
        run: async () => ({
          status: 'ok' as const,
          removed: [
            { claim: 'Full warranty on every light.', kind: 'OTHER' as const },
            { claim: '35 天内发货。', kind: 'OTHER' as const, why: 'changed' as const, detail: '30 → 35' },
          ],
          blank: ['description'],
        }),
      }),
    )
    await press('ai-run')
    expect(host.textContent).toContain('no confirmed fact backs this')
    expect(host.textContent).toContain('The translation changed 30 → 35')
    expect(host.textContent).toContain('Left blank: description')
  })
})
