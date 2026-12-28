// @vitest-environment happy-dom
// The names are listed before anything is saved; one click saves each through the copy route.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))

import { AdoptChineseNames } from '@/app/products/chinese-names/adopt-chinese-names'

const rows = [
  { id: 'p1', sku: 'HB150', nameZh: '高棚灯', englishName: 'HighBay 150' },
  { id: 'p2', sku: 'RL1', nameZh: '轨道灯', englishName: 'Rail Light' },
]
let dispose = async () => {}
const mount = async (canWrite: boolean) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(createElement(AdoptChineseNames, { locale: 'en', rows, canWrite })))
  dispose = async () => {
    await act(async () => root.unmount())
    host.remove()
  }
  return host
}
afterEach(async () => {
  await dispose()
  vi.unstubAllGlobals()
})

describe('taking the Chinese names', () => {
  it('shows them first and saves nothing until asked, then says what was not saved', async () => {
    const fetcher = vi.fn(async (url: string, _init?: RequestInit) => new Response('{}', { status: url.includes('/p2/') ? 409 : 200 }))
    vi.stubGlobal('fetch', fetcher)
    const host = await mount(true)
    expect(host.textContent).toContain('高棚灯')
    expect(host.textContent).toContain('shows no description, selling points or applications')
    expect(fetcher).not.toHaveBeenCalled()
    const button = host.querySelector('button') as HTMLButtonElement
    expect(button.textContent).toBe('Use these 2 Chinese names')
    await act(async () => button.click())
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/merchant/products/p1/copy/zh-CN', '/api/merchant/products/p2/copy/zh-CN'])
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({ expected: null, next: { title: '高棚灯', description: null } })
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      'Saved 1. Publish the site to show them. Not saved: RL1. Open the product and save its Chinese copy there.',
    )
    expect(refresh).toHaveBeenCalled()
  })

  it('offers a viewer no button', async () => {
    const host = await mount(false)
    expect(host.querySelector('button')).toBeNull()
    expect(host.textContent).toContain('Your role can view these but not change them.')
  })
})
