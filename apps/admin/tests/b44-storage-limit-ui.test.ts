// @vitest-environment happy-dom
// R-061: an upload refused for space tells the merchant the figures and what to do.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { EvidenceUpload } from '@/app/facts/adjudicate/evidence-upload'
import copy from '@/app/facts/adjudicate/messages.en.json'
import { useWizardStore } from '@/app/onboarding/wizard-saved'
import { formatStorage, storageFullText } from '@/lib/storage-full'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('rounds down, in binary units', () => {
  expect([formatStorage('0'), formatStorage(String(1024 ** 3)), formatStorage(String(10 * 1024 ** 3 - 10))]).toEqual(['0 B', '1 GB', '9.99 GB'])
})

it('says used, limit and what to do', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({ code: 'validation_failed', reason: 'storage_full', usedBytes: '9663676416', limitBytes: '10737418240' }, { status: 422 }),
  )
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(h(EvidenceUpload, { locale: 'en', copy: copy as never, disabled: false, onUploaded: async () => {} })))
  const input = host.querySelector<HTMLInputElement>('input[type="file"]') as HTMLInputElement
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['%PDF-1.4'], 'c.pdf', { type: 'application/pdf' })] })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('9 GB of 10 GB used')
  })
  expect(host.textContent).toContain('ask support')
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

let store: ReturnType<typeof useWizardStore> | undefined
function Probe() {
  store = useWizardStore(undefined)
  return null
}

it('does not say nothing was stored when only the library copy of a photo is refused', async () => {
  const full = { reason: 'storage_full', usedBytes: '10737418240', limitBytes: '10737418240' }
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/onboarding/sources') return Response.json({ source: { id: 's1', fileName: 'a.png', status: 'DONE' } }, { status: 201 })
    if (init?.method === 'PUT') return Response.json(full, { status: 422 })
    return Response.json({ uploadUrl: '/up', uploadHeaders: {} }, { status: 201 })
  })
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(h(Probe)))
  await act(async () => store?.addFiles([new File(['x'], 'a.png', { type: 'image/png' })], { photos: true }))
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(store?.storageFull).toBeTruthy()
  })
  const text = storageFullText('en', store?.storageFull as never)
  expect(text).not.toContain('Nothing was stored')
  expect(text).toContain('in your source list')
  expect(store?.sources).toHaveLength(1)
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
