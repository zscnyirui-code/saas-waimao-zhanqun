'use client'

import { RouteError } from '@/components/ui/route-state'

export default function OnboardingFactReviewError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError section="site-pages" error={error} reset={reset} />
}
