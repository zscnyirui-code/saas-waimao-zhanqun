// @vitest-environment happy-dom
// C3-04: "从素材库选图，显示来源标记；AI 生成的图不能选作产品实拍位".
// Real migrations, the real /editor page, the real editor client (phone mode) and the real save action.
import { randomUUID } from 'node:crypto'
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => mocks.session, requireSession: async () => mocks.session }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async (namespace?: keyof (typeof MESSAGES)['en']) => createTranslator({ locale: 'en', messages: MESSAGES.en, namespace }),
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@/app/editor/saved-versions', () => ({ SavedVersions: () => null }))
vi.mock('@/app/editor/form-inventory', () => ({ FormInventory: () => null }))

import { GET as getAssets } from '@/app/api/merchant/assets/route'
import EditorPage from '@/app/editor/page'
import { getDefaultStorefrontPublishBundle, resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { createHomeDraft } from '@/server/pages'

const HOME: PageData = {
  root: { props: { title: 'Valve maker' } },
  content: [
    { type: 'Hero', props: { id: 'hero-1', _v: 1, headline: 'Factory direct valves', subheadline: 'OEM supply', media: { kind: 'none' }, align: 'start' } },
    {
      type: 'InquiryForm',
      props: {
        id: 'form-1',
        _v: 1,
        title: 'Request a quotation',
        extraFields: [],
        submitLabel: 'Send',
        consentText: 'Used only to reply to this inquiry.',
        successMessage: 'Thank you.',
      },
    },
  ],
}

interface Shop {
  tenantId: string
  userId: string
  pageId: string
}

describe('the editor offers the merchant media library', () => {
  let tdb: TestDb
  let shop: Shop
  let other: Shop
  let host: HTMLDivElement
  let root: Root

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })

  async function openShop(slug: string): Promise<Shop> {
    const [tenantId, userId, siteId] = [randomUUID(), randomUUID(), randomUUID()]
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, slug],
    )
    await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [userId, `owner@${slug}.test`])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
    await sql("INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])", [siteId, tenantId])
    const { pageId } = await createHomeDraft(await mocks.getDb(), { tenantId, userId }, siteId, 'en', HOME)
    return { tenantId, userId, pageId }
  }

  /** The columns the upload route writes; it leaves is_factual_depiction at its default. */
  async function addPhoto(tenantId: string, name: string, origin: 'UPLOADED' | 'AI_GENERATED' = 'UPLOADED'): Promise<string> {
    const id = randomUUID()
    await sql(
      `INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height, ai_model, tags)
       VALUES ($1, $2, 'IMAGE', $3, $4, 'image/jpeg', 1000, $5, 800, 600, $6, ARRAY['product'])`,
      [id, tenantId, origin, `uploads/${name}`, id.replaceAll('-', '').repeat(2), origin === 'AI_GENERATED' ? 'not stated' : null],
    )
    return id
  }

  const buttonNamed = (label: string, scope: ParentNode = host) =>
    [...scope.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined
  const option = (assetId: string) => host.querySelector<HTMLButtonElement>(`[data-asset-option="${assetId}"]`)
  const click = (el: Element | null | undefined) => {
    if (!el) throw new Error('nothing to click')
    return act(async () => (el as HTMLElement).click())
  }

  async function openHero(as: Shop) {
    mocks.session = { tenantId: as.tenantId, userId: as.userId }
    const element = await EditorPage({ searchParams: Promise.resolve({ locale: 'en' }) })
    const provider = { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC', children: element }
    await act(async () => root.render(h(NextIntlClientProvider, provider)))
    await vi.waitFor(() => expect(host.querySelector('[aria-controls="edit-hero-1"]')).not.toBeNull())
    await click(host.querySelector('[aria-controls="edit-hero-1"]'))
    expect(host.querySelector('#edit-hero-1')).not.toBeNull()
  }
  const settled = (check: () => void) =>
    vi.waitFor(
      async () => {
        await act(async () => {})
        check()
      },
      { timeout: 4000 },
    )
  const storedMedia = async (pageId: string) =>
    (await sql<{ media: unknown }>(`SELECT draft_data #> '{locales,en,content,0,props,media}' AS media FROM page WHERE id = $1`, [pageId]))[0]?.media

  beforeAll(async () => {
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    shop = await openShop('picker-shop')
    other = await openShop('picker-other')
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })
  beforeEach(() => {
    ;(window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }).happyDOM.setViewport({ width: 390, height: 844 })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubEnv('DATABASE_URL', 'postgres://unused.invalid/test')
    // The library may reach the editor with the page or through the existing library endpoint; both are real here.
    vi.stubGlobal('fetch', async (input: unknown) => {
      if (String(input).split('?')[0]?.endsWith('/api/merchant/assets')) return getAssets()
      throw new Error(`unexpected fetch ${String(input)}`)
    })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('lists the uploaded photo with its source, and the chosen photo is saved to the draft', async () => {
    const photo = await addPhoto(shop.tenantId, 'workshop-line.jpg')
    await openHero(shop)
    await settled(() => expect(option(photo), 'uploaded photo offered for the hero').not.toBeNull())
    expect(option(photo)?.dataset).toMatchObject({ assetOrigin: 'UPLOADED', assetBlocked: 'false' })
    expect(option(photo)?.textContent).toContain('workshop-line.jpg')

    await click(option(photo))
    await click(buttonNamed(MESSAGES.en.editor.saveDraft))
    await vi.waitFor(async () => expect(await storedMedia(shop.pageId)).toMatchObject({ kind: 'image', image: { assetId: photo } }), { timeout: 4000 })
  })

  it('shows an AI image as blocked for the real-photo slot and does not put it on the page', async () => {
    const ai = await addPhoto(shop.tenantId, 'ai-scene.jpg', 'AI_GENERATED')
    const before = await storedMedia(shop.pageId)
    await openHero(shop)
    await settled(() => expect(option(ai), 'AI image listed with its source').not.toBeNull())
    expect(option(ai)?.dataset).toMatchObject({ assetOrigin: 'AI_GENERATED', assetBlocked: 'true' })
    await click(option(ai))
    expect(host.querySelector('#edit-hero-1 [role="alert"]')?.textContent).toMatch(/cannot replace real product photos/i)
    await click(buttonNamed(MESSAGES.en.editor.saveDraft))
    await settled(() => expect(host.textContent).toMatch(/saved/i))
    expect(await storedMedia(shop.pageId)).toEqual(before)
  })

  it('never offers a photo of another workspace', async () => {
    const mine = await addPhoto(other.tenantId, 'other-own.jpg')
    const foreign = await addPhoto(shop.tenantId, 'not-yours.jpg')
    await openHero(other)
    await settled(() => expect(option(mine), 'own photo offered').not.toBeNull())
    expect(option(foreign)).toBeNull()
    expect(host.innerHTML).not.toContain('not-yours.jpg')
  })

  // Two separate reasons why a logo is not on the site: the merchant keeps the brand identity private, or the file cannot be read.
  describe('a logo picked for the hero', () => {
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    const NOT_AN_IMAGE = Buffer.from('this is not an image file, only text of some length')
    const privately = { brandIdentity: 'private' }
    const publicly = { brandIdentity: 'public' }

    async function openShopWithLogo(slug: string, visibility: Record<string, string> | null, file: Buffer | null) {
      const made = await openShop(slug)
      const name = `${slug}-mark.png`
      const logo = await addPhoto(made.tenantId, name)
      await sql('INSERT INTO brand (tenant_id, logo_asset_id) VALUES ($1, $2)', [made.tenantId, logo])
      if (visibility) await sql('INSERT INTO company_profile (tenant_id, field_visibility) VALUES ($1, $2::jsonb)', [made.tenantId, JSON.stringify(visibility)])
      const storage = getDefaultStorefrontPublishBundle()?.storage
      if (!storage) throw new Error('no local storage')
      if (file) await storage.putObject({ tenantId: made.tenantId, path: `uploads/${name}`, body: file, contentType: 'image/png' })
      return { shop: made, logo, name }
    }
    /** The names in the "will not appear on your published website" notice after the logo was picked. */
    async function noticeAfterPicking(s: Awaited<ReturnType<typeof openShopWithLogo>>): Promise<string | null> {
      await openHero(s.shop)
      await settled(() => expect(option(s.logo), 'logo offered').not.toBeNull())
      await click(option(s.logo))
      await click(buttonNamed(MESSAGES.en.editor.saveDraft))
      await vi.waitFor(async () => expect(await storedMedia(s.shop.pageId)).toMatchObject({ image: { assetId: s.logo } }), { timeout: 4000 })
      return host.querySelector('[data-photo-not-published="true"]')?.textContent ?? null
    }

    beforeEach(() => {
      vi.stubEnv('APP_PROFILE', 'local')
      vi.stubEnv('STOREFRONT_STATIC_ROOT', undefined)
      resetDefaultStorefrontPublishBundle()
    })

    it.each([
      ['public', publicly],
      ['never set', null],
    ])('is announced as shown when the brand identity is %s and the file is readable', async (label, visibility) => {
      const s = await openShopWithLogo(`logo-ok-${label.replace(' ', '-')}`, visibility, PNG)
      expect(await noticeAfterPicking(s)).toBeNull()
    })

    it.each([
      ['private, file readable', privately, PNG],
      ['public, file missing', publicly, null],
      ['public, file not an image', publicly, NOT_AN_IMAGE],
    ])('is not announced as shown: %s', async (label, visibility, file) => {
      const s = await openShopWithLogo(`logo-no-${label.replace(/\W+/g, '-')}`, visibility, file)
      expect((await noticeAfterPicking(s)) ?? 'no notice').toContain(s.name)
    })

    it('the private choice of another workspace does not count', async () => {
      await openShopWithLogo('logo-neighbour', privately, PNG)
      expect(await noticeAfterPicking(await openShopWithLogo('logo-own', publicly, PNG))).toBeNull()
    })
  })
})
