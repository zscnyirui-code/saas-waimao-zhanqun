'use client'

import { RouteError } from '@/components/ui/route-state'

export default function SettingsNotificationsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError section="settings" error={error} reset={reset} />
}
