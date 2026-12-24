// The stored authorizations on the marketing grants tab: list, sign the FAQ one, revoke.
'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { FaqGrantSignDialog, GrantRevokeStepUpDialog } from '@/app/marketing/grants/workbench/automation-grants-dialogs'
import {
  AUTOMATION_GRANTS_API_ENDPOINTS,
  type NormalizedStandingGrant,
  resolveGrantsSnapshotFromHttp,
} from '@/app/marketing/grants/workbench/automation-grants-model'
import en from '@/app/marketing/grants/workbench/messages.en.json'
import zh from '@/app/marketing/grants/workbench/messages.zh-CN.json'
import { Button } from '@/components/ui/button'

export function useLiveGrants(locale: EnabledAdminLocale, active: boolean) {
  const copy = locale === 'en' ? en : zh
  const [snap, setSnap] = useState<ReturnType<typeof resolveGrantsSnapshotFromHttp> | null>(null)
  const [level, setLevel] = useState<'L1' | 'L2' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [signing, setSigning] = useState(false)
  const [target, setTarget] = useState<NormalizedStandingGrant | null>(null)
  const [busy, setBusy] = useState(false)
  const [revokeError, setRevokeError] = useState<string | null>(null)
  const loadFailed = locale === 'en' ? 'Could not load authorizations. Reload the page.' : '授权读取失败，请刷新页面。'

  const load = useCallback(async () => {
    try {
      const res = await fetch(AUTOMATION_GRANTS_API_ENDPOINTS.grants, { cache: 'no-store' })
      if (!res.ok) return setError(loadFailed)
      const body = (await res.json()) as { autonomy?: { currentLevel?: 'L1' | 'L2' } }
      setSnap(resolveGrantsSnapshotFromHttp(res.status, body))
      setLevel(body.autonomy?.currentLevel ?? null)
      setError(null)
    } catch {
      setError(loadFailed)
    }
  }, [loadFailed])

  useEffect(() => {
    if (active) void load()
  }, [active, load])

  const revoke = async (grantId: string, stepUpCode: string) => {
    setBusy(true)
    setRevokeError(null)
    try {
      const res = await fetch(AUTOMATION_GRANTS_API_ENDPOINTS.revokeGrant(grantId), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepUpCode }),
      })
      if (!res.ok) {
        setRevokeError(res.status === 401 || res.status === 429 ? copy.faqSign.wrongCode : copy.dialogs.revoke.errors.serverError)
        return
      }
      setTarget(null)
      await load()
    } catch {
      setRevokeError(copy.dialogs.revoke.errors.serverError)
    } finally {
      setBusy(false)
    }
  }

  const canManage = snap?.access.canManageGrants === true
  const rows = (snap?.grants ?? []).map((grant) => ({
    id: grant.id,
    status: grant.status,
    scopeText: copy.grantsSection.scopes[grant.scope],
    channels: grant.channels.map((channel) => copy.grantsSection.channels[channel]),
    limits: grant.capsNote ?? `${grant.dailyLimit}`,
    signer: grant.signerName || '—',
    expires: grant.expiresAtIso?.slice(0, 10) ?? copy.grantsSection.countdown.untilRevoked,
    statusText: copy.grantsSection.status[grant.status],
    action:
      canManage && grant.status !== 'revoked' && grant.status !== 'expired' ? (
        <Button type="button" variant="outline" className="min-h-11" data-action="revoke-grant" onClick={() => setTarget(grant)}>
          {copy.grantsSection.actions.revoke}
        </Button>
      ) : null,
  }))

  let signButton: ReactNode
  if (snap) {
    signButton =
      canManage && snap.faqSignable ? (
        <Button type="button" data-action="open-sign-faq" onClick={() => setSigning(true)}>
          {copy.faqSign.open}
        </Button>
      ) : (
        false
      )
  }

  const dialogs = active ? (
    <>
      {signing ? (
        <FaqGrantSignDialog
          copy={copy.faqSign}
          codeRequired={snap?.stepUpRequired === true}
          onClose={() => setSigning(false)}
          onSigned={() => {
            setSigning(false)
            void load()
          }}
        />
      ) : null}
      {target ? (
        <GrantRevokeStepUpDialog
          open
          grant={target}
          locale={locale}
          copy={copy}
          busy={busy}
          locked={false}
          codeRequired={snap?.stepUpRequired === true}
          serverError={revokeError}
          onClose={() => {
            setTarget(null)
            setRevokeError(null)
          }}
          onClearServerError={() => setRevokeError(null)}
          onConfirmRevoke={revoke}
        />
      ) : null}
    </>
  ) : null

  return { rows, level, error, signButton, dialogs }
}
