// /marketing/posts 帖子（Figma D14）：状态签（待确认、已排期、已发布、被拦截、失败、草稿、已取消，带数量）、平台筛选、
// 帖子卡（平台与形式、媒体位、主题、文案摘要、闸门结果、确认发布 / 修改 / 取消）；?post=<id> 打开详情抽屉。
// 确认人记成本人、闸门要在当前版本上通过、要有常设授权，这些在数据库触发器里把关。
import { ImageIcon } from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import { getPost, listPosts, marketingCapabilities, PLATFORMS, POST_TABS } from '@/server/marketing'
import { UUID_RE } from '@/server/member'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { cancelPostAction, confirmPostAction } from '../actions'
import { ActForm, ConfirmForm, type DrawerPost, PostDrawer } from '../forms'
import { one, PLATFORM_LABEL, POST_TONE, query, type SP } from '../shared'
import { MarketingTabs, PageError } from '../tabs'

export const dynamic = 'force-dynamic'

export default async function PostsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const session = await requireSession()
  const sp = await searchParams
  const t = await getTranslations('marketing')
  const tAll = await getTranslations()
  const locale = await getLocale()
  const tab = one(sp.tab) ?? 'confirm'
  const platform = one(sp.platform)
  const pageNo = Number(one(sp.page) ?? '1')
  const postParam = one(sp.post)
  const openId = postParam && UUID_RE.test(postParam) ? postParam : null
  const res = await load(async (db) => {
    const [caps, list, detail] = await Promise.all([
      marketingCapabilities(db, session),
      listPosts(db, session, { tab, platform, page: Number.isInteger(pageNo) && pageNo > 0 ? pageNo : 1 }),
      openId ? getPost(db, session, openId) : null,
    ])
    return { caps, list, detail }
  })
  if (!res.ok)
    return (
      <AppShell current="/marketing/posts" title={t('posts.title')}>
        <PageError reason={res.reason} t={t} tAll={tAll} />
        <Link href="/marketing/posts" className="mt-2 inline-block text-sm text-brand">
          {t('reset')}
        </Link>
      </AppShell>
    )
  const { caps, list, detail } = res.data
  const base = { tab: tab === 'confirm' ? undefined : tab, platform, page: list.page > 1 ? list.page : undefined }
  const href = (patch: Record<string, string | number | undefined>) => query({ ...base, ...patch }, '/marketing/posts')
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const totalPages = Math.max(1, Math.ceil(list.total / list.pageSize))
  const gateLabel = (g: string) => t(`gate.${g}`)

  let drawer: DrawerPost | null = null
  if (detail) {
    drawer = {
      id: detail.id,
      heading: `${PLATFORM_LABEL[detail.platform]} · ${detail.topic ?? t('untitled')}`,
      status: detail.status,
      statusLabel: t(`postStatus.${detail.status}`),
      statusTone: POST_TONE[detail.status] ?? 'neutral',
      meta: [
        { label: t('account'), value: detail.accountName ?? '—' },
        { label: t('mediaType'), value: t(`media.${detail.mediaType}`) },
        { label: t('publishAt'), value: fmt.format(detail.publishAt) },
        { label: t('language'), value: detail.language },
        ...(detail.productName ? [{ label: t('product'), value: detail.productName }] : []),
        { label: t('revision'), value: String(detail.contentRevision) },
        ...(detail.aiLabel ? [{ label: t('aiLabel'), value: t('aiLabelOn') }] : []),
        ...(detail.grant ? [{ label: t('grant'), value: `${t(`grantStatus.${detail.grant.status}`)} · ${fmt.format(detail.grant.validUntil)}` }] : []),
        ...(detail.confirmedBy && detail.confirmedAt
          ? [{ label: t('confirmedBy'), value: `${detail.confirmedBy.name || '—'} · ${fmt.format(detail.confirmedAt)}` }]
          : []),
        ...(detail.publishedUrl ? [{ label: t('publishedUrl'), value: detail.publishedUrl }] : []),
        ...(detail.blockedGate ? [{ label: t('blockedBy'), value: gateLabel(detail.blockedGate) }] : []),
        ...(detail.failureReason ? [{ label: t('failure'), value: detail.failureReason }] : []),
        ...(detail.cancelReason ? [{ label: t('cancelReason'), value: t(`cancelReasons.${detail.cancelReason}`) }] : []),
      ],
      caption: detail.caption ?? '',
      hashtags: detail.hashtags,
      linkUrl: detail.linkUrl ?? '',
      topic: detail.topic ?? '',
      publishAtIso: detail.publishAt.toISOString(),
      isPromotional: detail.isPromotional,
      linkAllowed: detail.platform !== 'X' && detail.platform !== 'INSTAGRAM',
      gates: detail.gates.map((g) => ({ gate: g.gate, label: gateLabel(g.gate), passed: g.passed, reason: g.reasonCode })),
      media: detail.media.map((m) => `${m.fileName ?? m.assetId.slice(0, 8)}${m.aiGenerated ? ` (${t('aiShort')})` : ''}`),
      facts: detail.facts.map((f) => f.attributeKey ?? f.factId.slice(0, 8)),
      attempts: detail.attempts.map(
        (a) => `#${a.attemptNo} · ${t(`attemptStatus.${a.status}`)} · ${fmt.format(a.startedAt)}${a.errorCode ? ` · ${a.errorCode}` : ''}`,
      ),
      needsConsent: detail.needsConsent,
      noGrant: detail.status === 'GATE_PASSED' && !detail.grant,
      replacesHref: detail.replacesPostId ? href({ post: detail.replacesPostId, tab: 'cancelled' }) : null,
      replacedHref: detail.replacedById ? href({ post: detail.replacedById, tab: 'drafts' }) : null,
      caps: detail.caps,
    }
  }

  return (
    <AppShell current="/marketing/posts" title={t('posts.title')}>
      <div className="grid gap-5">
        <header className="grid gap-1">
          <h1 className="text-2xl font-semibold">{t('posts.title')}</h1>
          <p className="text-sm text-ink-muted">{t('posts.subtitle')}</p>
        </header>
        <MarketingTabs current="posts" badge={list.counts.confirm} />

        <nav aria-label={t('posts.statusTabs')} className="-mx-1 flex gap-1 overflow-x-auto border-b border-line px-1">
          {POST_TABS.map((k) => (
            <Link
              key={k}
              href={href({ tab: k === 'confirm' ? undefined : k, page: undefined })}
              aria-current={tab === k ? 'page' : undefined}
              className={cn(
                'ui-interactive -mb-px shrink-0 border-b-2 px-3 py-2 text-sm',
                tab === k ? 'border-brand text-brand' : 'border-transparent text-ink-muted hover:text-ink',
              )}
            >
              {t(`tab.${k}`)} <span className="tabular-nums">{list.counts[k]}</span>
            </Link>
          ))}
        </nav>

        <nav className="flex flex-wrap gap-1.5" aria-label={t('platformFilter')}>
          {[undefined, ...PLATFORMS].map((p) => (
            <Link
              key={p ?? 'all'}
              href={href({ platform: p, page: undefined })}
              aria-current={platform === p ? 'true' : undefined}
              className={cn(
                'ui-interactive rounded-full border px-3 py-1 text-xs',
                platform === p ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:text-ink',
              )}
            >
              {p ? PLATFORM_LABEL[p] : t('allPlatforms')}
            </Link>
          ))}
        </nav>

        {list.items.length === 0 ? (
          <Card className="p-8 text-center text-sm text-ink-muted">{t(`empty.${tab}`)}</Card>
        ) : (
          <ul className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,19rem),1fr))]">
            {list.items.map((p) => (
              <li key={p.id}>
                <Card className="grid h-full content-start gap-3 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-base font-semibold">
                      {PLATFORM_LABEL[p.platform]} · <span className="font-normal">{t(`media.${p.mediaType}`)}</span>
                    </h2>
                    {tab !== 'confirm' ? <Badge tone={POST_TONE[p.status] ?? 'neutral'}>{t(`postStatus.${p.status}`)}</Badge> : null}
                  </div>
                  <Link
                    href={href({ post: p.id })}
                    className="ui-interactive grid aspect-[5/4] place-items-center rounded-[var(--radius-control)] bg-brand-soft text-brand"
                    aria-label={t('openPost', { topic: p.topic ?? t('untitled') })}
                  >
                    <span className="flex items-center gap-1.5 text-xs">
                      <ImageIcon aria-hidden="true" size={16} />
                      {t('mediaCount', { n: p.mediaCount })}
                    </span>
                  </Link>
                  <div className="grid gap-1">
                    <Link href={href({ post: p.id })} className="text-sm font-semibold hover:underline">
                      {p.topic ?? t('untitled')}
                    </Link>
                    <p className="line-clamp-2 text-sm text-ink-muted">{p.caption ?? t('noCaption')}</p>
                    <p className="text-xs text-ink-subtle">
                      {fmt.format(p.publishAt)}
                      {p.accountName ? ` · ${p.accountName}` : ''}
                    </p>
                  </div>
                  {p.gates.length > 0 ? (
                    <ul className="grid gap-1.5" aria-label={t('gates')}>
                      {p.gates.slice(0, 4).map((g) => (
                        <li key={g.gate} className="flex items-center gap-2 text-xs">
                          <Badge tone={g.passed ? 'ok' : 'warn'}>{g.passed ? t('gatePassed') : t('gateFix')}</Badge>
                          {gateLabel(g.gate)}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {p.status === 'BLOCKED' && p.blockedGate ? <p className="text-xs text-danger">{t('blockedAt', { gate: gateLabel(p.blockedGate) })}</p> : null}
                  {p.status === 'FAILED' && p.failureReason ? <p className="text-xs text-danger">{p.failureReason}</p> : null}
                  <div className="mt-auto flex flex-wrap items-start gap-2">
                    {caps.canEditPosts && p.status === 'GATE_PASSED' && !p.needsConsent && p.mediaType !== 'SHORT_VIDEO' ? (
                      <ActForm action={confirmPostAction} hidden={{ id: p.id }} label={t('confirmPublish')} variant="default" okText={t('confirmed')} />
                    ) : null}
                    <Button asChild size="sm" variant="outline">
                      <Link href={href({ post: p.id })}>{caps.canEditPosts && p.status === 'GATE_PASSED' ? t('reviewEdit') : t('view')}</Link>
                    </Button>
                    {caps.canEditPosts && ['PLANNED', 'GENERATED', 'GATE_PASSED', 'SCHEDULED'].includes(p.status) ? (
                      <ConfirmForm
                        action={cancelPostAction}
                        hidden={{ id: p.id }}
                        trigger={t('cancelPost')}
                        triggerVariant="ghost"
                        title={t('cancelTitle')}
                        description={t('cancelDesc')}
                        submitLabel={t('cancelPost')}
                        okText={t('cancelled')}
                      />
                    ) : null}
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}

        {totalPages > 1 ? (
          <nav aria-label={t('pagination')} className="flex items-center justify-center gap-3 text-sm">
            {list.page > 1 ? <Link href={href({ page: list.page - 1 })}>{t('prev')}</Link> : null}
            <span className="text-ink-muted">{t('pageOf', { page: list.page, total: totalPages })}</span>
            {list.page < totalPages ? <Link href={href({ page: list.page + 1 })}>{t('next')}</Link> : null}
          </nav>
        ) : null}
      </div>
      {drawer ? (
        <PostDrawer post={drawer} closeHref={href({ post: undefined })} postHrefBase={`${href({ post: undefined, tab: 'drafts', page: undefined })}&post=`} />
      ) : null}
    </AppShell>
  )
}
