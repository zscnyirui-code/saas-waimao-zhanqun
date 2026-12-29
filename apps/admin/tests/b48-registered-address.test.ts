// @vitest-environment happy-dom
// Batch 48: an empty registered address starts from the factory and office address, says so, and nothing is
// stored until the merchant saves.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { ProfileBrandWorkbench } from '@/app/settings/profile-brand/profile-brand-workbench'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/settings/profile-brand' }))

async function open(locale: 'en' | 'zh-CN', registeredAddress: string) {
  const writes: string[] = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') writes.push(String(url))
    return String(url).endsWith('/api/company/profile')
      ? Response.json({ profile: { companyName: 'Acme', registeredAddress, factoryAddress: '1 Mill Road, Ipoh' } })
      : Response.json({})
  })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () =>
    root.render(
      h(ProfileBrandWorkbench, {
        locale,
        workspaceSummary: { workspaceShortRef: 'ORG-1', memberShortRef: 'MBR-1', role: 'OWNER', scopeKey: 's' } as never,
      }),
    ),
  )
  const field = host.querySelector<HTMLInputElement>('input[name="registeredAddress"]')
  const shown = { value: field?.value, note: host.querySelector('[data-address-copied]')?.textContent ?? null, writes }
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  return shown
}

describe('batch 48: the registered address', () => {
  it.each([
    ['en', 'Copied from your factory and office address', 'Not shown on your website'],
    ['zh-CN', '已从工厂与办公地址带入', '不会显示在网站上'],
  ] as const)('%s: is prefilled with a note when empty, and never written on its own', async (locale, from, where) => {
    const empty = await open(locale, '')
    expect(empty.value).toBe('1 Mill Road, Ipoh')
    expect(empty.note).toContain(from)
    expect(empty.note).toContain(where)
    expect(empty.writes).toEqual([])

    const own = await open(locale, '8 Court Street')
    expect(own).toMatchObject({ value: '8 Court Street', note: null })
  })
})
