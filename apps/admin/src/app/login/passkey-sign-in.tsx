'use client'

import { useLocale } from 'next-intl'
import { useEffect, useState } from 'react'
import { getPasskey } from '@/components/passkey-ceremony'
import { suspendedMessage } from './login-guard-model'
import enCopy from './messages/en.json'
import zhCnCopy from './messages/zh-CN.json'

const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/** Shown only where the browser can use passkeys. */
export function PasskeySignIn({ nextPath }: { readonly nextPath: string | null }) {
  const copy = useLocale() === 'en' ? enCopy : zhCnCopy
  const [supported, setSupported] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => setSupported(typeof window.PublicKeyCredential === 'function'), [])

  const signIn = async () => {
    setBusy(true)
    setError(null)
    try {
      const started = await post('/api/auth/passkeys/login/options', {})
      if (!started.ok) return setError(copy.passkeyFailed)
      const options = (await started.json()) as { rpId: string }
      const credential = await getPasskey(options)
      if (!credential) return
      const res = await post('/api/auth/passkeys/login/verify', { credential })
      if (res.ok) return window.location.assign(nextPath ?? '/')
      if (res.status === 404) {
        // The account no longer has this passkey: let the password manager drop it
        const pk = window.PublicKeyCredential as unknown as { signalUnknownCredential?: (o: { rpId: string; credentialId: string }) => Promise<void> }
        await pk.signalUnknownCredential?.({ rpId: options.rpId, credentialId: String(credential.id) })
        return setError(copy.passkeyUnknown)
      }
      if (res.status === 423) {
        const why = (await res.json()) as { suspendedCategory?: string; accessEnded?: boolean }
        return setError(why.accessEnded ? copy.accessEnded : suspendedMessage(copy, why.suspendedCategory))
      }
      setError(copy.passkeyFailed)
    } catch (e) {
      if (!(e instanceof Error && (e.name === 'NotAllowedError' || e.name === 'AbortError'))) setError(copy.passkeyFailed)
    } finally {
      setBusy(false)
    }
  }

  if (!supported) return null
  return (
    <div className="mt-3">
      <button
        type="button"
        data-action="passkey-sign-in"
        disabled={busy}
        onClick={() => void signIn()}
        className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-60"
      >
        {copy.passkeySignIn}
      </button>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
