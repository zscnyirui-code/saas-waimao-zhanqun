// @vitest-environment happy-dom
// Batch 46: the storage limit is changed in the same section as the member limit.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { TenantLimits } from '../src/components/workbench/tenant-limits.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const limits = {
  members: { limit: 10, own: false, used: 4 },
  sites: { limit: 1, own: false },
  customDomains: { limit: 2, own: false },
  storageBytes: { limit: '10737418240', own: false },
  monthlyPageviews: { limit: null, own: false },
}

it('shows use and limit in GB, warns below use and sends the new limit with its reason', async () => {
  const sent: { url: string; body: unknown }[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) })
    return Response.json({}, { status: 403 })
  })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(h(TenantLimits, { tenantId: 'tenant-1', locale: 'en', limits, canChange: true, storageUsedBytes: String(3 * 1024 ** 3) })))
  const row = host.querySelector('[data-limit="storageBytes"]')?.textContent
  expect(row).toContain('10 GB')
  expect(row).toContain('3 GB used')
  const field = host.querySelector<HTMLInputElement>('[name="storageLimitGb"]') as HTMLInputElement
  const set = async (input: HTMLInputElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set?.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  expect(host.querySelector('[data-storage-warning]')).toBeNull()
  await set(field, '2')
  expect(host.querySelector('[data-storage-warning]')?.textContent).toContain('3 GB')
  await set(field.form?.querySelector<HTMLInputElement>('[name="reason"]') as HTMLInputElement, 'Agreed with the merchant')
  await act(async () => {
    field.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  expect(sent).toEqual([{ url: '/api/ops/tenants/tenant-1/storage-limit', body: { storageLimitGb: 2, reason: 'Agreed with the merchant' } }])
  expect(host.querySelector('form[data-limit-form="storage"] [role="status"]')?.textContent).not.toBe('')
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
