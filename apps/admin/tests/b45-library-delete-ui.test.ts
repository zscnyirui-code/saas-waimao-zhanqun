// @vitest-environment happy-dom
// B5-09: the delete button on "Search and clean up" asks first, and a refusal links to each use.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { DeleteFile } from '@/app/assets/find/delete-file'
import { makeImageField } from '@/editor/fields'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }) }))

it('confirms, then names the use with a link', async () => {
  const sent: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push(`${init.method} ${url}`)
    return Response.json({ reason: 'asset_in_use', uses: [{ kind: 'page_draft', label: '/about', href: '/editor?pageId=p1' }] }, { status: 409 })
  })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(h(DeleteFile, { assetId: 'b4500000-0000-4000-8000-000000000001', fileName: 'lamp.png', locale: 'en' })))
  await act(async () => host.querySelector('button')?.click())
  expect(sent).toEqual([])
  const confirm = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Delete file')
  await act(async () => confirm?.click())
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(document.querySelector('[data-asset-uses] a')?.getAttribute('href')).toBe('/editor?pageId=p1')
  })
  expect(sent).toEqual(['DELETE /api/merchant/assets/b4500000000040008000000000000001'])
  expect(document.querySelector('[data-asset-uses]')?.textContent).toBe('Page draft: /about')
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

it('says in the editor when a placed picture is not in the library', () => {
  const Field = makeImageField('en', { mediaAssets: [] }).render as never
  const html = (assetId: string) => renderToStaticMarkup(h(Field, { value: { assetId, alt: 'x' }, onChange() {}, name: 'image', id: 'image' } as never))
  expect(html('b4500000-0000-4000-8000-000000000009')).toContain('data-photo-missing')
  // the sample picture of a new image field is not a deleted one
  expect(html('00000000-0000-4000-8000-00000000a101')).not.toContain('data-photo-missing')
})
