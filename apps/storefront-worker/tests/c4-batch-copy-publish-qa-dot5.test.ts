// C4-03/04/06/07: staging and applying a valid, deterministic patch are distinct from publishing.
// No model calls, external requests or inquiry submissions.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createDomainHealthAndBatchPatchSuite } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c4000000-0000-4000-8000-000000000021'
const guides = [
  {
    id: 'c4000000-0000-4000-8000-000000000022',
    route: '/bench-lights',
    en: 'Choosing a workbench lamp',
    zh: '工作台灯具选型',
    note: 'Include the mounting height with your inquiry.',
  },
  {
    id: 'c4000000-0000-4000-8000-000000000023',
    route: '/reading-lights',
    en: 'Choosing a reading lamp',
    zh: '阅读灯选型',
    note: 'Tell us which plug your reading lamp needs.',
  },
] as const

function prompt(text: string) {
  return { type: 'CtaBanner', props: { id: 'quote-hint', headline: 'Request a quote', text, action: { label: 'Ask us', link: { kind: 'inquiry' } } } }
}

function content(title: string, note?: string) {
  return {
    root: { props: { title } },
    content: [
      { type: 'Hero', props: { id: 'intro', headline: title, media: { kind: 'none' }, align: 'start' } },
      {
        type: 'InquiryForm',
        props: {
          id: 'contact',
          title: 'Inquiry',
          extraFields: [],
          submitLabel: 'Send',
          successMessage: 'Thank you.',
          consentText: 'Please reply to this inquiry.',
        },
      },
      ...(note ? [prompt(note)] : []),
    ],
  }
}

function fixture(withPrompts: boolean): CompileInput['site'] {
  const { site } = buildDemoCompileInput()
  const pages = guides.map(({ id, route, en, zh, note }) => ({
    id,
    route,
    type: 'CUSTOM' as const,
    document: { schemaVersion: 1, locales: { en: content(en, withPrompts ? note : undefined), 'zh-CN': content(zh) } },
  }))
  return { ...site, pages: [...site.pages, ...pages] }
}

// The batch API returns opaque page records. Check the entire site before compiling that actual result.
function checkDraft(actual: unknown, expected: CompileInput['site']): asserts actual is CompileInput['site'] {
  expect(actual).toStrictEqual(expected)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('stages and commits two English guide prompts together, but only an explicit release changes the buyer pages', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('External requests disabled for the local batch fixture')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'guide-batch')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime })
  const batch = createDomainHealthAndBatchPatchSuite({ blockRegistry: renderer.fullBlockRegistry })
  const original = fixture(false)
  const source = { settings: original.settings, pages: original.pages.map((page) => ({ ...page })) }
  const before = structuredClone(source)
  const pointer = () => runtime.adapters.edgeKv.resolveHost(host)

  function compile(site: CompileInput['site'], releaseId: string) {
    return renderer.compileStaticSiteRelease({ ...buildDemoCompileInput(), baseUrl, tenantId, site, releaseId, trustLevel: 'T1' })
  }
  async function publish(releaseId: string, artifact: ReturnType<typeof compile>) {
    await runtime.siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel: 'T1', servingState: 'NORMAL', files: artifact.files })
    expect(await pointer()).toMatchObject({ tenantId, releaseId })
  }
  async function get(path: string) {
    const response = await worker.fetch(new Request(baseUrl + path))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type'), path).toContain('text/html')
    return response.text()
  }
  async function readBuyers(publishedPrompts: boolean) {
    const unchanged = new Map<string, string>()
    const english = new Map<string, string>()
    for (const guide of guides) {
      for (const prefix of ['', '/zh-CN']) {
        const path = prefix + guide.route
        const html = await get(path)
        const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
        expect(main, path).toContain(prefix ? guide.zh : guide.en)
        expect(main, path).toContain('id="inquiry"')
        expect(main, path).toContain('action="/_api/inquiry"')
        const hasPrompt = publishedPrompts && !prefix
        for (const other of guides) expect(main.split(other.note).length - 1, path).toBe(hasPrompt && other.id === guide.id ? 1 : 0)
        const banner = main.match(/<section\b[^>]*\bid="quote-hint"[^>]*>([\s\S]*?)<\/section>/)?.[1]
        if (hasPrompt) {
          expect(banner).toContain(guide.note)
          expect(banner).toMatch(/<a\b[^>]*href="#inquiry"[^>]*>Ask us<\/a>/)
        } else expect(banner).toBeUndefined()
        if (prefix) unchanged.set(path, html)
        else english.set(path, html)
      }
    }
    for (const path of ['/', '/zh-CN']) unchanged.set(path, await get(path))
    return { pointer: await pointer(), english, unchanged }
  }

  const first = compile(original, 'batch-v1')
  await publish('batch-v1', first)
  const live = await readBuyers(false)
  const staged = batch.stageMultiPagePatchBatch({
    tenantId,
    site: source,
    locale: 'en',
    perPagePatches: guides.map(({ id, note }) => ({
      pageId: id,
      summary: note,
      operations: [{ op: 'add', path: '/content/-', value: prompt(note) }],
    })),
  })
  expect(staged).toMatchObject({ tenantId, applied: false, batchId: expect.any(String) })
  expect(staged.affectedPages).toEqual(guides.map(({ id, route, note }) => ({ pageId: id, route, summary: note })))
  expect(source).toStrictEqual(before)
  expect(await readBuyers(false)).toEqual(live)

  const applied: unknown = batch.commitMultiPagePatchBatch(tenantId, staged.batchId)
  checkDraft(applied, fixture(true))
  expect(source).toStrictEqual(before)
  const next = compile(applied, 'batch-v2')
  expect(await readBuyers(false)).toEqual(live)

  await publish('batch-v2', next)
  const updated = await readBuyers(true)
  expect(updated.unchanged).toEqual(live.unchanged)
  const reverted: unknown = batch.rollbackMultiPagePatchBatch(tenantId, staged.batchId)
  checkDraft(reverted, before)
  expect(compile(reverted, 'draft-undo').files).toEqual(first.files)
  expect(await readBuyers(true)).toEqual(updated)
  expect(network).not.toHaveBeenCalled()
})
