'use client'

import { RouteError } from '@/components/ui/route-state'

export default function SiteSharePreviewError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError section="site-pages" error={error} reset={reset} />
}
