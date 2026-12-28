// Why a publish from the content hub or a trade show did not go live, with the way to finish it.
import Link from 'next/link'

type Params = Record<string, string | string[] | undefined>
const first = (params: Params | undefined, key: string) => [params?.[key]].flat()[0]?.slice(0, 600) ?? ''

function languageNames(params: Params | undefined, isEn: boolean): string {
  const names = new Intl.DisplayNames([isEn ? 'en' : 'zh-CN'], { type: 'language' })
  return first(params, 'languages')
    .split(',')
    .filter((code) => /^[a-z]{2}(-[A-Z]{2})?$/.test(code))
    .map((code) => names.of(code) ?? code)
    .join(isEn ? ', ' : '、')
}

/** The pages that have no translation yet, named by the route that refused the publish. */
export function TranslationMissing({
  params,
  isEn,
  holdsSite = false,
}: {
  readonly params: Params | undefined
  readonly isEn: boolean
  /** An ordinary page: publishing the site waits for it too. An article draft holds nothing else up. */
  readonly holdsSite?: boolean
}) {
  const languages = languageNames(params, isEn)
  const pages = first(params, 'pages')
  return (
    <>
      <p className="wrap-anywhere">
        {isEn
          ? `Not published: there is no ${languages} translation yet for ${pages}. Your draft is kept. Translate it, then publish here again${holdsSite ? '; until then, publishing the site waits for it too' : ''}.`
          : `未发布：这些页面还没有${languages}译文：${pages}。草稿已保留。请补上译文后回到这里再发布${holdsSite ? '；在此之前，发布整个网站也需要先补齐它' : ''}。`}
      </p>
      <Link href="/site/languages" className="inline-flex min-h-11 items-center font-semibold underline">
        {isEn ? 'Translate these pages under Site → Languages' : '到“网站 → 网站语言”补译文'}
      </Link>
    </>
  )
}

/** The publish check's own words, when it refused for another reason. */
export const publishReason = (params: Params | undefined) => first(params, 'reason')
