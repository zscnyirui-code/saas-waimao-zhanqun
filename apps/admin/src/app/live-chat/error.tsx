'use client'

import { RouteError } from '@/components/ui/route-state'

export default function LiveChatError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError section="live-chat" error={error} reset={reset} />
}
