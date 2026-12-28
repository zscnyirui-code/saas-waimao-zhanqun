// @vitest-environment happy-dom
// /assets: a picture the virus scan refuses says so, and a retry is not offered for it.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AssetsDesktopLive } from '@/app/assets/assets-desktop-live'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  const network = vi.fn<typeof fetch>(async (input, init) => {
    if (String(input).includes('storage-usage')) return Response.json({ assetBytes: '0', renditionBytes: '0', totalBytes: '0' })
    if (init?.method === 'POST') return Response.json({ uploadUrl: '/api/merchant/assets/uploads?x=1', uploadHeaders: {} }, { status: 201 })
    return Response.json({ code: 'validation_failed', reason: 'virus_found' }, { status: 422 })
  })
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const flush = () => act(async () => new Promise((done) => setTimeout(done, 40)))

it.each([
  ['en', 'refused: the virus scanner found malware', 'Retry failed only'],
  ['zh-CN', '病毒扫描发现恶意内容', '仅重试失败项'],
] as const)('%s', async (locale, words, retry) => {
  await act(async () => root.render(h(AssetsDesktopLive, { locale, usageTitle: 'x', liveStorage: true, stored: [] })))
  await flush()
  const picker = host.querySelector<HTMLInputElement>('input[type="file"]')
  if (!picker) throw new Error('no file input')
  const files = [new File(['x'], 'bad.png', { type: 'image/png' })]
  Object.defineProperty(picker, 'files', { configurable: true, value: Object.assign(files, { item: (i: number) => files[i] ?? null }) })
  await act(async () => {
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await flush()
  const item = host.querySelector('[data-upload-item="bad.png"]')
  expect(item?.getAttribute('data-upload-status')).toBe('rejected')
  expect(item?.textContent).toContain(words)
  expect(host.textContent).not.toContain(retry)
})
