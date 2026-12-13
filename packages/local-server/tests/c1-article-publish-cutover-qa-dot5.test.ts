import { randomUUID } from 'node:crypto'
import { resolveAppProfile } from '@platform/adapters'
import type { EditorCommand } from '@platform/editor-engine'
import type { ComponentData, PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const host = 'field-notes.sites.neutral-host.test'
const route = '/field-notes'
const headline = 'Choosing a workshop light'
const original = 'Compare the original diffuser samples.'
const revision = 'Compare the revised lens samples.'

// Same article ID and headline in both releases. Only the rich-text paragraph changes.
function article(text: string): ComponentData {
  return {
    type: 'ArticleBody',
    props: { id: 'guide', _v: 1, headline, content: { blocks: [{ type: 'p', children: [{ text }] }] } },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps the published article body on all buyer routes during edits and switches only on explicit republish', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected external fetch in local article test')
  })
  vi.stubGlobal('fetch', network)
  expect(resolveAppProfile()).toBe('local')
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-01T10:00:00Z') })
  const { tenancy, adapters } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.45'
  const otp = await tenancy.requestLoginOtp({ email: 'editor@lighting.example', ip })
  const { owner, tenant } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-guide-editor',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-guide-lighting',
    idempotencyKey: 'guide-registration',
    ip,
  })
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId: tenant.id, userId: owner.userId, locale: 'en' })
  const pageId = randomUUID()
  async function rpc(procedure: string, body: unknown) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    const result = await response.json()
    expect(result, procedure).toMatchObject({ ok: true })
    expect(response.status, procedure).toBe(200)
    return result
  }

  async function publish() {
    const result = await rpc('site.compileAndPublish', { domainHostname: host, industry: 'lighting' })
    const pointer = await adapters.edgeKv.resolveHost(host)
    expect(pointer).toMatchObject({ tenantId: tenant.id, releaseId: expect.any(String) })
    expect(result).toMatchObject({ data: { domainHostname: host, releaseId: pointer?.releaseId } })
    return pointer
  }

  async function edit(command: EditorCommand, draftVersion: number, content: ComponentData[]) {
    const result = await rpc('editor.applyCommand', { pageId, viewportMode: 'DESKTOP', command })
    expect(result).toMatchObject({ data: { pageId, draftVersion, locales: { en: { content } } } })
  }

  async function checkBuyers(visible: string, absent: string) {
    for (const path of [route, '/en' + route, '/zh-TW' + route]) {
      const response = await cluster.fetch(new Request('https://' + host + path))
      expect(response.status, path).toBe(200)
      expect(response.headers.get('content-type'), path).toContain('text/html')
      const html = await response.text()
      const articles = [...html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)]
      expect(articles, path).toHaveLength(1)
      expect(articles[0]?.[1], path).toContain(headline)
      expect(articles[0]?.[1], path).toContain(visible)
      expect(html, path).not.toContain(absent)
    }
  }

  // The traditional Chinese home enables that locale. The ordinary custom page has only an English source.
  const home: PageData = {
    root: { props: { title: '照明展示' } },
    content: [{ type: 'RichText', props: { id: 'intro', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: '工業照明' }] }] } } }],
  }
  await rpc('editor.createPage', { pageType: 'HOME', route: '/', locale: 'zh-TW', initialData: home })
  const initialData: PageData = { root: { props: { title: 'Field notes' } }, content: [article(original)] }
  const created = await rpc('editor.createPage', { pageId, pageType: 'CUSTOM', route, locale: 'en', initialData })
  expect(created).toMatchObject({ data: { pageId, draftVersion: 1 } })
  const first = await publish()
  await checkBuyers(original, revision)

  await edit({ kind: 'DELETE_BLOCK', blockId: 'guide', locale: 'en' }, 2, [])
  await checkBuyers(original, revision)
  const next = article(revision)
  await edit({ kind: 'INSERT_BLOCK', index: 0, block: next, locale: 'en' }, 3, [next])
  expect(await adapters.edgeKv.resolveHost(host)).toEqual(first)
  await checkBuyers(original, revision)

  const second = await publish()
  expect(second?.releaseId).not.toBe(first?.releaseId)
  await checkBuyers(revision, original)
  expect(network).not.toHaveBeenCalled()
})
