'use client'

import { useActionState, useState } from 'react'
import { Button } from '@/components/ui/button'
import { acceptLegalReconsentAction, type LegalHoldActionState } from './actions'
import { canSubmitLegalReconsent, LEGAL_DOC_CATALOG, type LegalDocDescriptor, type LegalDocKind } from './legal-hold-model'

const COPY = {
  'zh-CN': {
    badge: '必签协议更新确认',
    heading: '请先阅读并重新签署以下更新后的必签协议',
    desc: '在完成全部更新协议的明确同意之前，网站发布、收款与高敏操作将暂时受限。我们不会为您默认勾选任何协议。',
    versionLabel: '最新版本',
    checkboxPrefix: '我已阅读并代表本企业同意签署：',
    errorIncomplete: '请先逐项勾选全部待重签协议后再确认提交。',
    errorVersionOutdated: '协议版本刚刚发生更新，请刷新页面核对最新条款后再确认签署。',
    errorForbidden: '只有企业所有者可以代表企业签署协议，请联系企业所有者完成签署。',
    ownerOnly: '网站发布已暂停。只有企业所有者可以签署以下协议，请联系企业所有者完成签署。',
    backToConsole: '返回后台',
    errorPersistFailed: '协议接受记录写入数据库失败，本次签署尚未生效，请稍后重试。',
    submit: '确认重签并继续使用',
    submitting: '正在保存签署记录…',
    signOutLink: '暂不签署，返回登录页',
    auditNote: '本次签署将在系统中持久记录签署人、签署时间与协议版本号，提交后记录不可篡改。',
  },
  en: {
    badge: 'Legal Re-consent Required',
    heading: 'Review and re-accept updated legal agreements',
    desc: 'Website publishing, billing, and sensitive workspace actions remain paused until all required updated agreements are explicitly accepted. No box is pre-checked.',
    versionLabel: 'Latest version',
    checkboxPrefix: 'I have read and accept on behalf of our organization: ',
    errorIncomplete: 'Please check every required agreement before continuing.',
    errorVersionOutdated: 'An agreement version was just updated. Refresh the page to review the latest version before submitting.',
    errorForbidden: 'Only the workspace owner can accept agreements for the organization. Please ask the owner to complete signing.',
    ownerOnly: 'Publishing is paused. Only the workspace owner can sign these agreements; ask your owner to do so.',
    backToConsole: 'Back to the console',
    errorPersistFailed: 'Failed to persist your legal acceptance record to the database. Please try again shortly.',
    submit: 'Accept & Continue',
    submitting: 'Recording acceptance…',
    signOutLink: 'Decline for now and return to sign-in',
    auditNote: 'Acceptance permanently records the signer, document versions, and timestamp as an immutable compliance receipt.',
  },
} as const

export function LegalHoldClient({
  locale,
  requiredDocs,
  nextPath,
  docCatalog = LEGAL_DOC_CATALOG,
  canSign = true,
}: {
  locale: string
  requiredDocs: readonly LegalDocKind[]
  nextPath: string
  docCatalog?: Readonly<Record<LegalDocKind, LegalDocDescriptor>>
  canSign?: boolean
}) {
  const zh = locale !== 'en'
  const c = zh ? COPY['zh-CN'] : COPY.en
  const [accepted, setAccepted] = useState<Set<LegalDocKind>>(() => new Set())
  const [clientError, setClientError] = useState(false)
  const [state, action, pending] = useActionState<LegalHoldActionState, FormData>(acceptLegalReconsentAction, {})

  const allChecked = canSubmitLegalReconsent(requiredDocs, accepted)
  const errorMessage =
    clientError || state.errorCode === 'incomplete'
      ? c.errorIncomplete
      : state.errorCode === 'version_outdated'
        ? c.errorVersionOutdated
        : state.errorCode === 'forbidden'
          ? c.errorForbidden
          : state.errorCode === 'persist_failed'
            ? c.errorPersistFailed
            : null

  const toggleDoc = (kind: LegalDocKind) => {
    setClientError(false)
    setAccepted((prev) => {
      const next = new Set(prev)
      if (next.has(kind)) next.delete(kind)
      else next.add(kind)
      return next
    })
  }

  return (
    <section className="mx-auto w-full max-w-2xl space-y-6 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
      <header className="space-y-2">
        <span className="inline-flex rounded-full bg-warn-soft px-3 py-1 text-xs font-medium text-warn">{c.badge}</span>
        <h1 className="type-h1 text-ink">{c.heading}</h1>
        <p className="type-body text-ink-muted">{c.desc}</p>
      </header>

      {canSign ? null : (
        <p role="note" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-sm text-ink">
          {c.ownerOnly}
        </p>
      )}

      {errorMessage ? (
        <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-sm text-danger">
          {errorMessage}
        </div>
      ) : null}

      <form
        action={action}
        onSubmit={(e) => {
          if (!allChecked) {
            e.preventDefault()
            setClientError(true)
          }
        }}
        className="space-y-4"
        noValidate
      >
        <input type="hidden" name="requiredDocs" value={requiredDocs.join(',')} />
        <input type="hidden" name="next" value={nextPath} />

        <ul className="space-y-3">
          {requiredDocs.map((kind) => {
            const doc = docCatalog[kind] ?? LEGAL_DOC_CATALOG[kind]
            const title = zh ? doc.titleZh : doc.titleEn
            const summary = zh ? doc.summaryZh : doc.summaryEn
            const checked = accepted.has(kind)
            return (
              <li key={kind} className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <input type="hidden" name={`docVersion_${kind}`} value={doc.version} />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-ink">{title}</h2>
                  <span className="rounded bg-surface px-2 py-0.5 font-mono text-xs text-ink-muted">
                    {c.versionLabel}: {doc.version}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-ink-muted">{summary}</p>
                {canSign ? (
                  <label className="flex min-h-11 cursor-pointer items-center gap-2.5 pt-1 text-sm text-ink">
                    <input
                      type="checkbox"
                      name={`accept_${kind}`}
                      checked={checked}
                      onChange={() => toggleDoc(kind)}
                      className="size-4 shrink-0 accent-brand"
                    />
                    <span>
                      {c.checkboxPrefix}
                      <strong>{title}</strong>
                    </span>
                  </label>
                ) : null}
              </li>
            )
          })}
        </ul>

        {canSign ? (
          <>
            <p className="text-xs text-ink-muted">{c.auditNote}</p>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <Button asChild variant="outline" className="min-h-11">
                <a href="/login">{c.signOutLink}</a>
              </Button>
              <Button type="submit" disabled={pending} className="min-h-11">
                {pending ? c.submitting : c.submit}
              </Button>
            </div>
          </>
        ) : (
          <Button asChild variant="outline" className="min-h-11">
            <a href="/">{c.backToConsole}</a>
          </Button>
        )}
      </form>
    </section>
  )
}
