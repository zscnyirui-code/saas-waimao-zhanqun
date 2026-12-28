// @vitest-environment happy-dom
// AI copy on the product page fills empty boxes and asks before it replaces text the member already has.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import messages from '@/app/products/new-sku/messages.en.json'
import { TrilingualCopyPanel } from '@/app/products/new-sku/trilingual-copy-panel'

const ID = '11111111-1111-4111-8111-111111111101'
const ai = { locale: 'en', title: 'AI title', description: 'AI text', sellingPoints: ['AI point'], applications: [] }

describe('AI copy on the product page', () => {
  let root: Root
  let host: HTMLDivElement
  const calls: string[] = []
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
  const title = () => host.querySelector<HTMLInputElement>('#copy-title-input')
  const press = (action: string) =>
    act(async () => {
      host.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)?.click()
    })

  it('shows the price, fills empty boxes, then offers instead of overwriting', async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push(`${method} ${url}`)
      if (url.endsWith('/ai-draft') && method === 'POST') return Response.json({ status: 'ok', copy: ai, removed: [], notes: [], charge: null })
      const status = { state: 'ready', upTo: { amountMicros: '5000', currency: 'USD' }, price: null }
      if (url.endsWith('/ai-draft')) return Response.json({ status })
      if (url.endsWith('/ai-translate')) return Response.json({ status, sourceLocale: null })
      return Response.json({ copy: null })
    })
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const product = { productRef: 'FL-200', rawProductId: ID, label: 'FL-200' }
    await act(async () =>
      root.render(
        createElement(TrilingualCopyPanel, { copy: messages, products: [product], selectedProductRef: 'FL-200', onSelectProductRef: () => {} } as never),
      ),
    )
    await act(async () => {})
    expect(host.textContent).toContain('Up to USD 0.0050 per request')

    await press('request-ai-copy')
    expect(title()?.value).toBe('AI title')
    expect(host.querySelector('[data-ai-offer]')).toBeNull()
    const save = () => host.querySelector<HTMLButtonElement>('[data-action="save-locale-copy"]')
    expect(save()?.disabled).toBe(true)
    await act(async () => host.querySelector<HTMLInputElement>('[data-ai-check]')?.click())
    expect(save()?.disabled).toBe(false)

    await press('request-ai-copy')
    expect(host.querySelector('[data-ai-offer]')).not.toBeNull()
    await press('ai-keep')
    expect(host.querySelector('[data-ai-offer]')).toBeNull()
    expect(title()?.value).toBe('AI title')
    expect(calls.filter((c) => c.startsWith('PUT'))).toEqual([])
  })
})
