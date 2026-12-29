// @vitest-environment happy-dom
// A font in the catalog is not a photo: no "real photo" badge and nothing to place in a picture slot.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { AssetDirectUploadWorkbench } from '@/app/assets/direct-upload/asset-direct-upload-workbench'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }) }))

const row = (n: number, fileName: string, mimeType: string) => ({
  id: `b4600000-0000-4000-8000-00000000000${n}`,
  fileName,
  mimeType,
  sizeBytes: 1000,
  originKind: 'uploaded',
})

it.each([
  ['en', 'Font file', 'Real camera photo'],
  ['zh-CN', '字体文件', '实拍'],
] as const)('lists a woff2 as a font (%s)', async (locale, label, photo) => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () =>
    root.render(
      h(AssetDirectUploadWorkbench, {
        locale,
        autoFetch: false,
        initialCatalogPayload: { actorRole: 'owner', assets: [row(1, 'brand.woff2', 'font/woff2'), row(2, 'lamp.png', 'image/png')] },
      }),
    ),
  )
  const card = (name: string) => [...host.querySelectorAll('[data-catalog-asset-card]')].find((c) => c.textContent?.includes(name)) as HTMLElement
  const font = card('brand.woff2')
  expect(font.textContent).toContain(label)
  expect(font.textContent).not.toContain(photo)
  expect(font.querySelector('[data-asset-action="bind-slot"]')).toBeNull()
  expect(font.querySelector('[data-asset-action="edit-alt"]')).toBeNull()
  expect(card('lamp.png').textContent).toContain(photo)
  expect(card('lamp.png').querySelector('[data-asset-action="bind-slot"]')).not.toBeNull()
  await act(async () => root.unmount())
  host.remove()
})
