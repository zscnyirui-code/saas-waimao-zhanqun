'use client'

// Shown on the wallet page only while sandbox payments are on: one click spends a little test balance.

import type { EnabledAdminLocale } from '@platform/i18n'
import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'

type Copy = Record<'chargeBtn' | 'chargingBtn' | 'chargeHint' | 'chargeDone' | 'chargeNoCredit' | 'chargeForbidden' | 'chargeFailed', string>

export function SandboxChargeButton({ copy, locale }: { copy: Copy; locale: EnabledAdminLocale }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  // Kept until an attempt succeeds, so a retry after a lost answer cannot charge twice
  const requestId = useRef<string | null>(null)

  async function charge() {
    setBusy(true)
    setMessage('')
    requestId.current ??= crypto.randomUUID()
    try {
      const res = await fetch('/api/wallet/sandbox-charges', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: requestId.current }),
      })
      if (!res.ok) {
        setMessage(res.status === 422 ? copy.chargeNoCredit : res.status === 403 ? copy.chargeForbidden : copy.chargeFailed)
        return
      }
      const body = (await res.json()) as { currency: string; chargedMicros: string; availableMicros: string }
      const money = (micros: string) =>
        `${body.currency} ${new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(Number(micros) / 1_000_000)}`
      requestId.current = null
      setMessage(copy.chargeDone.replace('{charged}', money(body.chargedMicros)).replace('{balance}', money(body.availableMicros)))
      router.refresh()
    } catch {
      setMessage(copy.chargeFailed)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3 pt-2">
      <Button type="button" variant="outline" className="min-h-11" data-action="sandbox-test-charge" disabled={busy} onClick={charge}>
        {busy ? copy.chargingBtn : copy.chargeBtn}
      </Button>
      <p role="status" data-sandbox-charge="result" className="type-caption text-ink">
        {message || copy.chargeHint}
      </p>
    </div>
  )
}
