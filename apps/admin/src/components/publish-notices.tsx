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

/** The link from a finding to the screen where it is dealt with. */
export function FixPlaceLink({ href, locale }: { href: string; locale: string }) {
  return (
    <Link href={href} data-fix-place={href} className="ml-2 inline-flex min-h-11 items-center font-medium text-brand underline">
      {href.startsWith('/products/new-sku?tab=copy') ? (locale === 'en' ? 'Edit product texts' : '修改商品文案') : locale === 'en' ? 'Open' : '打开'}
    </Link>
  )
}
