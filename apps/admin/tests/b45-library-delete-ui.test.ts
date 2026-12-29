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

async function clickDelete(locale: string, answer: () => Response) {
  vi.stubGlobal('fetch', async () => answer())
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(h(DeleteFile, { assetId: 'b4500000-0000-4000-8000-000000000001', fileName: 'lamp.png', locale })))
  await act(async () => host.querySelector('button')?.click())
  const confirm = [...document.querySelectorAll('button')].find((b) => b.textContent === (locale === 'en' ? 'Delete file' : '删除文件'))
  await act(async () => confirm?.click())
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(host.querySelector('[role=alert]')).not.toBeNull()
  })
  const text = host.querySelector('[role=alert]')?.textContent ?? ''
  const link = host.querySelector('[data-asset-uses] a')?.getAttribute('href') ?? null
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  return { text, link }
}

it.each([
  ['en', 'so that this version can be restored', 'Version v3'],
  ['zh-CN', '为了能恢复该版本而保留', '版本 v3'],
])('says a picture of a restorable version is kept, without an instruction (%s)', async (locale, kept, named) => {
  const uses = [
    { kind: 'published_version', label: 'v3', href: '/site/releases' },
    { kind: 'product', label: 'Lamp', href: '/products/catalog' },
  ]
  const { text, link } = await clickDelete(locale, () => Response.json({ reason: 'asset_in_use', uses }, { status: 409 }))
  expect(text).toContain(kept)
  expect(text).toContain(named)
  expect(text).not.toMatch(/Remove it|移除/)
  expect(link).toBe('/site/releases')
})

it.each([
  ['en', 'Your role can view this list but cannot delete files.'],
  ['zh-CN', '当前角色只能查看，不能删除文件。'],
])('gives the role reason when the role was lowered while the page is open (%s)', async (locale, reason) => {
  const { text } = await clickDelete(locale, () => Response.json({ error: 'forbidden' }, { status: 403 }))
  expect(text).toBe(reason)
})

it('says in the editor when a placed picture is not in the library', () => {
  const Field = makeImageField('en', { mediaAssets: [] }).render as never
  const html = (assetId: string) => renderToStaticMarkup(h(Field, { value: { assetId, alt: 'x' }, onChange() {}, name: 'image', id: 'image' } as never))
  expect(html('b4500000-0000-4000-8000-000000000009')).toContain('data-photo-missing')
  // the sample picture of a new image field is not a deleted one
  expect(html('00000000-0000-4000-8000-00000000a101')).not.toContain('data-photo-missing')
})
