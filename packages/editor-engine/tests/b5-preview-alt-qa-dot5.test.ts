// B5-03 / C3-04,08,09,15: one merchant photo, two editable captions, one live draft preview.
// The renderer supports German as a draft fixture; no site languages are activated or published.
import { randomUUID } from 'node:crypto'
import type { TenantContext } from '@platform/core'
import type { RenderAssetMeta } from '@platform/renderer'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createVisualEditorEngine } from '../src/index.ts'

const ctx: TenantContext = {
  tenantId: randomUUID(),
  userId: 'fixture-photo-editor',
  membershipId: 'fixture-membership',
  role: 'EDITOR',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'Asia/Shanghai',
  requestId: 'photo-preview',
  ip: '192.0.2.44',
  country: 'SG',
}

function supportingPage(title: string): PageData {
  return {
    root: { props: { title } },
    content: [
      {
        type: 'RichText',
        props: { id: 'copy', content: { blocks: [{ type: 'p', children: [{ text: title }] }] }, width: 'normal' },
      },
    ],
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

it('previews the merchant alt for each locale on the same image across a source edit, undo and redo', () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const editor = createVisualEditorEngine({ audit: { async record() {} }, now: () => new Date('2026-12-13T11:00:00Z') })
  const privacyPageId = randomUUID()
  const termsPageId = randomUUID()
  editor.seedSiteSettings(ctx, {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: ['en', 'de'],
    header: { logo: null, nav: [], languageSwitcher: true, inquiryButton: { enabled: true, label: { en: 'Inquiry', de: 'Anfrage' } } },
    footer: {
      columns: [],
      legal: { privacyPageId, termsPageId },
      copyright: { en: 'Fixture Lighting', de: 'Fixture Lighting' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'sales@fixture.example' },
    seo: { titleTemplate: { en: '%s', de: '%s' }, defaultDescription: { en: 'Lighting', de: 'Beleuchtung' } },
    analytics: {},
  })
  for (const [pageId, pageType, route, title] of [
    [randomUUID(), 'CONTACT', '/contact', 'Contact'],
    [privacyPageId, 'PRIVACY', '/privacy', 'Privacy'],
    [termsPageId, 'TERMS', '/terms', 'Terms'],
    [randomUUID(), 'NOT_FOUND', '/404', 'Not found'],
  ] as const) {
    editor.createPage(ctx, { pageId, pageType, route, sourceMode: 'TEMPLATE', locale: 'en', initialData: supportingPage(title) })
  }

  const photo: RenderAssetMeta = {
    id: randomUUID(),
    publicPath: '/assets/desk-lamp.jpg',
    width: 1200,
    height: 800,
    contentSha256: 'b'.repeat(64),
    altText: 'Shared library description',
  }
  const assets = new Map([[photo.id, photo]])
  const { pageId } = editor.createPage(ctx, {
    pageType: 'HOME',
    route: '/',
    sourceMode: 'TEMPLATE',
    locale: 'en',
    initialData: {
      root: { props: { title: 'Desk lighting' } },
      content: [
        { type: 'Hero', props: { id: 'hero', headline: 'Desk lamps', media: { kind: 'none' }, align: 'start' } },
        { type: 'Image', props: { id: 'lamp', image: { assetId: photo.id, alt: '' }, aspect: '16:9' } },
      ],
    },
  })
  function select(locale: 'en' | 'de', altText: string) {
    return editor.applyCommand(ctx, {
      pageId,
      viewportMode: 'DESKTOP',
      command: {
        kind: 'SELECT_ASSET_FOR_SLOT',
        locale,
        blockId: 'lamp',
        propKey: 'image',
        slotKind: 'REAL_PRODUCT_PHOTO',
        asset: {
          assetId: photo.id,
          origin: 'MERCHANT_UPLOAD',
          publicPath: photo.publicPath,
          width: photo.width,
          height: photo.height,
          contentSha256: photo.contentSha256,
          altText,
        },
      },
    })
  }
  const original = 'Silver desk lamp'
  const revised = 'Silver desk lamp with an adjustable arm'
  const german = 'Silberne Schreibtischleuchte'
  select('en', original)
  expect(select('de', german).staleLocales).toEqual([])
  const { token } = editor.createPreviewLink(ctx)
  function checkPreview(english: string) {
    const { files } = editor.renderPreviewByToken({ token, industry: 'lighting', assets })
    for (const [path, expected] of [
      ['index.html', english],
      ['de/index.html', german],
    ] as const) {
      const html = files[path]?.content ?? ''
      const images = (html.match(/<img\b[^>]*>/g) ?? []).filter((tag) => tag.includes('src="' + photo.publicPath + '"'))
      expect(images, path).toHaveLength(1)
      expect(images[0]?.match(/\salt="([^"]*)"/)?.[1], path).toBe(expected)
    }
  }

  checkPreview(original)
  expect(select('en', revised).staleLocales).toEqual(['de'])
  checkPreview(revised)
  expect(editor.undo(ctx, pageId).staleLocales).toEqual([])
  checkPreview(original)
  expect(editor.redo(ctx, pageId).staleLocales).toEqual(['de'])
  checkPreview(revised)
})
