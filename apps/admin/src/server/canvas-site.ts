// What the blocks on the editor canvas show of the rest of the site, read the way the preview reads it.
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { getBuyerChatWidgetCopy } from '@platform/renderer/buyer-chat-widget'
import { attachmentFieldCopy, basketCopy } from '@platform/renderer/buyer-pages-templates'
import { prepareCompilePlan, resolveProductSpecRowsForLocale, siteBlockData } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { EditorLocale } from '@/editor/fields'
import type { CanvasSite } from '@/editor/storefront-block'
import { getDb } from './db.ts'
import { assembleMerchantSiteSpecFromDb, loadConfirmedFactsForSiteSpec, withoutHiddenFigures } from './merchant-site-compile.ts'
import type { AdminSession } from './session.ts'

async function readRecords(session: AdminSession, locale: EditorLocale): Promise<CanvasSite['records']> {
  const db = await getDb()
  const siteId = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1::uuid ORDER BY created_at ASC LIMIT 1', [session.tenantId])
    return res.rows[0]?.id
  })
  if (!siteId) return null
  const assembled = await assembleMerchantSiteSpecFromDb({ db, session, siteId, activeLocale: locale, filesOnRequest: true })
  const site = assembled.hiddenFactIds?.size ? withoutHiddenFigures(assembled.siteSpec, assembled.hiddenFactIds) : assembled.siteSpec
  const referenced = await loadConfirmedFactsForSiteSpec({ repos: createPgDatabaseRepositories(db), session, siteSpec: site })
  const input = {
    tenantId: session.tenantId,
    releaseId: 'editor-canvas',
    baseUrl: `https://${assembled.tenantSlug}.preview.invalid`,
    trustLevel: assembled.trustLevel,
    today: new Date().toISOString().slice(0, 10),
    site,
    theme: assembled.theme,
    confirmedFacts: new Map([...(assembled.certificateFacts ?? []), ...referenced]),
    assets: assembled.assets,
    buyerPages: assembled.buyerPages,
  }
  const plan = prepareCompilePlan(input, FULL_BLOCK_REGISTRY)
  const settings = plan.validatedSettings
  const shared = siteBlockData(input, settings, locale, plan.pagesById)

  const factsByProduct = new Map<string, typeof input.confirmedFacts>()
  for (const [id, fact] of input.confirmedFacts) {
    if (fact.subjectType !== 'PRODUCT' || !fact.subjectId) continue
    const own = factsByProduct.get(fact.subjectId) ?? new Map()
    factsByProduct.set(fact.subjectId, own.set(id, fact))
  }
  const specRows = [...factsByProduct].map(([productId, confirmedFacts]) => [
    productId,
    resolveProductSpecRowsForLocale({ productId, confirmedFacts, today: input.today, locale, defaultLocale: settings.defaultLocale }),
  ])

  return {
    settings: {
      defaultLocale: settings.defaultLocale,
      contact: settings.contact,
      header: { inquiryButton: settings.header.inquiryButton, nav: settings.header.nav },
    },
    pages: site.pages.map(({ id, route }) => ({ id, route })),
    products: [...(plan.publicProductsByLocale.get(locale)?.values() ?? [])],
    productSpecRows: Object.fromEntries(specRows),
    certificateNames: shared.certificateNames(),
    inquiryHref: shared.siteInquiryHref(),
    ...(assembled.inquiryForm ? { inquiryForm: assembled.inquiryForm } : {}),
  }
}

export async function readCanvasSite(session: AdminSession, locale: EditorLocale): Promise<CanvasSite> {
  const { dialogTitle, welcomeMessage, launcherLabel } = getBuyerChatWidgetCopy(locale)
  return {
    attachmentCopy: attachmentFieldCopy(locale),
    basketAddLabel: basketCopy(locale).add,
    chatCopy: { dialogTitle, welcomeMessage, launcherLabel },
    // without a database, or with a site that does not pass the publish checks yet, the blocks still show their own content
    records: await readRecords(session, locale).catch(() => null),
  }
}
