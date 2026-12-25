// @vitest-environment happy-dom
// #8 /assets: a folder made or picked on the library page is sent with the upload, stored folders are listed, and the
// detail sheet says how often the opened file is used.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AssetsDesktopLive } from '@/app/assets/assets-desktop-live'

const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  network.mockReset().mockImplementation(async (input, init) => {
    if (String(input).includes('storage-usage')) return Response.json({ assetBytes: '0', renditionBytes: '0', totalBytes: '0' })
    if (init?.method === 'POST') return Response.json({ uploadUrl: '/api/merchant/assets/uploads?x=1', uploadHeaders: {} }, { status: 201 })
    return Response.json({}, { status: 201 })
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

const flush = () => act(async () => new Promise((done) => setTimeout(done, 30)))
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
const click = async (label: string) => {
  await act(async () => button(label)?.click())
  await flush()
}
const uploadedFolder = async (name: string) => {
  const picker = host.querySelector<HTMLInputElement>('input[type="file"]')
  if (!picker) throw new Error('no file input')
  const files = [new File([name], name, { type: 'image/png' })]
  Object.defineProperty(picker, 'files', { configurable: true, value: Object.assign(files, { item: (i: number) => files[i] ?? null }) })
  await act(async () => {
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await flush()
  await flush()
  const post = network.mock.calls.filter(([, init]) => init?.method === 'POST').at(-1)
  return JSON.parse(String(post?.[1]?.body)).folderName
}

it('sends the chosen folder with the upload and shows stored folders and use count', async () => {
  const stored = {
    id: 'a1',
    fileName: 'lamp.png',
    group: 'product',
    folderName: 'Catalog 2025',
    mimeType: 'image/png',
    sizeBytes: 9,
    createdAtIso: '2026-12-01T00:00:00.000Z',
    origin: 'UPLOADED',
    usedCount: 3,
    sha256: 'a'.repeat(64),
    thumbnailUrl: null,
  }
  await act(async () => root.render(h(AssetsDesktopLive, { locale: 'en', usageTitle: 'Storage usage', liveStorage: true, stored: [stored] })))
  await flush()

  await click('View details')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Reference lookup3')
  await click('Close')

  expect(await uploadedFolder('loose.png')).toBeUndefined()
  const names = () => [...host.querySelectorAll('[data-asset-id]')].map((card) => card.textContent ?? '').join('|')
  expect(names()).toContain('loose.png')
  // the pressed folder lists only its own file, together with the type filter
  expect(host.textContent).toContain('Catalog 2025(1)')
  await click('Catalog 2025')
  expect(names()).toContain('lamp.png')
  expect(names()).not.toContain('loose.png')
  await act(async () => host.querySelector<HTMLButtonElement>('[data-asset-filter="factory"]')?.click())
  expect(names()).toBe('')
  await act(async () => host.querySelector<HTMLButtonElement>('[data-asset-filter="all"]')?.click())
  expect(await uploadedFolder('old-folder.png')).toBe('Catalog 2025')
  expect(host.textContent).toContain('Catalog 2025(2)')

  await click('New folder')
  const name = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="text"]')
  if (!name) throw new Error('no folder name field')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(name, 'Expo 2026')
    name.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('Create folder')
  expect(await uploadedFolder('booth.png')).toBe('Expo 2026')
})

it('says why a file whose bytes do not match its type was not stored', async () => {
  network.mockImplementation(async (input, init) => {
    if (String(input).includes('storage-usage')) return Response.json({ assetBytes: '0', renditionBytes: '0', totalBytes: '0' })
    if (init?.method === 'POST') return Response.json({ uploadUrl: '/api/merchant/assets/uploads?x=1', uploadHeaders: {} }, { status: 201 })
    return Response.json({ error: 'invalid_input' }, { status: 415 })
  })
  await act(async () => root.render(h(AssetsDesktopLive, { locale: 'en', usageTitle: 'Storage usage', liveStorage: true, stored: [] })))
  await flush()
  await uploadedFolder('renamed.png')
  expect(host.textContent).toContain('The file content does not match its type')
})

it.each([
  ['en', 'JPEG / PNG / WebP / PDF', 'up to 20.0 MB per file'],
  ['zh-CN', 'JPEG / PNG / WebP / PDF', '单文件上限 20.0 MB'],
] as const)('states the upload limits next to the drop area and claims no metadata stripping (%s)', async (locale, formats, limit) => {
  network.mockImplementation(async () => Response.json({ assetBytes: '0', renditionBytes: '0', totalBytes: '0' }))
  await act(async () =>
    root.render(h(AssetsDesktopLive, { locale, usageTitle: 'Storage usage', liveStorage: true, stored: [], maxFileSizeBytes: 20 * 1024 * 1024 })),
  )
  await flush()
  const limits = host.querySelector('[data-upload-limits]')?.textContent ?? ''
  expect(limits).toContain(formats)
  expect(limits).toContain(limit)
  expect(host.textContent).not.toMatch(/自动去除|隐私剥离|privacy scrubbing/)
})
