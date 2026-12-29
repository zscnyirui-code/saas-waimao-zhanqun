import Link from 'next/link'

export interface PublishNoticeView {
  readonly text: string
  readonly href?: string
}

/** Keeps the notices of a publish answer that are well formed; only screens of this app are linked. */
export function publishNoticesOf(value: unknown): PublishNoticeView[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const { text, href } = (item ?? {}) as { text?: unknown; href?: unknown }
    if (typeof text !== 'string') return []
    return [{ text, ...(typeof href === 'string' && href.startsWith('/') && !href.startsWith('//') ? { href } : {}) }]
  })
}

/** What the link calls each screen a finding can point at; the first matching path wins */
const FIX_PLACES: readonly (readonly [path: string, en: string, zh: string])[] = [
  ['/content/company', 'Open Content > Company', '打开“内容 > 企业档案”'],
  ['/facts', 'Open Materials & facts', '打开“资料与事实”'],
  ['/assets', 'Open Assets', '打开“素材”'],
  ['/site/languages', 'Open Website > Languages', '打开“网站 > 语言”'],
  ['/editor', 'Open the page editor', '打开页面编辑器'],
  ['/products/new-sku?tab=copy', 'Edit product texts', '修改商品文案'],
  ['/products', 'Open Products', '打开“产品”'],
  ['/marketing/content-hub', 'Open Marketing > Content', '打开“营销 > 内容”'],
]

/** The link from a finding to the screen where it is dealt with. */
export function FixPlaceLink({ href, locale }: { href: string; locale: string }) {
  const [, en, zh] = FIX_PLACES.find(([path]) => href === path || (href.startsWith(path) && /^[/?#&]/.test(href.slice(path.length)))) ?? ['', 'Open', '打开']
  return (
    <Link href={href} data-fix-place={href} className="ml-2 inline-flex min-h-11 items-center font-medium text-brand underline">
      {locale === 'en' ? en : zh}
    </Link>
  )
}
