// H7-02/05/08. The caller supplies both commands and explicitly hands the confirmed one to the editor.
// Confirmation is an audited action, not an automatic draft write or a release.

import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import type { MerchantAssistantTurnResult } from '@platform/orchestration'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const first = 'Task Lighting for Precision Work'
const second = 'Custom Lamps for Modern Offices'
const initial = 'Browse Our Lighting Collection'
const chinese = '浏览灯具系列'

function home(headline: string): PageData {
  const form = coreRegistry.get('InquiryForm')
  if (!form) throw new Error('Inquiry form unavailable')
  const zh = headline === chinese
  return {
    root: { props: { title: zh ? '照明' : 'Lighting' } },
    content: [
      { type: 'Hero', props: { id: 'hero', headline, media: { kind: 'none' }, align: 'start' } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'ask', title: zh ? '联系销售' : 'Contact sales' } },
    ],
  }
}

async function fixture() {
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T13:35:00Z') })
  const { editor, runtime } = cluster
  const { tenancy, orchestration, growthOps } = runtime
  if (runtime.adapters.profile !== 'local' || !runtime.adapters.mail.sandbox) throw new Error('Local cluster required')
  const ip = '192.0.2.73'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@fixture.example', ip })
  if (!otp.codeForLocalDevOnly) throw new Error('Expected local fixture')
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    ip,
    userId: 'h7-owner',
    tenantName: 'Task Lighting',
    tenantSlug: 'task-lights',
    idempotencyKey: 'register-task-lights',
  })
  const userId = owner.userId
  const tenantId = tenant.id
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'h7-edit' })
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId, locale: 'en' })
  async function rpc<T>(name: string, input: unknown): Promise<T> {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + name, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const body = (await response.json()) as { ok: boolean; data: T }
    if (response.status !== 200 || !body.ok) throw new Error(name + ': ' + JSON.stringify(body))
    return body.data
  }

  const privacyPageId = randomUUID()
  const termsPageId = randomUUID()
  editor.seedSiteSettings(ctx, {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: ['en', 'zh-CN'],
    header: { logo: null, nav: [], languageSwitcher: true, inquiryButton: { enabled: true, label: { en: 'Inquiry', 'zh-CN': '询价' } } },
    footer: { columns: [], legal: { privacyPageId, termsPageId }, copyright: { en: 'Task Lighting', 'zh-CN': '工作照明' }, social: [], aiNotice: false },
    contact: { email: 'sales@fixture.example' },
    seo: { titleTemplate: { en: '%s', 'zh-CN': '%s' }, defaultDescription: { en: 'Lighting', 'zh-CN': '照明' } },
    analytics: {},
  })
  for (const [pageId, pageType, route, title] of [
    [privacyPageId, 'PRIVACY', '/privacy', 'Privacy'],
    [termsPageId, 'TERMS', '/terms', 'Terms'],
    [randomUUID(), 'NOT_FOUND', '/404', 'Not found'],
    [randomUUID(), 'CONTACT', '/contact', 'Contact'],
  ] as const) {
    editor.createPage(ctx, {
      pageId,
      pageType,
      route,
      sourceMode: 'TEMPLATE',
      locale: 'en',
      initialData: {
        root: { props: { title } },
        content: [{ type: 'RichText', props: { id: 'copy', content: { blocks: [{ type: 'p', children: [{ text: title }] }] }, width: 'normal' } }],
      },
    })
  }
  const pageId = randomUUID()
  editor.createPage(ctx, { pageId, pageType: 'HOME', route: '/', locale: 'en', sourceMode: 'TEMPLATE', initialData: home(initial), requiredBlockIds: ['ask'] })
  editor.autosaveDraft(ctx, { pageId, locale: 'zh-CN', expectedVersion: 1, pendingData: home(chinese) })
  const { token } = editor.createPreviewLink(ctx)
  const approvals = () => growthOps.auditLedger.queryForTenant(tenantId).filter((e) => e.action === 'assistant.action_card_confirmed')
  return { rpc, editor, runtime, orchestration, pageId, token, ctx, approvals, tenantId, userId }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('previews only the chosen assistant edit after explicit handoff, then restores the bilingual draft on undo', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('In-process cluster only')
  })
  vi.stubGlobal('fetch', network)
  const { rpc, editor, runtime, orchestration, pageId, token, ctx, approvals, tenantId, userId } = await fixture()
  const model = vi.spyOn(runtime.modelGateway, 'invoke')
  const publish = vi.spyOn(runtime.siteEngine, 'publishStaticRelease')

  function checkDraft(version: number, english: string) {
    const page = editor.getPage(ctx, pageId)
    expect(page.draftVersion).toBe(version)
    expect(page.locales).toStrictEqual({ en: home(english), 'zh-CN': home(chinese) })
    expect(page.staleLocales).toEqual(english === initial ? [] : ['zh-CN'])
    const { files } = editor.renderPreviewByToken({ token, industry: 'lighting' })
    for (const [path, expected] of [
      ['index.html', english],
      ['zh-CN/index.html', chinese],
    ] as const) {
      const html = files[path]?.content ?? ''
      const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
      expect([...main.matchAll(/<h1\b[^>]*>([^<]*)<\/h1>/g)].map((m) => m[1])).toEqual([expected])
      expect(main).not.toContain(second)
      expect(main.match(/<form\b[^>]*action="\/_api\/inquiry"/g)).toHaveLength(1)
    }
  }

  async function propose(nextValue: string) {
    const utterance = '把首页标题改成 ' + nextValue
    const patchPayload: EditorCommand = { kind: 'UPDATE_TEXT_FIELD', locale: 'en', blockId: 'hero', propKey: 'headline', nextValue }
    const turn = await rpc<MerchantAssistantTurnResult>('assistant.chatTurn', { utterance, targetId: pageId, patchPayload })
    expect(turn).toMatchObject({ intent: 'EDIT_SITE_PATCH', mode: 'CONFIRMATION_REQUIRED' })
    const card = turn.confirmationCard
    if (!card) throw new Error('Missing edit proposal')
    expect(card).toMatchObject({
      tenantId,
      requestedByUserId: userId,
      intent: 'EDIT_SITE_PATCH',
      requiredPermission: 'page.edit',
      status: 'PENDING_CONFIRMATION',
      impactPreview: { targetId: pageId, patchPayload, promptPreview: utterance },
    })
    checkDraft(2, initial)
    return card
  }

  checkDraft(2, initial)
  const chosen = await propose(first)
  const later = await propose(second)
  expect(chosen.cardId).not.toBe(later.cardId)
  expect(approvals()).toHaveLength(0)
  const confirmed = await orchestration.confirmAssistantActionCard(ctx, chosen.cardId)
  expect(confirmed).toStrictEqual({ ...chosen, status: 'CONFIRMED_EXECUTED' })
  const receipt = approvals()
  expect(receipt).toMatchObject([
    {
      tenantId,
      actorId: userId,
      targetType: 'assistant_action_card',
      targetId: chosen.cardId,
      safeMetadata: { intent: 'EDIT_SITE_PATCH', requiredPermission: 'page.edit', requestedByUserId: userId },
    },
  ])
  checkDraft(2, initial)

  const { targetId, patchPayload } = confirmed.impactPreview
  const applied = await rpc('editor.applyCommand', { pageId: targetId, viewportMode: 'DESKTOP', command: patchPayload })
  expect(applied).toMatchObject({ pageId, draftVersion: 3 })
  checkDraft(3, first)
  await expect(orchestration.confirmAssistantActionCard(ctx, chosen.cardId)).rejects.toMatchObject({ code: 'invalid_state' })
  expect(approvals()).toStrictEqual(receipt)
  checkDraft(3, first)
  editor.undo(ctx, pageId)
  checkDraft(4, initial)
  expect(editor.listVersions(ctx, pageId).map((v) => v.version)).toEqual([1, 2, 3, 4])
  expect(runtime.growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(model).not.toHaveBeenCalled()
  expect(publish).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
