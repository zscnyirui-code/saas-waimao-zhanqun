// @vitest-environment happy-dom
// C3-EDITOR-DUPLICATE-PERSIST regression:
// Mounts the real EditorClient + real @puckeditor/core canvas (Puck is NOT mocked)
// against real saveDraftAction -> saveDraft -> fromPuckData -> PostgreSQL (PGlite + RLS).
//
// Root cause covered:
// @puckeditor/core's duplicateAction shallow-spreads `item.props`, leaving nested
// object/array props (e.g. SpecTable `source.rows`, RichText `content.blocks`,
// FeatureStrip `items`) shared by reference between the original block and the copy.
// React Flight preserves repeated references across the Server Action wire, and
// `fromPuckData` previously rejected any shared non-cyclic reference as
// `circular reference` before `structuredClone`, so the canvas rendered the copy
// while autosave and manual Save draft left `page.draft_version` unchanged and
// reloading lost the duplicate.
import { randomUUID } from 'node:crypto'
import { MESSAGES } from '@platform/i18n'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { EditorClient } from '@/app/editor/editor-client'
import { fromPuckData } from '@/editor/puck-data'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'

describe('storefront editor block duplicate persistence', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let host: HTMLDivElement
  let root: Root

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    env.getDb.mockResolvedValue(db)
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  beforeEach(() => {
    ;(window as unknown as { happyDOM: { setViewport(s: object): void } }).happyDOM.setViewport({ width: 1440, height: 900 })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const settle = async (ms = 200) => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms))
    })
  }

  async function seedMerchantWithFacts(slug: string) {
    const shop = { tenantId: randomUUID(), userId: randomUUID() }
    const factId = randomUUID()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2::text, 'Duplicate Persist Lighting', 'Duplicate Persist Lighting', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [shop.tenantId, slug],
      )
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [shop.userId, `owner@${slug}.test`])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
      await tx.query('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
    })
    await db.asTenant({ tenantId: shop.tenantId, userId: shop.userId, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, risk_level, status, origin, confirmed_by, confirmed_at)
         VALUES ($1, $2, 'COMPANY', 'founded_year', '{"n":2014}'::jsonb, 'LOW', 'CONFIRMED', 'OWNER_INPUT', $3, now())`,
        [factId, shop.tenantId, shop.userId],
      )
    })
    env.session = shop
    await generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    return shop
  }

  async function mountEditor(loaded: Extract<Awaited<ReturnType<typeof loadHomeDraft>>, { status: 'ok' }>) {
    if (!loaded.page) throw new Error('expected stored home draft page')
    const page = loaded.page
    await act(async () => {
      root.render(
        h(
          NextIntlClientProvider,
          { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
          h(EditorClient, {
            locale: 'en',
            uiLocale: 'en',
            initialPage: page,
            persisted: { siteId: loaded.siteId, pageId: loaded.pageId, draftVersion: loaded.draftVersion },
            requiredBlockIds: requiredBlockIdsOf(page),
            factValues: loaded.factValues,
          }),
        ),
      )
    })
    await settle(350)
    const iframe = host.querySelector<HTMLIFrameElement>('iframe')
    if (!iframe?.contentDocument) throw new Error('Puck canvas iframe did not mount')
    return iframe.contentDocument
  }

  const canvasIds = (frame: Document) => [...frame.querySelectorAll<HTMLElement>('[data-puck-component]')].map((el) => el.dataset.puckComponent ?? '')

  it('duplicating blocks with nested object/array props persists through 2s autosave, manual Save draft, and DB reload', async () => {
    const shop = await seedMerchantWithFacts('dup-persist-flow')
    const initial = await loadHomeDraft(db, shop, 'en')
    if (initial.status !== 'ok' || !initial.page) throw new Error('missing initial home draft')
    expect(initial.draftVersion).toBe(1)
    expect(initial.page.content.map((b) => b.type)).toEqual(['Hero', 'ProductGrid', 'SpecTable', 'InquiryForm'])

    const frame = await mountEditor(initial)
    const beforeOrder = canvasIds(frame)
    expect(beforeOrder).toEqual(['company-hero', 'home-products', 'company-facts', 'auto-home-inquiry'])

    // 1. Duplicate SpecTable (`company-facts`, which has nested `source.rows` + `$fact`) via Puck outline Duplicate.
    const specLayer = host.querySelector<HTMLElement>('[data-puck-layer-tree-id="company-facts"]')
    const specDupBtn = specLayer?.querySelector<HTMLButtonElement>('button[title="Duplicate"], button[aria-label="Duplicate"]')
    if (!specDupBtn) throw new Error('missing outline Duplicate button for company-facts')
    await act(async () => {
      specDupBtn.click()
    })
    await settle(250)

    const afterSpecDup = canvasIds(frame)
    expect(afterSpecDup).toHaveLength(5)
    expect(afterSpecDup[2]).toBe('company-facts')
    expect(afterSpecDup[3]).toMatch(/^SpecTable-/)
    expect(host.querySelector('[data-autosave-status]')?.getAttribute('data-autosave-status')).toBe('dirty')

    // Wait past the 2s autosave debounce and verify DB draft persisted v2 without error.
    await settle(2400)
    expect(host.querySelector('[data-autosave-status]')?.getAttribute('data-autosave-status')).toBe('saved')

    const afterAutosave = await loadHomeDraft(db, shop, 'en')
    if (afterAutosave.status !== 'ok' || !afterAutosave.page) throw new Error('missing draft after autosave')
    expect(afterAutosave.draftVersion).toBe(2)
    expect(afterAutosave.page.content.map((b) => b.props.id)).toEqual(afterSpecDup)

    // 2. Duplicate Hero via canvas selection + manual Save draft before the 2s autosave timer fires.
    const heroDupBtn = host
      .querySelector<HTMLElement>('[data-puck-layer-tree-id="company-hero"]')
      ?.querySelector<HTMLButtonElement>('button[title="Duplicate"], button[aria-label="Duplicate"]')
    if (!heroDupBtn) throw new Error('missing outline Duplicate button for company-hero')
    await act(async () => {
      heroDupBtn.click()
    })
    await settle(200)
    const afterHeroDup = canvasIds(frame)
    expect(afterHeroDup).toHaveLength(6)
    expect(afterHeroDup[1]).toMatch(/^Hero-/)

    const saveBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save draft')
    if (!saveBtn) throw new Error('missing Save draft button')
    await act(async () => {
      saveBtn.click()
    })
    await settle(400)

    const afterManualSave = await loadHomeDraft(db, shop, 'en')
    if (afterManualSave.status !== 'ok' || !afterManualSave.page) throw new Error('missing draft after manual save')
    expect(afterManualSave.draftVersion).toBe(3)
    expect(afterManualSave.page.content.map((b) => b.props.id)).toEqual(afterHeroDup)

    // 3. Unmount and reload fresh from PostgreSQL: duplicated blocks survive reload intact.
    await act(async () => root.unmount())
    root = createRoot(host)
    const reloaded = await loadHomeDraft(db, shop, 'en')
    if (reloaded.status !== 'ok' || !reloaded.page) throw new Error('missing draft on reload')
    const reloadedFrame = await mountEditor(reloaded)
    expect(canvasIds(reloadedFrame)).toEqual(afterHeroDup)
  })

  it('fromPuckData deep-clones shared non-cyclic prop references while still rejecting true circular references', () => {
    const sharedRichText = { blocks: [{ type: 'p', children: [{ text: 'Shared paragraph' }] }] }
    const sharedPayload = {
      root: { props: { title: 'Shared DAG' } },
      content: [
        { type: 'RichText', props: { id: 'rt-orig', _v: 1, width: 'normal', content: sharedRichText } },
        { type: 'RichText', props: { id: 'rt-copy', _v: 1, width: 'normal', content: sharedRichText } },
      ],
    }
    const accepted = fromPuckData(sharedPayload, FULL_BLOCK_REGISTRY)
    expect(accepted.ok).toBe(true)
    if (accepted.ok) {
      const [first, second] = accepted.page.content as unknown as { props: { content: typeof sharedRichText } }[]
      expect(first?.props.content).toEqual(sharedRichText)
      expect(second?.props.content).toEqual(sharedRichText)
      expect(first?.props.content).not.toBe(second?.props.content)
      expect(first?.props.content.blocks).not.toBe(second?.props.content.blocks)
    }

    // True cycle must still be rejected cleanly without throwing.
    const cyclicBlock: Record<string, unknown> = { type: 'RichText', props: { id: 'rt-cycle', _v: 1, width: 'normal' } }
    ;(cyclicBlock.props as Record<string, unknown>).content = cyclicBlock
    const rejected = fromPuckData({ root: { props: { title: 'Cyclic' } }, content: [cyclicBlock] }, FULL_BLOCK_REGISTRY)
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) {
      expect(rejected.issues.join('\n')).toContain('circular reference')
    }
  })
})
