// @vitest-environment happy-dom
// What a merchant types in "Block props & i18n" must be the stored and published draft, not a panel-only copy.
// Real EditorClient, real saveDraft and site compile on PGlite; only the server-action transport is replaced.
import { randomUUID } from 'node:crypto'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const server = vi.hoisted(() => ({ save: vi.fn() }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: server.save, previewAction: vi.fn(), publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: false, message: 'off' }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

import { demoHomePage, requiredBlockIdsOf } from '@/app/editor/demo-page'
import { EditorClient } from '@/app/editor/editor-client'
import { toPuckData } from '@/editor/puck-data'
import { assembleMerchantSiteSpecFromDb, compileAndCutoverStorefrontRelease } from '@/server/merchant-site-compile'
import { createHomeDraft, loadHomeDraft, saveDraft } from '@/server/pages'

let tdb: TestDb
const siteId = randomUUID()
const session = { tenantId: randomUUID(), userId: randomUUID() }

beforeAll(async () => {
  tdb = await createTestDb()
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'panel', 'panel', 'panel', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [session.tenantId],
    )
    await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [session.userId, 'panel@neutral-host.test'])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [session.tenantId, session.userId])
    await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en','zh-CN'])`, [siteId, session.tenantId])
  })
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

it('saves, reloads and publishes the headline and subheadline typed in the block panel, per language', async () => {
  const db = createEntryDb(tdb.appDriver, 'admin')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const first = demoHomePage('en')
  const { pageId } = await createHomeDraft(db, session, siteId, 'en', first, 'en')
  server.save.mockImplementation((id, locale, baseVersion, data) =>
    saveDraft(db, session, { pageId: id, locale, baseVersion, data, requiredBlockIds: requiredBlockIdsOf(first), uiLocale: 'en' }),
  )
  let version = 1
  for (const [locale, headline] of [
    ['en', 'Headline typed in the panel'],
    ['zh-CN', '面板里输入的主标题'],
  ] as const) {
    if (locale === 'zh-CN') {
      const added = await saveDraft(db, session, {
        pageId,
        locale,
        baseVersion: version,
        data: toPuckData(demoHomePage('zh-CN')),
        requiredBlockIds: requiredBlockIdsOf(first),
      })
      expect(added).toMatchObject({ ok: true })
      version += 1
    }
    const loaded = await loadHomeDraft(db, session, locale)
    if (loaded.status !== 'ok' || !loaded.page) throw new Error('no draft')
    const messages = MESSAGES[locale]
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const children = h(EditorClient, {
      locale,
      initialPage: loaded.page,
      requiredBlockIds: requiredBlockIdsOf(loaded.page),
      persisted: { siteId, pageId, draftVersion: version },
    })
    await act(async () => root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children })))
    await act(async () => host.querySelector<HTMLButtonElement>('[data-editor-props-toggle]')?.click())
    for (const [key, value] of [
      ['headline', headline],
      ['subheadline', `${headline} - sub`],
    ] as const) {
      const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-field-input="${key}"]`)
      if (!field) throw new Error(`no ${key} field`)
      const proto = field.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
      await act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, value)
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(field.value).toBe(value)
    }
    const saved = server.save.mock.calls.length
    await act(async () => host.querySelector<HTMLButtonElement>('[data-save-block-props]')?.click())
    await vi.waitFor(() => expect(server.save.mock.calls.length).toBeGreaterThan(saved))
    await act(async () => {
      await server.save.mock.results.at(-1)?.value
    })
    await act(async () => root.unmount())
    host.remove()
    version += 1

    const reloaded = await loadHomeDraft(db, session, locale)
    if (reloaded.status !== 'ok' || !reloaded.page) throw new Error('no draft after save')
    const hero = reloaded.page.content.find((block) => block.type === 'Hero')
    expect(hero?.props).toMatchObject({ headline, subheadline: `${headline} - sub` })
    expect(reloaded.draftVersion).toBe(version)

    const assembled = await assembleMerchantSiteSpecFromDb({ db, session, siteId, activeLocale: locale, activeHomePage: reloaded.page })
    let published: Record<string, { content: string | Uint8Array }> = {}
    await compileAndCutoverStorefrontRelease({
      target: {
        siteEngine: {
          validatePlatformSubdomain: (label) => ({ allowed: true, normalizedLabel: label }),
          allocatePlatformSubdomain: (_tenant, label) => `${label}.sites.neutral-host.test`,
          publishStaticRelease: async (input) => {
            published = input.files
            return { storagePrefix: 'releases/r1/' }
          },
        },
      },
      repos: {} as never,
      session,
      releaseId: randomUUID(),
      assembled,
      confirmedFacts: new Map(),
    })
    expect(Object.values(published).some((f) => String(f.content).includes(headline))).toBe(true)
  }
}, 120_000)
