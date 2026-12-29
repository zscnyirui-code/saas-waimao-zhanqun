import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { ArticleDraftEditor } from '@/app/marketing/content-hub/draft-editor'
import { publishReason, TranslationMissing } from '@/app/marketing/publish-blocked'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { platformName } from '@/lib/platform-names'
import { CROSS_SITE_SIMILARITY_LIMIT } from '@/server/marketing-evidence'
import { memberMay } from '@/server/member-may'
import { loadF6ContentHubWorkspace } from '@/server/r3-marketing-store'
import { requireSession } from '@/server/session'
import { CopyPostButton } from './copy-post-button'

export const dynamic = 'force-dynamic'

const CONTENT_KIND_LABELS: Readonly<Record<string, { readonly zh: string; readonly en: string }>> = {
  APPLICATION_GUIDE: { zh: '应用指南', en: 'Application Guide' },
  SELECTION_GUIDE: { zh: '选型知识', en: 'Selection Guide' },
  CERTIFICATION_GUIDE: { zh: '认证解读', en: 'Certification Guide' },
  FACTORY_NEWS: { zh: '工厂动态', en: 'Factory News' },
  TRADE_SHOW_PREVIEW: { zh: '展会预告', en: 'Trade Show Preview' },
  TECHNICAL_ARTICLE: { zh: '技术选型与标准解读', en: 'Technical Selection Article' },
  APPLICATION_NOTE: { zh: '工程应用方案', en: 'Engineering Application Note' },
  CASE_STUDY: { zh: '项目交付案例', en: 'Project Case Study' },
  WHITEPAPER: { zh: '留资白皮书手册', en: 'Gated Whitepaper' },
  FAQ_CLUSTER: { zh: '采购常见问答', en: 'Procurement FAQ Cluster' },
}

const CONTENT_ERROR_MESSAGES: Readonly<Record<string, { readonly zh: string; readonly en: string }>> = {
  fact_evidence_required: {
    zh: '请至少勾选 1 条已确认的商户事实或平台行业知识库条目后再核验或发布。',
    en: 'Select at least one confirmed merchant fact or Industry Knowledge Base entry before reviewing or publishing.',
  },
  unsupported_claims: {
    zh: '文章里有些说法没有所选事实支撑（认证、数值、除菌或净化等功效、“第一”“最好”之类的说法，或拿其他品牌作比较）。请改掉这些话，或先确认一条写明同样内容的事实并勾选它。',
    en: 'The article has certification or numeric claims, germ-killing or purification claims, “best” or “number one” wording, or comparisons with other brands that the selected facts do not back. Change the wording, or first confirm a fact that says the same thing and select it.',
  },
  certification_not_checked: {
    zh: '下面这些认证还没有经过平台核对，不能写进文章或引用：请在“事实”页的证书一栏上传证书文件并送核对。',
    en: 'These certifications have not been checked yet, so an article cannot cite or claim them. Add the certificate on the Facts page and send it for checking.',
  },
  unsafe_link: {
    zh: '文章里有不允许的链接（只能用 http、https、mailto、tel 或本站的相对路径），因此没有自动发布。买家页面上这个链接只会显示为普通文字。',
    en: 'The article has a link that is not allowed (only http, https, mailto, tel or a path on your own site), so it was not published automatically. The buyer page shows that link as plain text only.',
  },
  cross_site_uniqueness_failed: {
    zh: '独特性检查未通过（与平台内其他站点或本站已发布文章相似度 ≥ 70%），请补充独有工程细节后再发布，只换关键词的页面不会上线。',
    en: 'Uniqueness check blocked publishing (similarity >= 70% with another site or one of your published articles). Add distinct engineering details; keyword-swapped copies are not published.',
  },
  monthly_article_cap_reached: {
    zh: '已达到本月文章发布上限，可在上方策略卡片调整每月发布上限后继续。',
    en: 'Monthly article publish cap reached. Increase your monthly publish cap in the policy card above if needed.',
  },
  locale_not_enabled: {
    zh: '当前站点尚未启用所选内容语种，请选择已启用的站点语言。',
    en: 'The selected content language is not enabled on your storefront site.',
  },
  site_required: {
    zh: '请先初始化站点后再生成或发布内容页面。',
    en: 'Initialize your storefront site first before generating or publishing content pages.',
  },
  legal_reconsent_required: {
    zh: '发布站点前需先接受最新生效的平台必签协议，请前往编辑器或协议页完成确认。',
    en: 'Accept the latest required platform legal agreements before publishing live to your storefront.',
  },
  site_publish_failed: {
    zh: '站点前置发布检查尚未就绪，草稿已保存；请完成站点基础设置后再一键发布。',
    en: 'Storefront pre-publish checks are not ready yet. Your draft is saved; complete site setup before publishing live.',
  },
  withdrawn_while_publishing: {
    zh: '发布过程中有图片或文件被撤回，本次未发布。请重新发布。',
    en: 'A picture or file was withdrawn while publishing, so nothing was published. Publish again.',
  },
  translation_missing: {
    zh: '有页面还没有网站第二语言的译文。请到“网站 → 网站语言”补齐后再发布。',
    en: 'Some pages have no translation in your second language yet. Translate them under Site → Languages, then publish.',
  },
  article_published: {
    zh: '这篇文章已经在网站上。请先把它从网站下架，或在页面编辑器里修改。',
    en: 'This article is already on the site. Take it off the site first, or change it in the page editor.',
  },
  invalid_article_input: {
    zh: '标题需要 3 至 200 个字符，摘要需要 5 至 2000 个字符。',
    en: 'The headline needs 3 to 200 characters and the summary 5 to 2000.',
  },
  duplicate_article: {
    zh: '已经有一篇内容完全相同的文章。',
    en: 'Another article already has exactly this text.',
  },
  warmup_confirm_required: {
    zh: '全自动的前 4 篇仍需您看过后点发布。',
    en: 'The first 4 articles need your confirmation before Full-Auto starts.',
  },
  standing_grant_required: {
    zh: '尚未授予全自动常设发布授权。',
    en: 'The standing Full-Auto publishing grant is not authorized.',
  },
  evidence_required: {
    zh: '未选择商户事实或行业知识库依据。',
    en: 'No merchant fact or Industry KB evidence was selected.',
  },
  fact_not_confirmed: {
    zh: '所选事实尚未确认或已过期，请重新选择。',
    en: 'A selected fact is not confirmed or has expired. Choose again.',
  },
  forbidden: {
    zh: '当前成员角色不能新建或拆解文章。请让所有者、管理员或编辑来操作。',
    en: 'Your member role cannot create or repurpose articles. Ask an owner, admin or editor.',
  },
  forbidden_review_role: {
    zh: '当前成员角色没有站点发布权限（site.publish），无法执行事实核验或发布。',
    en: 'Your member role does not have site.publish permission to verify or publish articles.',
  },
}

