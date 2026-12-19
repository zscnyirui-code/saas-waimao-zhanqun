'use client'

import { RouteError } from '@/components/ui/route-state'

export default function SeoPageMetaError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError section="site-pages" homeHref="/seo" error={error} reset={reset} />
}
