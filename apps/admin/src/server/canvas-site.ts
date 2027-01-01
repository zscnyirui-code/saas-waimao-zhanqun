// What the blocks on the editor canvas show of the rest of the site, read the way the preview reads it.
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { getBuyerChatWidgetCopy } from '@platform/renderer/buyer-chat-widget'
import { attachmentFieldCopy, basketCopy } from '@platform/renderer/buyer-pages-templates'
import { companyFigures, prepareCompilePlan, resolveProductSpecRowsForLocale, siteBlockData, withRecordsAndFacts } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import type { EditorLocale } from '@/editor/fields'
import type { CanvasSite } from '@/editor/storefront-block'
import { getDb } from './db.ts'
import { assembleMerchantSiteSpecFromDb, loadConfirmedFactsForSiteSpec, withoutHiddenFigures } from './merchant-site-compile.ts'
import type { AdminSession } from './session.ts'
import { PACK_ENUM_LABELS } from './spec-names.ts'

async function readRecords(session: AdminSession, locale: EditorLocale): Promise<CanvasSite['records']> {
  const db = await getDb()
  const siteId = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1::uuid ORDER BY created_at ASC LIMIT 1', [session.tenantId])
    return res.rows[0]?.id
  })
  if (!siteId) return null
  const assembled = await assembleMerchantSiteSpecFromDb({ db, session, siteId, activeLocale: locale, filesOnRequest: true, starterFilesOptional: true })
  const site = assembled.hiddenFactIds?.size ? withoutHiddenFigures(assembled.siteSpec, assembled.hiddenFactIds) : assembled.siteSpec
  const listing = assembled.shopListing
  const referenced = await loadConfirmedFactsForSiteSpec({ repos: createPgDatabaseRepositories(db), session, siteSpec: { ...site, listing } as typeof site })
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
    factEnumLabels: PACK_ENUM_LABELS,
    buyerPages: assembled.buyerPages,
  }
  const plan = prepareCompilePlan(input, FULL_BLOCK_REGISTRY)
  const settings = plan.validatedSettings
  const shared = siteBlockData(input, settings, locale, plan.pagesById)

  // what publishing puts into a section that names none of its own: the live products, and the certificates on record
  const wall = (showNumber: boolean) => ({ type: 'CertificateWall', props: { id: `wall-${showNumber}`, _v: 1, source: { kind: 'all' }, showNumber } })
  const [filled, ...walls] = withRecordsAndFacts(
    input,
    plan,
    {
      root: { props: { title: '' } },
      content: [{ type: 'Catalog', props: { id: 'listing', _v: 1, ...listing } }, wall(false), wall(true)],
    } as unknown as PageData,
    locale,
  ).content.map((block) => block.props as { items?: Record<string, unknown>[]; source?: { certificates?: string[] } })
  const [certificateNames, numberedCertificateNames] = walls.map(({ source }) => source?.certificates ?? shared.certificateNames())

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
    pages: site.pages.map(({ id, route, type }) => ({ id, route, type })),
    products: [...(plan.publicProductsByLocale.get(locale)?.values() ?? [])],
    productSpecRows: Object.fromEntries(specRows),
    certificateNames: certificateNames ?? [],
    ...(numberedCertificateNames ? { numberedCertificateNames } : {}),
    ...(input.buyerPages ? { companyFigures: companyFigures(input) } : {}),
    ...(listing ? { shopListing: { totalCount: listing.totalCount, items: filled?.items ?? [] } } : {}),
    inquiryHref: shared.siteInquiryHref(),
    recordsProductList: shared.recordsProductList,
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
