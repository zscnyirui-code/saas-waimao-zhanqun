// @vitest-environment happy-dom
// I1-08: the free limits section on the tenant page.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { TenantLimits } from '../src/components/workbench/tenant-limits.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const limits = {
  members: { limit: 10, own: false, used: 4 },
  sites: { limit: 1, own: false },
  customDomains: { limit: 2, own: false },
  storageBytes: { limit: '10737418240', own: false },
  monthlyPageviews: { limit: null, own: false },
}

async function mount(canChange: boolean) {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(h(TenantLimits, { tenantId: 'tenant-1', locale: 'en', limits, canChange })))
  return { host, root }
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it('shows each limit and no form to staff who may not change it', async () => {
  const { host, root } = await mount(false)
  expect([...host.querySelectorAll('[data-limit]')].map((row) => row.getAttribute('data-limit'))).toEqual([
    'members',
    'sites',
    'customDomains',
    'storageBytes',
    'monthlyPageviews',
  ])
  expect(host.querySelector('[data-limit="members"]')?.textContent).toContain('10')
  expect(host.querySelector('form')).toBeNull()
  await act(async () => root.unmount())
})

it('sends the new member limit with its reason and says when it was refused', async () => {
  const sent: { url: string; body: unknown }[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) })
    return Response.json({ error: 'forbidden' }, { status: 403 })
  })
  const { host, root } = await mount(true)
  const set = (name: string, value: string) => {
    const field = host.querySelector<HTMLInputElement>(`[name="${name}"]`) as HTMLInputElement
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await act(async () => {
    set('memberLimit', '25')
    set('reason', 'Agreed with the merchant')
  })
  await act(async () => {
    host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  expect(sent).toEqual([{ url: '/api/ops/tenants/tenant-1/member-limit', body: { memberLimit: 25, reason: 'Agreed with the merchant' } }])
  expect(host.querySelector('[role="status"]')?.textContent).not.toBe('')
  await act(async () => root.unmount())
})
