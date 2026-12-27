'use client'

// Loads Airwallex.js from Airwallex and sends the browser to their hosted payment page
// (https://www.airwallex.com/docs/js/payments/hosted-payment-page/). Card details are typed there, never here.
import { useState } from 'react'
import { Button } from '@/components/ui/button'

interface CheckoutProps {
  env: 'prod' | 'sandbox'
  intentId: string
  clientSecret: string
  currency: string
  label: string
  failedLabel: string
}

interface AirwallexSdk {
  init(options: { env: string; enabledElements: string[] }): Promise<{ payments?: { redirectToCheckout(props: Record<string, string>): unknown } }>
}

const loadSdk = (env: 'prod' | 'sandbox') =>
  new Promise<AirwallexSdk>((resolve, reject) => {
    const sdk = () => (window as unknown as { AirwallexComponentsSDK?: AirwallexSdk }).AirwallexComponentsSDK
    const ready = sdk()
    if (ready) return resolve(ready)
    const script = document.createElement('script')
    script.src = `https://static${env === 'sandbox' ? '.sandbox' : ''}.airwallex.com/components/sdk/v1/index.js`
    script.onload = () => {
      const loaded = sdk()
      return loaded ? resolve(loaded) : reject(new Error('sdk missing'))
    }
    script.onerror = () => {
      script.remove()
      reject(new Error('sdk load failed'))
    }
    document.head.appendChild(script)
  })

export function AirwallexCheckoutButton({ env, intentId, clientSecret, currency, label, failedLabel }: CheckoutProps) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const pay = async () => {
    setBusy(true)
    setFailed(false)
    try {
      const sdk = await loadSdk(env)
      const { payments } = await sdk.init({ env, enabledElements: ['payments'] })
      if (!payments) throw new Error('payments unavailable')
      await payments.redirectToCheckout({
        mode: 'payment',
        intent_id: intentId,
        client_secret: clientSecret,
        currency,
        successUrl: window.location.href,
      })
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      <Button type="button" className="min-h-11 w-full" disabled={busy} aria-busy={busy} onClick={() => void pay()}>
        {label}
      </Button>
      {failed ? (
        <p role="alert" className="type-caption text-danger">
          {failedLabel}
        </p>
      ) : null}
    </div>
  )
}
