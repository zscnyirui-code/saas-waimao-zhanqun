// C3-14 / C4-01: the AI instruction works on the page that is open, not only on the home page. Real "New page", real
// page rows, real server action; the call is the one the panel makes. The provider is stubbed.
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { aiProposeAction, saveDraftAction } from '@/app/editor/actions'
import { demoHomePage, requiredBlockIdsOf } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'
import { MODEL_ENV, modelStub, openAiEditDb, type Person } from './site-ai-edit-fixture'

const FACT = '11111111-1111-4111-8111-111111111111'

describe('AI edit on a page other than the home page', () => {
  let env: Awaited<ReturnType<typeof openAiEditDb>>
  let acme: Person & { pageId: string }
  const model = modelStub()
  const draft = async (pageId: string) =>
    (await env.sql<{ v: number; page: PageData }>("SELECT draft_version AS v, draft_data->'locales'->'en' AS page FROM page WHERE id = $1::uuid", [pageId]))[0]

  beforeAll(async () => {
    for (const [k, v] of Object.entries(MODEL_ENV)) vi.stubEnv(k, v)
    vi.stubGlobal('fetch', model.fetchStub)
    env = await openAiEditDb()
    who.getDb.mockResolvedValue(env.db)
    acme = await env.workspace('acme')
    who.session = acme
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await env?.tdb.close()
  })

  it('previews a headline change on a new page, and the result can be saved to that page', async () => {
    const before = await draft(acme.pageId)
    if (!before) throw new Error('page missing')
    // The new page has its own inquiry form, not the home page's
    expect(requiredBlockIdsOf(before.page)).toEqual(['form-main'])
    expect(requiredBlockIdsOf(demoHomePage('en'))).not.toContain('form-main')
    model.answerWith({ ops: [{ op: 'replace', path: '/content/0/props/headline', value: 'Our workshop' }], summary: 'New headline' })
    const res = await aiProposeAction(toPuckData(before.page), 'Change the headline to Our workshop', 'en')
    expect(res).toMatchObject({ ok: true, mode: 'gateway', changed: [{ id: 'hero-main', type: 'Hero' }], removed: [] })
    if (!res.ok) return
    expect(await draft(acme.pageId)).toEqual(before)
    expect(await saveDraftAction(acme.pageId, 'en', before.v, res.data)).toEqual({ ok: true, draftVersion: before.v + 1 })
    expect((await draft(acme.pageId))?.page.content[0]?.props.headline).toBe('Our workshop')
  })

  it("still refuses to remove that page's own inquiry form", async () => {
    const page = (await draft(acme.pageId))?.page
    if (!page) throw new Error('page missing')
    model.answerWith({ ops: [{ op: 'remove', path: '/content/1' }], summary: 'Remove the form' })
    const res = await aiProposeAction(toPuckData(page), 'Remove the form', 'en')
    if (res.ok) throw new Error('the inquiry form was removed')
    expect(res.issues.join('\n')).toMatch(/required blocks missing.*form-main/)
  })

  it('still refuses to replace a confirmed fact on that page with typed text', async () => {
    const page = (await draft(acme.pageId))?.page
    if (!page) throw new Error('page missing')
    const withFact = structuredClone(page)
    withFact.content.push({
      type: 'FeatureStrip',
      props: {
        id: 'strip-about',
        items: [
          { icon: 'factory', title: 'Own factory', text: { $fact: FACT } },
          { icon: 'truck', title: 'On-time delivery' },
        ],
      },
    } as PageData['content'][number])
    model.answerWith({ ops: [{ op: 'replace', path: '/content/2/props/items/0/text', value: 'Very large' }], summary: 'New text' })
    const res = await aiProposeAction(toPuckData(withFact), 'Change the factory text', 'en')
    if (res.ok) throw new Error('the bound fact was replaced')
    expect(res.issues.join('\n')).toContain(`block strip-about property items must stay bound to fact ${FACT}`)
  })

  it('keeps the home page rules: its inquiry form cannot be removed, its headline can change', async () => {
    const home = demoHomePage('en')
    const hero = home.content.findIndex((b) => b.type === 'Hero')
    model.answerWith({ ops: [{ op: 'replace', path: `/content/${hero}/props/headline`, value: 'Good lamps' }], summary: 's' })
    expect(await aiProposeAction(toPuckData(home), 'Change the headline to Good lamps', 'en')).toMatchObject({ ok: true })
    const [formId] = requiredBlockIdsOf(home)
    const at = home.content.findIndex((b) => b.props.id === formId)
    expect(at).toBeGreaterThanOrEqual(0)
    model.answerWith({ ops: [{ op: 'remove', path: `/content/${at}` }], summary: 's' })
    const res = await aiProposeAction(toPuckData(home), 'Remove the form', 'en')
    if (res.ok) throw new Error('the inquiry form was removed')
    expect(res.issues.join('\n')).toContain(String(formId))
  })
})
