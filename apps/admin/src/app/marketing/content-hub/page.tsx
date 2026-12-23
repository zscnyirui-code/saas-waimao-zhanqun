import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { loadF6ContentHubWorkspace } from '@/server/r3-marketing-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function ContentHubPage() {
  const session = await requireSession()
  const [locale, { articles, facts }] = await Promise.all([getLocale(), loadF6ContentHubWorkspace(session)])
  const isEn = locale === 'en'

  return (
    <AppShell current="/marketing" title={isEn ? 'B2B Content Hub & Whitepapers' : 'B2B 内容中心与白皮书门禁'}>
      <div className="space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-brand">{isEn ? 'Long-Form B2B Content & Gated Assets' : '长文技术选型指南、工程案例与留资下载'}</p>
            <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Content Hub & Gated Whitepapers' : 'B2B 内容中心与白皮书留资库'}</h1>
            <p className="mt-1 text-sm text-ink-muted">
              {isEn
                ? 'Save a draft, cite the confirmed facts it relies on, publish the site, then mark it published. Gated whitepapers deduplicate leads per buyer email.'
                : '先存草稿，勾选内容所依据的已确认事实，发布站点上线后再标为已发布；白皮书留资按买家邮箱去重入箱。'}
            </p>
          </div>
          <Link
            href="/marketing/interactions"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {isEn ? '← Engagement Inbox' : '← 返回互动收件箱'}
          </Link>
        </header>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Draft & Published B2B Content Assets' : '草稿与已发布技术资料清单'}</h2>
            {articles.length > 0 ? (
              <ul className="mt-4 divide-y divide-line">
                {articles.map((a) => (
                  <li key={a.id} className="space-y-2 py-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">{a.contentKind}</span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                            a.status === 'PUBLISHED' && a.factVerified ? 'bg-ok-soft text-ok' : 'bg-warning-soft text-warning'
                          }`}
                        >
                          {a.status === 'PUBLISHED' && a.factVerified
                            ? isEn
                              ? 'PUBLISHED · Facts Verified'
                              : '已发布 · 事实已核验'
                            : a.factVerified
                              ? isEn
                                ? 'DRAFT · Facts Reviewed'
                                : '草稿 · 事实已核验'
                              : isEn
                                ? 'DRAFT · Pending Fact Review'
                                : '草稿 · 待事实核验'}
                        </span>
                      </div>
                      <span className="text-xs text-ink-muted">
                        /{a.locale}/resources/{a.slug} ·{' '}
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
                    {a.factVerified && a.status !== 'PUBLISHED' ? (
                      a.inLiveRelease ? (
                        <form method="POST" action="/api/r3/marketing" className="pt-1">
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
                        <p className="text-xs text-ink-muted">
                          {isEn ? 'The page is ready but not live yet. ' : '页面已生成，尚未上线。'}
                          <Link
                            href={a.sitePageId ? `/editor?pageId=${a.sitePageId}&locale=${a.locale}` : '/editor'}
                            className="font-medium text-brand underline"
                          >
                            {isEn ? 'Publish the site in the editor' : '去编辑器发布站点'}
                          </Link>
                        </p>
                      )
                    ) : null}
                    <details className="pt-1">
                      <summary className="ui-interactive flex min-h-11 cursor-pointer items-center text-xs font-medium text-brand">
                        {a.factVerified ? (isEn ? 'Review facts again' : '重新核验事实') : isEn ? 'Review facts' : '核验事实'}
                      </summary>
                      {facts.length > 0 ? (
                        <form method="POST" action="/api/r3/marketing" className="space-y-3">
                          <input type="hidden" name="action" value="review_article_facts" />
                          <input type="hidden" name="articleId" value={a.id} />
                          <input type="hidden" name="returnTo" value="/marketing/content-hub" />
                          <fieldset>
                            <legend className="text-xs text-ink-muted">
                              {isEn
                                ? 'Select the confirmed facts this content relies on. They are shown on the page.'
                                : '勾选这篇内容依据的已确认事实，它们会显示在页面上。'}
                            </legend>
                            <div className="mt-2 max-h-64 overflow-y-auto rounded-[var(--radius-control)] border border-line">
                              {facts.map((f) => (
                                <label key={f.id} className="flex min-h-11 items-center gap-2.5 px-3 text-xs text-ink">
                                  <input type="checkbox" name="factIds" value={f.id} className="size-4 shrink-0" />
                                  <span className="min-w-0 break-words">
                                    {f.label}: {f.text}
                                  </span>
                                </label>
                              ))}
                            </div>
                          </fieldset>
                          <button
                            type="submit"
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
                          >
                            {isEn ? 'Confirm Facts & Create Page' : '确认事实并生成页面'}
                          </button>
                        </form>
                      ) : (
                        <p className="text-xs text-ink-muted">
                          {isEn ? 'No confirmed facts yet. ' : '还没有已确认的事实。'}
                          <Link href="/facts" className="font-medium text-brand underline">
                            {isEn ? 'Confirm facts in the ledger' : '去事实账本确认'}
                          </Link>
                        </p>
                      )}
                    </details>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-ink-muted">
                {isEn
                  ? 'No technical articles or whitepapers created yet. Save a draft engineering guide on the right.'
                  : '当前暂无技术文章或白皮书。可在右侧先创建一篇工程选型草稿。'}
              </p>
            )}
          </section>

          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Save New Technical Draft / Whitepaper' : '新建技术文章或留资白皮书草稿'}</h2>
            <form method="POST" action="/api/r3/marketing" className="mt-4 space-y-3">
              <input type="hidden" name="action" value="create_article" />
              <input type="hidden" name="returnTo" value="/marketing/content-hub" />
              <label className="block text-xs font-medium text-ink">
                {isEn ? 'Content Format' : '内容体裁'}
                <select
                  name="contentKind"
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  <option value="TECHNICAL_ARTICLE">{isEn ? 'Technical Selection Guide' : '技术选型与标准解读'}</option>
                  <option value="APPLICATION_NOTE">{isEn ? 'Engineering Application Note' : '行业工程应用方案'}</option>
                  <option value="CASE_STUDY">{isEn ? 'Verified Project Case Study' : '交付案例页（严格禁用虚构证言）'}</option>
                  <option value="WHITEPAPER">{isEn ? 'Gated PDF Whitepaper / Catalog' : '白皮书与规格手册（留资下载）'}</option>
                  <option value="FAQ_CLUSTER">{isEn ? 'Procurement FAQ Cluster' : '海外采购常见问答专题'}</option>
                </select>
              </label>
              <label className="block text-xs font-medium text-ink">
                {isEn ? 'Content Language' : '内容语言'}
                <select
                  name="locale"
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  <option value="en">English</option>
                  <option value="zh-CN">简体中文</option>
                </select>
              </label>
              <label className="block text-xs font-medium text-ink">
                {isEn ? 'Headline' : '标题'}
                <input
                  name="title"
                  required
                  minLength={3}
                  maxLength={200}
                  placeholder="EN 12464-1 UGR<19 Commercial Office Downlight Specification Guide"
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
              </label>
              <label className="block text-xs font-medium text-ink">
                {isEn ? 'Executive Summary (Draft)' : '核心摘要草稿'}
                <textarea
                  name="summary"
                  required
                  rows={3}
                  placeholder="Covers DALI-2 dimming wiring, IES/LDT photometric verification, and certification checklist."
                  className="mt-1 block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-3 text-sm text-ink"
                />
              </label>
              <label className="block text-xs font-medium text-ink">
                {isEn ? 'Body (optional)' : '正文（选填）'}
                <textarea
                  name="bodyMarkdown"
                  rows={8}
                  className="mt-1 block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-3 text-sm text-ink"
                />
              </label>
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
                {isEn ? 'Save Draft (Pending Fact Verification)' : '保存为草稿（待人工事实核验）'}
              </button>
            </form>
          </section>
        </div>
      </div>
    </AppShell>
  )
}
