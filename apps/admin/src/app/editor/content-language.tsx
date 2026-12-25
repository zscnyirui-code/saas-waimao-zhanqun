// 编辑器顶部：正在编辑哪种网站内容语言、发布后首页 / 显示哪种语言、切换内容语言。
import type { ContentLanguage, ContentLanguageInfo } from '@/server/editor-content-language'

export const CONTENT_LANGUAGE_NAMES: Record<ContentLanguage, string> = { en: 'English', 'zh-CN': '中文' }

export function contentLanguageHref(locale: ContentLanguage, pageId: string | undefined): string {
  return `/editor?${pageId ? `pageId=${pageId}&` : ''}locale=${locale}`
}

export function ContentLanguageBar({
  info,
  locale,
  uiLocale,
  pageId,
}: {
  info: ContentLanguageInfo
  locale: ContentLanguage
  uiLocale: ContentLanguage
  pageId: string | undefined
}) {
  const zh = uiLocale !== 'en'
  const main = CONTENT_LANGUAGE_NAMES[info.defaultLocale]
  const current = CONTENT_LANGUAGE_NAMES[locale]
  const choices = [...new Set([info.defaultLocale, ...info.enabled, locale])]
  const publishes =
    locale === info.defaultLocale
      ? zh
        ? `发布后首页 / 显示${main}。`
        : `Publishing puts ${main} on the home page /.`
      : info.defaultLive
        ? zh
          ? `首页 / 仍显示${main}；${current}发布在 /${locale}/。`
          : `The home page / stays ${main}; ${current} is published under /${locale}/.`
        : zh
          ? `${main}还没有发布过：首页 / 应显示${main}，请先发布${main}版本。`
          : `${main} has not been published yet. The home page / should show ${main}, so publish the ${main} version first.`
  return (
    <section
      data-content-language={locale}
      aria-label={zh ? '网站内容语言' : 'Website content language'}
      className="mt-3 rounded-[var(--radius-card)] border border-line bg-surface px-3 py-2 text-sm"
    >
      <p className="font-medium text-ink">{zh ? `正在编辑的网站内容语言：${current}` : `Editing website content in: ${current}`}</p>
      <p className="mt-1 text-ink-muted">{publishes}</p>
      {choices.length > 1 ? (
        <nav aria-label={zh ? '切换内容语言' : 'Switch content language'} className="mt-1 flex flex-wrap gap-2">
          {choices.map((l) => (
            <a
              key={l}
              href={contentLanguageHref(l, pageId)}
              aria-current={l === locale ? 'true' : undefined}
              className={`inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3 ${l === locale ? 'border-brand font-medium text-brand' : 'border-line text-ink'}`}
            >
              {CONTENT_LANGUAGE_NAMES[l]}
              {l === info.defaultLocale ? (zh ? '（默认，发布在 /）' : ' (default, at /)') : ` (/${l}/)`}
            </a>
          ))}
        </nav>
      ) : null}
    </section>
  )
}