type SearchParamsInput = Promise<Record<string, string | string[] | undefined>>

export default async function ContentHubPage(props?: { readonly searchParams?: SearchParamsInput }) {
  const session = await requireSession()
  const blocked = await roleGate(session, 'content', '/marketing')
  if (blocked) return blocked
  const canPublish = await memberMay(session, 'site.publish')
  const canEditPages = await memberMay(session, 'page.edit')
  const locale = await getLocale()
  const [workspace, resolvedSearch] = await Promise.all([
    loadF6ContentHubWorkspace(session, locale),
    props?.searchParams ? props.searchParams : Promise.resolve({} as Record<string, string | string[] | undefined>),
  ])
  const { articles, facts, kbCatalog, policy, siteDefaultLocale, enabledContentLocales } = workspace
  const isEn = locale === 'en'
  const warmupProgress = Math.min(policy.manuallyConfirmedCount, 4)
  const rawError = resolvedSearch?.error
  const errorCode = typeof rawError === 'string' ? rawError.trim() : Array.isArray(rawError) ? (rawError[0] ?? '').trim() : ''
  const errorBanner = errorCode
    ? (CONTENT_ERROR_MESSAGES[errorCode] ?? {
        zh: `操作未完成（代码：${errorCode}），请检查输入或站点设置后重试。`,
        en: `Action could not be completed (code: ${errorCode}). Check your inputs or site settings and try again.`,
      })
    : null
  // the wording that stopped the article, passed on by the route that refused it
  const rawClaims = errorCode === 'unsupported_claims' || errorCode === 'certification_not_checked' ? (resolvedSearch?.claim ?? []) : []
  const refusedPhrases = [rawClaims]
    .flat()
    .slice(0, 8)
    .map((phrase) => phrase.slice(0, 120))
  const defaultContentLocale: 'en' | 'zh-CN' =
    siteDefaultLocale === 'zh-CN' && enabledContentLocales.includes('zh-CN') ? 'zh-CN' : (enabledContentLocales[0] ?? 'en')

  return (
    <AppShell current="/marketing" title={isEn ? 'B2B Content Hub & Whitepapers' : 'B2B 内容中心与行业知识库'}>
      <div className="space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-brand">
              {isEn ? 'Fact-Backed B2B Articles, Standards KB & Social Repurposing' : '基于商户事实与权威行业知识库的长文创作、跨站查重与社媒拆解'}
            </p>
            <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Content Hub & Industry Knowledge Base' : 'B2B 内容中心与白皮书留资库'}</h1>
            <p className="mt-1 text-sm text-ink-muted">
              {isEn
                ? 'Cite confirmed tenant facts and platform-maintained standard references with exact sources, check cross-site uniqueness, publish in one click (default) or full-auto after 4 confirmed articles, and split articles into social posts.'
                : '支持应用指南、选型知识、认证解读、工厂动态与展会预告；引用商户已确认事实与带出处的平台行业知识库，经跨站独特性比对后一键确认发布（默认预选）或满 4 篇确认后全自动发布，并可一键拆成社媒帖子。'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/marketing/campaigns"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {isEn ? 'Campaigns & Landing Pages →' : '营销活动与落地页 →'}
            </Link>
            <Link
              href="/marketing/interactions"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {isEn ? '← Engagement Inbox' : '← 返回互动收件箱'}
            </Link>
          </div>
        </header>

        {errorBanner ? (
          <div role="alert" className="rounded-[var(--radius-card)] border border-danger bg-danger-soft px-4 py-3 text-sm text-danger">
            {errorCode === 'translation_missing' ? (
              <TranslationMissing params={resolvedSearch} isEn={isEn} />
            ) : errorCode === 'site_publish_failed' && publishReason(resolvedSearch) ? (
              <p className="wrap-anywhere">
                {isEn ? 'Not published; your draft is saved. ' : '未发布，草稿已保存。'}
                {publishReason(resolvedSearch)}
              </p>
            ) : isEn ? (
              errorBanner.en
            ) : (
              errorBanner.zh
            )}
            {refusedPhrases.length > 0 ? (
              <p className="mt-1 font-semibold wrap-anywhere">
                {isEn ? 'Wording to fix: ' : '需要处理的说法：'}
                {refusedPhrases.map((phrase) => `“${phrase}”`).join(isEn ? ', ' : '、')}
              </p>
            ) : null}
          </div>
        ) : null}

        <section aria-labelledby="f6-policy-heading" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="f6-policy-heading" className="text-base font-semibold text-ink">
                {isEn ? 'Publish Mode & Monthly Cap (Default: One-Click Confirm · 4 / Month)' : '发布方式与每月上限设置（默认预选：一键确认 · 每月 4 篇）'}
              </h2>
              <p className="mt-0.5 text-xs text-ink-muted">
                {isEn
                  ? `Published this month: ${policy.publishedThisMonthCount} / ${policy.monthlyCap} · Full-Auto warmup: ${warmupProgress} / 4 manually confirmed required before Full-Auto`
                  : `本月已发布：${policy.publishedThisMonthCount} / ${policy.monthlyCap} 篇 · 全自动预热进度：${warmupProgress} / 4 篇已人工确认（前 4 篇仍需确认，之后按授权且独特性通过自动发）`}
              </p>
            </div>
            <span className={`rounded-full px-3 py-1 text-xs font-medium ${policy.fullAutoReady ? 'bg-ok-soft text-ok' : 'bg-brand-soft text-brand-strong'}`}>
              {policy.publishMode === 'ONE_CLICK_CONFIRM'
                ? isEn
                  ? 'Active Mode: One-Click Confirm (Default)'
                  : '当前模式：一键确认（默认）'
                : policy.fullAutoReady
                  ? isEn
                    ? 'Active Mode: Full-Auto Authorized'
                    : '当前模式：全自动（已满足 4 篇确认与授权）'
                  : isEn
                    ? `Full-Auto Warmup (${warmupProgress}/4 confirmed)`
                    : `全自动预热中（已人工确认 ${warmupProgress}/4 篇）`}
            </span>
          </div>

          {canPublish ? (
            <form
              method="POST"
              action="/api/r3/marketing"
              aria-labelledby="f6-policy-heading"
              className="mt-4 grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]"
            >
              <input type="hidden" name="action" value="update_content_policy" />
              <input type="hidden" name="returnTo" value="/marketing/content-hub" />
              <fieldset className="space-y-2 rounded-[var(--radius-control)] border border-line p-3">
                <legend className="px-1 text-xs font-medium text-ink">{isEn ? 'Choose Publish Workflow' : '选择文章发布方式'}</legend>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-ink">
                    <input
                      type="radio"
                      name="publishMode"
                      value="ONE_CLICK_CONFIRM"
                      defaultChecked={policy.publishMode === 'ONE_CLICK_CONFIRM'}
                      className="size-4"
                    />
                    <span>
                      <strong>{isEn ? 'One-Click Confirm (Recommended)' : '一键确认（默认预选）'}</strong>
                      {isEn ? ' — Draft first, publish live in 1 click' : ' — 生成草稿后人工看过点一键发布'}
                    </span>
                  </label>
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-ink">
                    <input type="radio" name="publishMode" value="FULL_AUTO" defaultChecked={policy.publishMode === 'FULL_AUTO'} className="size-4" />
                    <span>
                      <strong>{isEn ? 'Full-Auto' : '全自动'}</strong>
                      {isEn ? ' — Auto-publishes after 4 confirmed + standing grant' : ' — 前 4 篇确认后按授权自动发，查重不过不发'}
                    </span>
                  </label>
                </div>
                <label className="flex min-h-11 items-center gap-2 border-t border-line pt-2 text-xs text-ink">
                  <input type="checkbox" name="standingGrantActive" value="true" defaultChecked={policy.standingGrantActive} className="size-4" />
                  <span>
                    {isEn
                      ? 'Authorize standing grant for Full-Auto publishing once 4 articles are manually confirmed'
                      : '授予全自动常设发布授权（满 4 篇人工确认且跨站独特性检查通过时自动上线）'}
                  </span>
                </label>
              </fieldset>

              <div className="flex flex-col justify-center rounded-[var(--radius-control)] border border-line p-3">
                <label htmlFor="f6-monthly-cap" className="block text-xs font-medium text-ink">
                  {isEn ? 'Monthly Publish Cap (1–20)' : '每月发布上限（1–20 篇，默认 4）'}
                </label>
                <input
                  id="f6-monthly-cap"
                  name="monthlyCap"
                  type="number"
                  min={1}
                  max={20}
                  required
                  defaultValue={policy.monthlyCap}
                  className="mt-1.5 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
              </div>

              <div className="flex items-end">
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover md:w-auto"
                >
                  {isEn ? 'Save Policy' : '保存发布策略'}
                </button>
              </div>
            </form>
          ) : (
            <p data-role-note="" className="text-xs text-ink-muted">
              {isEn ? 'Only an owner, an admin or an editor with publishing permission can do this.' : '只有所有者、管理员或获得发布授权的编辑可以执行此操作。'}
            </p>
          )}
        </section>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Draft & Published B2B Content Assets' : '草稿与已发布技术资料清单'}</h2>
            {articles.length > 0 ? (
              <ul className="mt-4 divide-y divide-line">
                {articles.map((a, articleIdx) => {
                  const kindLabel = CONTENT_KIND_LABELS[a.contentKind]
                    ? isEn
                      ? CONTENT_KIND_LABELS[a.contentKind]?.en
                      : CONTENT_KIND_LABELS[a.contentKind]?.zh
                    : a.contentKind
                  const uniquenessFailed = typeof a.uniquenessSimilarity === 'number' && a.uniquenessSimilarity >= CROSS_SITE_SIMILARITY_LIMIT
                  const hasExistingCitations = a.citedFacts.length > 0 || a.citedKbEntries.length > 0
                  const offSite = a.status === 'PUBLISHED' && !a.onSite
                  return (
                    <li key={a.id} className="space-y-3 py-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">{kindLabel}</span>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                              a.status === 'PUBLISHED' && a.factVerified && !offSite && !a.needsCertificate?.length
                                ? 'bg-ok-soft text-ok'
                                : 'bg-warning-soft text-warning'
                            }`}
                          >
                            {a.status === 'PUBLISHED' && a.needsCertificate?.length
                              ? isEn
                                ? 'NEEDS A CERTIFICATE CHECK'
                                : '需要核对证书'
                              : offSite
                                ? isEn
                                  ? 'NOT ON THE SITE'
                                  : '未在网站上'
                                : a.status === 'PUBLISHED' && a.factVerified
                                  ? isEn
                                    ? `PUBLISHED · ${a.publishTrigger === 'FULL_AUTO' ? 'Full-Auto' : 'Confirmed'}`
                                    : `已发布 · ${a.publishTrigger === 'FULL_AUTO' ? '全自动授权发布' : '已人工确认'}`
                                  : a.factVerified
                                    ? isEn
                                      ? 'DRAFT · Evidence Verified'
                                      : '草稿 · 事实与知识库已核验'
                                    : isEn
                                      ? 'DRAFT · Pending Evidence Review'
                                      : '草稿 · 待核验事实/知识库'}
                          </span>
                          {typeof a.uniquenessSimilarity === 'number' ? (
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                uniquenessFailed ? 'bg-danger-soft text-danger' : 'bg-canvas text-ink-muted'
                              }`}
                            >
                              {isEn
                                ? `Highest similarity: ${a.uniquenessSimilarity}%`
                                : `最高相似度：${a.uniquenessSimilarity}%${uniquenessFailed ? '（未过独特性门槛）' : '（独特性通过）'}`}
                            </span>
                          ) : null}
                        </div>
                        <span className="text-xs text-ink-muted">
                          {a.status === 'PUBLISHED' && a.onSite ? (
                            <a href={a.publicUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-brand underline">
                              {a.publicUrl}
                            </a>
                          ) : (
                            <code>{a.publicPath}</code>
                          )}{' '}
                          ·{' '}
                          {a.gatedDownload
                            ? isEn
                              ? `Email Gate (${a.leadCaptureCount} unique leads)`
                              : `留资门禁（${a.leadCaptureCount} 位去重线索）`
                            : isEn
                              ? 'Open Read'
                              : '公开阅读'}
                        </span>
                      </div>

                      <h3 className="text-base font-semibold text-ink">{a.title}</h3>
                      <p className="text-sm text-ink-muted">{a.summary}</p>

                      {a.needsCertificate?.length ? (
                        <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-warning">
                          {isEn
                            ? `It names ${a.needsCertificate?.join(', ')}, with no checked certificate. The next publish leaves it off the site; it returns once the certificate is checked.`
                            : `文章提到 ${a.needsCertificate?.join('、')}，但没有核对通过的证书。下次发布时它不会出现在网站上，核对通过后自动恢复。`}{' '}
                          <Link href="/facts" className="font-medium text-brand underline">
                            {isEn ? 'Certificates on the Facts page' : '到事实页查看证书'}
                          </Link>
                        </p>
                      ) : null}

                      {a.certificateMentions?.length ? (
                        <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-warning">
                          {isEn
                            ? `It names ${a.certificateMentions.join(', ')}. If this says you hold the certificate, add it on Facts and wait for the check.`
                            : `文章提到 ${a.certificateMentions.join('、')}。如果这句话表示你持有该证书，请在事实页登记证书并等待核对。`}{' '}
                          <Link href="/facts" className="font-medium text-brand underline">
                            {isEn ? 'Certificates on the Facts page' : '到事实页查看证书'}
                          </Link>
                        </p>
                      ) : null}

                      {a.status === 'PUBLISHED' && !a.sitePageId ? (
                        <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-warning">
                          {a.onSite
                            ? isEn
                              ? 'The page was deleted. It is still online until you publish the site.'
                              : '页面已删除。在您发布网站之前，买家仍能看到它。'
                            : isEn
                              ? 'The page was deleted and buyers can no longer open it. You can publish it again.'
                              : '页面已删除，买家已打不开。您可以重新发布。'}{' '}
                          {a.onSite ? (
                            <Link href="/editor" className="font-medium text-brand underline">
                              {isEn ? 'Open the site editor to publish' : '前往站点编辑器发布'}
                            </Link>
                          ) : null}
                        </p>
                      ) : null}

                      {a.autoPublishBlockedReason ? (
                        <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-warning">
                          {isEn
                            ? `Full-Auto held as DRAFT: ${CONTENT_ERROR_MESSAGES[a.autoPublishBlockedReason]?.en ?? a.autoPublishBlockedReason} ${a.autoPublishBlockedReason === 'unsupported_claims' ? ' Press “One-Click Confirm & Publish Live” to see the exact wording.' : ''} (Warmup ${warmupProgress}/4 confirmed)`
                            : `全自动模式暂留草稿（原因：${CONTENT_ERROR_MESSAGES[a.autoPublishBlockedReason]?.zh ?? a.autoPublishBlockedReason} · 当前人工确认预热 ${warmupProgress}/4 篇）${a.autoPublishBlockedReason === 'unsupported_claims' ? '点“一键确认并发布上线”可看到具体是哪句话。' : ''}`}
                        </p>
                      ) : null}

                      {a.citedFacts.length > 0 || a.citedKbEntries.length > 0 ? (
                        <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs">
                          <p className="font-medium text-ink">
                            {a.factVerified
                              ? isEn
                                ? 'Verified Evidence & Standard Sources:'
                                : '已核验依据与标准出处：'
                              : isEn
                                ? 'Selected Evidence & Standard Sources (checked when you publish):'
                                : '已选依据与标准出处（发布时核验）：'}
                          </p>
                          {a.citedFacts.map((f) => (
                            <p key={f.factId} className="text-ink-muted">
                              • [{isEn ? 'Merchant Fact' : '商户事实'}] {f.label}: {f.text}
                            </p>
                          ))}
                          {a.citedKbEntries.map((kb) => (
                            <p key={kb.kbEntryId} className="text-ink-muted">
                              • [{isEn ? 'Industry KB' : '行业知识库'}] {kb.citationLine}
                            </p>
                          ))}
                        </div>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {a.status === 'PUBLISHED' && a.sitePageId ? (
                          <>
                            <Link
                              href={`/editor?pageId=${a.sitePageId}&locale=${a.locale}`}
                              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-brand hover:bg-surface-hover"
                            >
                              {isEn ? 'Edit Page' : '编辑页面'}
                            </Link>
                            {canEditPages ? (
                              <form method="POST" action="/api/r3/marketing">
                                <input type="hidden" name="action" value="remove_article_page" />
                                <input type="hidden" name="articleId" value={a.id} />
                                <input type="hidden" name="returnTo" value="/marketing/content-hub" />
                                <details>
                                  <summary className="ui-interactive flex min-h-11 cursor-pointer items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink">
                                    {isEn ? 'Take Off the Site' : '从网站下架'}
                                  </summary>
                                  <p className="my-2 text-xs text-ink-muted">
                                    {isEn
                                      ? 'This deletes the article page. Buyers stop seeing it when you next publish the site.'
                                      : '将删除这篇文章的页面。下次发布网站后，买家就看不到它了。'}
                                  </p>
                                  <button
                                    type="submit"
                                    className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-3.5 text-xs font-medium text-on-brand hover:bg-brand-strong"
                                  >
                                    {isEn ? 'Delete the Article Page' : '删除文章页面'}
                                  </button>
                                </details>
                              </form>
                            ) : null}
                          </>
                        ) : null}
                        {(a.status !== 'PUBLISHED' || offSite) && (a.factVerified || hasExistingCitations) ? (
                          <>
                            {canPublish ? (
                              <form method="POST" action="/api/r3/marketing">
                                <input type="hidden" name="action" value="one_click_publish_article" />
                                <input type="hidden" name="articleId" value={a.id} />
                                <input type="hidden" name="returnTo" value="/marketing/content-hub" />
                                {a.factVerified ? null : (
                                  <>
                                    {a.citedFacts.map((f) => (
                                      <input key={f.factId} type="hidden" name="factIds" value={f.factId} />
                                    ))}
                                    {a.citedKbEntries.map((kb) => (
                                      <input key={kb.kbEntryId} type="hidden" name="kbEntryIds" value={kb.kbEntryId} />
                                    ))}
                                  </>
                                )}
                                <button
                                  type="submit"
                                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-3.5 text-xs font-medium text-on-brand hover:bg-brand-strong"
                                >
                                  {offSite ? (isEn ? 'Publish Again' : '重新发布上线') : isEn ? 'One-Click Confirm & Publish Live' : '一键确认并发布上线'}
                                </button>
                              </form>
                            ) : (
                              <p data-role-note="" className="text-xs text-ink-muted">
                                {isEn
                                  ? 'Only an owner, an admin or an editor with publishing permission can do this.'
                                  : '只有所有者、管理员或获得发布授权的编辑可以执行此操作。'}
                              </p>
                            )}
                            {!a.factVerified || offSite ? null : a.inLiveRelease ? (
                              canPublish ? (
                                <form method="POST" action="/api/r3/marketing">
                                  <input type="hidden" name="action" value="review_publish_article" />
                                  <input type="hidden" name="articleId" value={a.id} />
                                  <input type="hidden" name="returnTo" value="/marketing/content-hub" />
                                  <button
                                    type="submit"
                                    className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
                                  >
                                    {isEn ? 'Mark as Published' : '标为已发布'}
                                  </button>
                                </form>
                              ) : (
                                <p data-role-note="" className="text-xs text-ink-muted">
                                  {isEn
                                    ? 'Only an owner, an admin or an editor with publishing permission can do this.'
                                    : '只有所有者、管理员或获得发布授权的编辑可以执行此操作。'}
                                </p>
                              )
                            ) : a.sitePageId ? (
                              <Link
                                href={`/editor?pageId=${a.sitePageId}&locale=${a.locale}`}
                                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-brand hover:bg-surface-hover"
                              >
                                {isEn ? 'Open in Site Editor' : '在站点编辑器查看'}
                              </Link>
                            ) : null}
                          </>
                        ) : null}

                        <form method="POST" action="/api/r3/marketing">
                          <input type="hidden" name="action" value="repurpose_article_to_posts" />
                          <input type="hidden" name="articleId" value={a.id} />
                          <input type="hidden" name="returnTo" value="/marketing/content-hub" />
                          <button
                            type="submit"
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
                          >
                            {isEn ? 'Split into Social Posts' : '拆成社媒帖子'}
                          </button>
                        </form>
                      </div>

                      {a.socialPosts.length > 0 ? (
                        <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-xs font-semibold text-ink">
                              {isEn ? 'Repurposed B2B Social Post Drafts' : '长文复用：已拆解的多平台社媒帖子草稿'}
                            </p>
                            <Link href="/marketing/posts" className="text-xs font-medium text-brand underline">
                              {isEn ? 'Open in Social Posts Queue →' : '前往社媒排期草稿箱 →'}
                            </Link>
                          </div>
                          <div className="grid gap-2 sm:grid-cols-3">
                            {a.socialPosts.map((sp, spIdx) => {
                              const inputId = `social-post-copy-${articleIdx}-${spIdx}`
                              return (
                                <div
                                  key={sp.id}
                                  className="flex flex-col justify-between rounded-[var(--radius-control)] border border-line bg-surface p-2.5 text-xs"
                                >
                                  <div>
                                    <div className="flex items-center justify-between gap-1 font-semibold text-brand-strong">
                                      <span>{platformName(sp.platform)}</span>
                                      <span className="text-[11px] font-normal text-ink-muted">
                                        {sp.status === 'QUEUED' ? (isEn ? 'Queued' : '待发布') : isEn ? 'Draft' : '草稿'}
                                      </span>
                                    </div>
                                    <p className="mt-1.5 whitespace-pre-line wrap-anywhere text-ink-muted">{sp.postCopy}</p>
                                  </div>
                                  <div className="mt-2.5 space-y-2 border-t border-line pt-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <CopyPostButton
                                        text={sp.postCopy}
                                        copyLabel={isEn ? 'Copy Draft' : '复制文案'}
                                        copiedLabel={isEn ? 'Copied' : '已复制'}
                                        failedLabel={isEn ? 'Copy failed' : '复制失败'}
                                      />
                                    </div>
                                    <details>
                                      <summary className="cursor-pointer font-medium text-brand">{isEn ? 'Edit Draft Text' : '编辑草稿文案'}</summary>
                                      <form method="POST" action="/api/r3/marketing" className="mt-2 space-y-2">
                                        <input type="hidden" name="action" value="update_article_social_post" />
                                        <input type="hidden" name="articleId" value={a.id} />
                                        <input type="hidden" name="slot" value={sp.platform.toLowerCase()} />
                                        <input type="hidden" name="returnTo" value="/marketing/content-hub" />
                                        <label htmlFor={inputId} className="block text-[11px] font-medium text-ink">
                                          {isEn ? `${platformName(sp.platform)} draft text` : `${platformName(sp.platform)} 草稿正文`}
                                        </label>
                                        <textarea
                                          id={inputId}
                                          name="postCopy"
                                          rows={4}
                                          required
                                          maxLength={5000}
                                          defaultValue={sp.postCopy}
                                          className="block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-2 text-xs text-ink"
                                        />
                                        <button
                                          type="submit"
                                          className="ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] bg-brand px-3 text-xs font-medium text-on-brand hover:bg-brand-strong"
                                        >
                                          {isEn ? 'Save Draft' : '保存草稿'}
                                        </button>
                                      </form>
                                    </details>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      ) : null}

                      {canEditPages && a.status === 'DRAFT' && !a.inLiveRelease ? <ArticleDraftEditor article={a} isEn={isEn} /> : null}

                      <details open={!a.factVerified && a.status !== 'PUBLISHED'} className="pt-1">
                        <summary className="ui-interactive flex min-h-11 cursor-pointer items-center text-xs font-medium text-brand">
                          {a.factVerified
                            ? isEn
                              ? 'Review merchant facts & Industry KB sources again'
                              : '重新核验商户事实与行业知识库出处'
                            : isEn
                              ? 'Review merchant facts & Industry KB sources'
                              : '核验商户事实与行业知识库出处'}
                        </summary>
                        <form method="POST" action="/api/r3/marketing" className="mt-2 space-y-3">
                          <input type="hidden" name="action" value="review_article_facts" />
                          <input type="hidden" name="articleId" value={a.id} />
                          <input type="hidden" name="returnTo" value="/marketing/content-hub" />

                          <fieldset>
                            <legend className="text-xs font-medium text-ink">
                              {isEn ? '1. Confirmed Merchant Facts (from Fact Ledger)' : '1. 商户已确认事实（来自事实账本）'}
                            </legend>
                            {facts.length > 0 ? (
                              <div className="mt-1.5 max-h-48 overflow-y-auto rounded-[var(--radius-control)] border border-line">
                                {facts.map((f) => (
                                  <label key={f.id} className="flex min-h-11 items-center gap-2.5 px-3 text-xs text-ink">
                                    <input
                                      type="checkbox"
                                      name="factIds"
                                      value={f.id}
                                      defaultChecked={a.citedFacts.some((cf) => cf.factId === f.id)}
                                      className="size-4 shrink-0"
                                    />
                                    <span className="min-w-0 break-words">
                                      {f.label}: {f.text}
                                    </span>
                                  </label>
                                ))}
                              </div>
                            ) : (
                              <p className="mt-1 text-xs text-ink-muted">
                                {isEn ? 'No confirmed merchant facts yet. ' : '暂无已确认的商户事实，可前往 '}
                                <Link href="/facts" className="font-medium text-brand underline">
                                  {isEn ? 'Fact Ledger' : '事实账本'}
                                </Link>
                              </p>
                            )}
                          </fieldset>

                          <fieldset>
                            <legend className="text-xs font-medium text-ink">
                              {isEn
                                ? '2. Platform-Maintained Industry Knowledge Base (with Standard Citations)'
                                : '2. 平台维护行业知识库条目（带权威标准出处）'}
                            </legend>
                            <div className="mt-1.5 max-h-56 divide-y divide-line overflow-y-auto rounded-[var(--radius-control)] border border-line">
                              {kbCatalog.map((kb) => (
                                <label key={kb.id} className="flex min-h-11 items-start gap-2.5 px-3 py-2 text-xs text-ink">
                                  <input
                                    type="checkbox"
                                    name="kbEntryIds"
                                    value={kb.id}
                                    defaultChecked={a.citedKbEntries.some((ck) => ck.kbEntryId === kb.id)}
                                    className="mt-0.5 size-4 shrink-0"
                                  />
                                  <span className="min-w-0 space-y-0.5 break-words">
                                    <span className="block font-medium text-ink">
                                      {kb.standardCode} — {kb.title}
                                    </span>
                                    <span className="block text-ink-muted">{kb.claimText}</span>
                                    <span className="block text-[11px] text-brand-strong">
                                      {isEn ? 'Source: ' : '出处：'}
                                      {kb.sourceOrg} · {kb.standardCode} ({kb.sourceUrlOrRef})
                                    </span>
                                  </span>
                                </label>
                              ))}
                            </div>
                          </fieldset>

                          <button
                            type="submit"
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
                          >
                            {isEn ? 'Confirm Evidence & Build Page' : '确认事实/知识库依据并生成页面'}
                          </button>
                        </form>
                      </details>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-ink-muted">
                {isEn
                  ? 'No B2B articles created yet. Save an Application Guide, Selection Guide, or Certification Guide on the right.'
                  : '当前暂无内容资产。可在右侧创建应用指南、选型知识、认证解读、工厂动态或展会预告。'}
              </p>
            )}
          </section>

          <section
            aria-labelledby="f6-create-article-heading"
            className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <h2 id="f6-create-article-heading" className="text-base font-semibold text-ink">
              {isEn ? 'Create B2B Article / Guide' : '新建内容中心文章或留资白皮书'}
            </h2>
            <form method="POST" action="/api/r3/marketing" aria-labelledby="f6-create-article-heading" className="mt-4 space-y-3">
              <input type="hidden" name="action" value="create_article" />
              <input type="hidden" name="returnTo" value="/marketing/content-hub" />
              <div>
                <label htmlFor="f6-content-kind" className="block text-xs font-medium text-ink">
                  {isEn ? 'Article Type' : '文章类型'}
                </label>
                <select
                  id="f6-content-kind"
                  name="contentKind"
                  defaultValue="APPLICATION_GUIDE"
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  <option value="APPLICATION_GUIDE">{isEn ? 'Application Guide' : '应用指南（工程场景与安装方案）'}</option>
                  <option value="SELECTION_GUIDE">{isEn ? 'Selection Guide' : '选型知识（买家采购参数对比）'}</option>
                  <option value="CERTIFICATION_GUIDE">{isEn ? 'Certification Guide' : '认证解读（目标市场标准与法规）'}</option>
                  <option value="FACTORY_NEWS">{isEn ? 'Factory News' : '工厂动态（产线升级与出货实况）'}</option>
                  <option value="TRADE_SHOW_PREVIEW">{isEn ? 'Trade Show Preview' : '展会预告（展位号与样品预约）'}</option>
                  <optgroup label={isEn ? 'Additional Formats' : '更多留资与专题体裁'}>
                    <option value="TECHNICAL_ARTICLE">{isEn ? 'Technical Deep-Dive Article' : '技术深度文章'}</option>
                    <option value="APPLICATION_NOTE">{isEn ? 'Engineering Application Note' : '行业应用简报'}</option>
                    <option value="CASE_STUDY">{isEn ? 'Verified Project Case Study' : '交付案例页（严禁虚构证言）'}</option>
                    <option value="WHITEPAPER">{isEn ? 'Gated PDF Whitepaper / Catalog' : '留资白皮书与规格手册'}</option>
                    <option value="FAQ_CLUSTER">{isEn ? 'Procurement FAQ Cluster' : '海外采购常见问答专题'}</option>
                  </optgroup>
                </select>
              </div>

              <div>
                <label htmlFor="f6-locale" className="block text-xs font-medium text-ink">
                  {isEn ? 'Content Language (Enabled Site Locales)' : '内容语言（按当前站点已启用语种）'}
                </label>
                <select
                  id="f6-locale"
                  name="locale"
                  defaultValue={defaultContentLocale}
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  {enabledContentLocales.map((loc) => (
                    <option key={loc} value={loc}>
                      {loc === 'zh-CN' ? '简体中文 (zh-CN)' : 'English (en)'}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="f6-title" className="block text-xs font-medium text-ink">
                  {isEn ? 'Headline' : '标题'}
                </label>
                <input
                  id="f6-title"
                  name="title"
                  required
                  minLength={3}
                  maxLength={200}
                  placeholder="Commercial Office Architectural Luminaire Installation & Wiring Guide"
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
              </div>

              <div>
                <label htmlFor="f6-summary" className="block text-xs font-medium text-ink">
                  {isEn ? 'Executive Summary' : '核心摘要'}
                </label>
                <textarea
                  id="f6-summary"
                  name="summary"
                  required
                  rows={3}
                  placeholder="Explains recessed ceiling thermal clearance, control bus wiring, and commissioning checks for commercial projects."
                  className="mt-1 block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-3 text-sm text-ink"
                />
              </div>

              <div>
                <label htmlFor="f6-body" className="block text-xs font-medium text-ink">
                  {isEn ? 'Body Markdown (optional)' : '正文（选填）'}
                </label>
                <textarea
                  id="f6-body"
                  name="bodyMarkdown"
                  rows={6}
                  className="mt-1 block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-3 text-sm text-ink"
                />
              </div>

              <details open className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                <summary className="cursor-pointer text-xs font-medium text-ink">
                  {isEn
                    ? 'Merchant Facts & Industry KB Citations (tick at least one the article relies on; publishing needs it)'
                    : '绑定依据：商户事实与平台行业知识库出处（请勾选文章实际用到的至少一条，发布时需要）'}
                </summary>
                <div className="mt-2 space-y-2">
                  {facts.length > 0 ? (
                    <fieldset>
                      <legend className="text-[11px] font-semibold text-ink-muted">{isEn ? 'Merchant Facts' : '商户已确认事实'}</legend>
                      <div className="mt-1 max-h-32 overflow-y-auto">
                        {facts.map((f) => (
                          <label key={f.id} className="flex min-h-9 items-center gap-2 text-xs text-ink">
                            <input type="checkbox" name="factIds" value={f.id} className="size-4 shrink-0" />
                            <span>
                              {f.label}: {f.text}
                            </span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  ) : null}
                  <fieldset>
                    <legend className="text-[11px] font-semibold text-ink-muted">
                      {isEn ? 'Industry Knowledge Base (with Sources)' : '平台行业知识库（含标准出处）'}
                    </legend>
                    <div className="mt-1 max-h-40 space-y-1 overflow-y-auto">
                      {kbCatalog.map((kb) => (
                        <label key={kb.id} className="flex min-h-9 items-start gap-2 text-xs text-ink">
                          <input type="checkbox" name="kbEntryIds" value={kb.id} className="mt-0.5 size-4 shrink-0" />
                          <span>
                            <strong>{kb.standardCode}</strong> — {kb.title} ({kb.sourceOrg})
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </div>
              </details>

              <label className="flex min-h-11 items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-xs text-ink">
                <input type="checkbox" name="gatedDownload" className="size-4" />
                <span>
                  {isEn
                    ? 'Require work email before full download once published (idempotent CRM lead)'
                    : '发布后开启白皮书留资门禁（买家填写工作邮箱后下载，按邮箱幂等去重入箱）'}
                </span>
              </label>

              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {policy.fullAutoReady
                  ? isEn
                    ? 'Create & Auto-Publish (Uniqueness & Evidence Gated)'
                    : '创建并按授权自动核验发布'
                  : isEn
                    ? 'Save Draft (One-Click Confirm Mode)'
                    : '保存为草稿（待核验后一键确认发布）'}
              </button>
            </form>
          </section>
        </div>
      </div>
    </AppShell>
  )
}
