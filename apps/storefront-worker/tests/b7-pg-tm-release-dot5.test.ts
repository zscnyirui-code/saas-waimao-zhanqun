// B7-04 / C5-09. The caller explicitly projects confirmed sentence memory into two
// product pages. No translation provider, automatic binding or external publication.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb } from '../../../packages/db/src/testing.ts'
import { createTranslationMemoryRepository } from '../../../packages/db-repositories/src/translation-memory-repo.ts'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'b7000000-0000-4000-8000-000000000401'
const owner = { tenantId, userId: 'b7000000-0000-4000-8000-000000000402' }
const editor = { tenantId, userId: 'b7000000-0000-4000-8000-000000000403' }
const targets = ['zh-CN', 'zh-TW'] as const
type Target = (typeof targets)[number]
const locales = ['en', ...targets] as const
const sourceText = 'The L-120 panel has a brushed finish.'
const original = { en: sourceText, 'zh-CN': 'L-120 面板采用拉丝表面处理。', 'zh-TW': 'L-120 面板採用拉絲表面處理。' }
const corrected = { ...original, 'zh-TW': 'L-120 面板採用髮絲紋表面處理。' }
const pages = [
  { id: 'b7000000-0000-4000-8000-000000000404', route: '/panel', title: 'Panel L-120' },
  { id: 'b7000000-0000-4000-8000-000000000405', route: '/finish-guide', title: 'Finish guide' },
] as const
const segment = (targetLocale: Target) => ({ sourceLocale: 'en', targetLocale, sourceText })
function documentBody(title: string, text: string) {
  const content = { blocks: [{ type: 'p', children: [{ text }] }] }
  return { root: { props: { title } }, content: [{ type: 'RichText', props: { id: 'finish', _v: 1, width: 'normal', content } }] }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('selectively republishes a re-confirmed Traditional Chinese sentence used by two pages without changing the source or Simplified Chinese', async () => {
  const files = loadMigrations()
  const fixture = await createTestDb({ engine: 'pglite', files, cache: false })
  try {
    const migrations = await fixture.admin.query<{ name: string }>('SELECT name FROM schema_migration ORDER BY name')
    expect(migrations.rows.map((row) => row.name)).toEqual(files.map((file) => file.name))
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'panel-finish','Sample Lighting','示例照明','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account (id,email,display_name) VALUES ($1,'tm-owner@example.test','Owner'),($2,'tm-editor@example.test','Editor')", [
        owner.userId,
        editor.userId,
      ])
      await tx.query("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE'),($1,$3,'EDITOR','ACTIVE')", [
        tenantId,
        owner.userId,
        editor.userId,
      ])
    })
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    vi.stubEnv('ADAPTER_MODE', undefined)
    const outbound = vi.fn(() => {
      throw new Error('This workflow stays in memory')
    })
    vi.stubGlobal('fetch', outbound)
    const now = () => new Date('2026-12-13T13:00:00Z')
    const runtime = createPlatformBackendRuntime({ now })
    const { siteEngine, adapters } = runtime
    expect(adapters.profile).toBe('local')
    const model = vi.spyOn(runtime.modelGateway, 'invoke')
    const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'panel-finishes')
    expect(hostname).toMatch(/\.test$/)
    const baseUrl = 'https://' + hostname
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
    const renderer = createStaticSiteRenderer()
    const memory = () => createTranslationMemoryRepository(fixture.db)
    const rows = () =>
      fixture.db.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const result = await tx.query<{ id: string; locale: string; text: string; actor: string; version: string }>(
          'SELECT id,target_locale AS locale,target_text AS text,confirmed_by AS actor,xmin::text AS version FROM translation_memory WHERE tenant_id=$1 AND source_locale=$2 AND source_text=$3 ORDER BY target_locale',
          [tenantId, 'en', sourceText],
        )
        return result.rows
      })
    async function compile(releaseId: string) {
      const demo = buildDemoCompileInput()
      const allPages = [...demo.site.pages]
      for (const { id, route, title } of pages) {
        // A fresh reader per page: neither the test's expected values nor an earlier rendering supply the translations.
        const reader = memory()
        async function translated(locale: Target) {
          const value = await reader.lookup(owner, segment(locale))
          if (value === null) throw new Error('No confirmed sentence for ' + locale)
          return documentBody(title, value)
        }
        const localized = { en: documentBody(title, sourceText), 'zh-CN': await translated('zh-CN'), 'zh-TW': await translated('zh-TW') }
        allPages.push({ id, route, type: 'CUSTOM', document: { schemaVersion: 1, locales: localized } })
      }
      const site = { settings: { ...demo.site.settings, locales: [...locales] }, pages: allPages }
      const result = renderer.compileStaticSiteRelease({ ...demo, tenantId, baseUrl, site, releaseId, today: now().toISOString().slice(0, 10) })
      return { tenantId, releaseId, trustLevel: demo.trustLevel, files: result.files }
    }
    async function read(releaseId: string, expected: typeof original) {
      expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
      const snapshots = new Map<string, string>()
      for (const { route, title } of pages) {
        for (const locale of locales) {
          const path = (locale === 'en' ? '' : '/' + locale) + route
          const res = await worker.fetch(new Request(baseUrl + path))
          expect(res.status, path).toBe(200)
          expect(res.headers.get('content-type')).toContain('text/html')
          const html = await res.text()
          expect(html).toContain('<html lang="' + locale + '"')
          expect(html).toContain('<title>' + title)
          const body = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
          const paragraphs = [...body.matchAll(/<p>([^<]+)<\/p>/g)].map((match) => match[1])
          expect(paragraphs, path).toEqual([expected[locale]])
          snapshots.set(path, html)
        }
      }
      expect(snapshots.size).toBe(6)
      return snapshots
    }

    const writer = memory()
    for (const locale of targets) {
      await writer.confirm(owner, { ...segment(locale), targetText: original[locale] })
      expect(await memory().lookup(editor, { ...segment(locale), sourceText: sourceText.replace('L-120', 'L-120S') })).toBeNull()
    }
    const initial = await rows()
    expect(initial).toHaveLength(2)
    for (const locale of targets) expect(initial.find((row) => row.locale === locale)).toMatchObject({ text: original[locale], actor: owner.userId })
    const first = await compile('finish-v1')
    await siteEngine.publishStaticRelease(first)
    const live = await read(first.releaseId, original)

    await memory().confirm(editor, { ...segment('zh-TW'), targetText: corrected['zh-TW'] })
    const changed = await rows()
    expect(changed).toHaveLength(2)
    expect(changed.find((row) => row.locale === 'zh-CN')).toEqual(initial.find((row) => row.locale === 'zh-CN'))
    const previous = initial.find((row) => row.locale === 'zh-TW')
    const revised = changed.find((row) => row.locale === 'zh-TW')
    expect(revised).toMatchObject({ id: previous?.id, text: corrected['zh-TW'], actor: editor.userId })
    expect(revised?.version).not.toBe(previous?.version)
    const second = await compile('finish-v2')
    expect(await read(first.releaseId, original)).toEqual(live)
    await siteEngine.publishStaticRelease(second)
    const updated = await read(second.releaseId, corrected)
    expect([...live.keys()].filter((path) => updated.get(path) !== live.get(path)).sort()).toEqual(['/zh-TW/finish-guide', '/zh-TW/panel'])
    for (const { route } of pages) {
      const path = '/zh-TW' + route
      expect(updated.get(path)).toBe(live.get(path)?.replace(original['zh-TW'], corrected['zh-TW']))
    }
    expect(await rows()).toEqual(changed)
    expect(model).not.toHaveBeenCalled()
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    await fixture.close()
  }
}, 120_000)
