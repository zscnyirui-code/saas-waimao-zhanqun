// @vitest-environment happy-dom
// /assets: a file that failed on the way and is retried must land in the folder it was uploaded into.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AssetsDesktopLive } from '@/app/assets/assets-desktop-live'

const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
let puts = 0

beforeEach(() => {
  puts = 0
  network.mockReset().mockImplementation(async (input, init) => {
    if (String(input).includes('storage-usage')) return Response.json({ assetBytes: '0', renditionBytes: '0', totalBytes: '0' })
    if (init?.method === 'POST') return Response.json({ uploadUrl: '/api/merchant/assets/uploads?x=1', uploadHeaders: {} }, { status: 201 })
    puts += 1
    // the first transfer breaks, the retry goes through
    return puts === 1 ? Response.json({ error: 'external_unavailable' }, { status: 503 }) : Response.json({ duplicate: false }, { status: 201 })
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
const click = async (label: string) => {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  if (!button) throw new Error(`no button "${label}"`)
  await act(async () => button.click())
  await flush()
}
const pick = async (name: string) => {
  const picker = host.querySelector<HTMLInputElement>('input[type="file"]')
  if (!picker) throw new Error('no file input')
  const files = [new File([name], name, { type: 'image/png' })]
  Object.defineProperty(picker, 'files', { configurable: true, value: Object.assign(files, { item: (i: number) => files[i] ?? null }) })
  await act(async () => {
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await flush()
}
const status = (name: string) => host.querySelector(`[data-upload-item="${name}"]`)?.getAttribute('data-upload-status')
const sentFolders = () =>
  network.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)).folderName as string | undefined)

const stored = {
  id: 'a1',
  fileName: 'lamp.png',
  group: 'product',
  folderName: 'Catalog 2025',
  mimeType: 'image/png',
  sizeBytes: 9,
  createdAtIso: '2026-12-01T00:00:00.000Z',
  origin: 'UPLOADED',
  usedCount: 0,
  sha256: 'a'.repeat(64),
  thumbnailUrl: null,
}
const render = async () => {
  await act(async () => root.render(h(AssetsDesktopLive, { locale: 'en', usageTitle: 'Storage usage', liveStorage: true, stored: [stored] })))
  await flush()
}

it('sends the same folder again when a failed upload is retried', async () => {
  await render()
  await click('Catalog 2025')
  await pick('booth.png')
  expect(status('booth.png')).toBe('failed')
  await click('Retry failed only')
  expect(status('booth.png')).toBe('uploaded')
  expect(sentFolders()).toEqual(['Catalog 2025', 'Catalog 2025'])
})

it('keeps the folder of the first attempt when another choice is made before the retry', async () => {
  await render()
  await click('Catalog 2025')
  await pick('booth.png')
  await click('Catalog 2025') // pressed again: later files go to no folder
  await click('Retry failed only')
  expect(sentFolders()).toEqual(['Catalog 2025', 'Catalog 2025'])
  const card = host.querySelector('[data-asset-name="booth.png"]')
  await act(async () => card?.querySelector<HTMLButtonElement>('[data-asset-inspect]')?.click())
  await flush()
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Catalog 2025')
})

it('does not put a loose file into a folder that is chosen after it failed', async () => {
  await render()
  await pick('loose.png')
  expect(status('loose.png')).toBe('failed')
  await click('Catalog 2025')
  await click('Retry failed only')
  expect(status('loose.png')).toBe('uploaded')
  expect(sentFolders()).toEqual([undefined, undefined])
  const card = host.querySelector('[data-asset-name="loose.png"]')
  await act(async () => card?.querySelector<HTMLButtonElement>('[data-asset-inspect]')?.click())
  await flush()
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Catalog 2025')
})
