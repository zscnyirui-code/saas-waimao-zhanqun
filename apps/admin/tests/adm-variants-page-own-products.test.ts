// @vitest-environment happy-dom
// The signed-in variants page shows the workspace's own products only: no sample catalog when it is empty.
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { locale } = vi.hoisted(() => ({ locale: vi.fn() }))
vi.mock('next-intl/server', () => ({ getLocale: locale }))
vi.mock('@/server/session', () => ({ requireSession: async () => ({ tenantId: 't', userId: 'u' }) }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ items: [] })),
  )
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it.each(['en', 'zh-CN'])('%s: an empty catalog offers to create a product and shows no sample', async (lang) => {
  locale.mockResolvedValue(lang)
  const { default: Page } = await import('@/app/products/variants/page')
  const element = (await Page()) as ReactElement<{ children: ReactElement }>
  await act(async () => root.render(h('div', null, element.props.children)))
  await act(async () => {})
  expect(host.querySelector('[role="tablist"]')).toBeNull()
  expect(host.querySelector('[data-price-validity-state]')).toBeNull()
  expect(host.textContent).not.toMatch(/T3|AF2|PL66|W8/)
  expect(host.querySelector('a[href="/products/new-sku"]')).not.toBeNull()
})
