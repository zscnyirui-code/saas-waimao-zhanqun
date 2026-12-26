'use client'
// A7-03：一键自检报告。四项结果全部来自服务端当场核对；刷新后显示最近一次的结果和时间。
import Link from 'next/link'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { platformName } from '@/lib/platform-names'
import type { SelfCheckReport as Report } from '@/server/self-check'
import type zhCN from './messages.zh-CN.json'

type Copy = (typeof zhCN)['selfCheck']
type Tone = 'ok' | 'warn' | 'bad'
const TONES: Record<Tone, string> = { ok: 'bg-ok-soft text-ok', warn: 'bg-warn-soft text-warn', bad: 'bg-danger-soft text-danger' }
const DOT: Record<Tone, string> = { ok: '✓', warn: '!', bad: '✕' }

const pick = (map: Record<string, string>, key: string) => map[key] ?? key

function Block(props: { id: string; title: string; tone: Tone; summary: string; steps: string[]; href: string; action: string; children?: React.ReactNode }) {
  return (
    <article
      data-self-check={props.id}
      data-self-check-tone={props.tone}
      className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
    >
      <h3 className="text-base font-semibold text-ink">{props.title}</h3>
      <p className={`rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium [overflow-wrap:anywhere] ${TONES[props.tone]}`}>
        <span aria-hidden="true">{DOT[props.tone]} </span>
        {props.summary}
      </p>
      {props.children}
      {props.steps.length > 0 ? (
        <ol className="list-inside list-decimal space-y-1 text-sm text-ink-muted">
          {props.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      ) : null}
      <Button asChild variant="outline" className="min-h-11">
        <Link href={props.href} className="min-h-11">
          {props.action}
        </Link>
      </Button>
    </article>
  )
}

export function SelfCheckReport({ copy, initial }: { copy: Copy; initial: Report | null }) {
  const [report, setReport] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const run = async () => {
    setBusy(true)
    setFailed(false)
    const response = await fetch('/api/help/self-check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null)
    if (response?.ok) setReport(((await response.json()) as { report: Report }).report)
    else setFailed(true)
    setBusy(false)
  }

  const records = report?.domains.flatMap((d) => d.records) ?? []
  const domainTone: Tone = records.some((r) => r.result === 'MISMATCH' || r.result === 'NOT_FOUND')
    ? 'bad'
    : records.length === 0 || records.some((r) => r.result !== 'OK')
      ? 'warn'
      : 'ok'
  const form = report?.form
  const formTone: Tone =
    form?.result === 'OK'
      ? form.botCheck && form.mailConfigured
        ? 'ok'
        : 'warn'
      : form?.result === 'NO_LIVE_SITE' || form?.result === 'NOT_CONFIGURED'
        ? 'warn'
        : 'bad'
  const social = report?.social ?? []
  const socialTone: Tone = social.length === 0 ? 'warn' : social.every((a) => a.status === 'ACTIVE' && !a.paused) ? 'ok' : 'bad'
  const payment = report?.payment
  const canCollect = Boolean(payment && (payment.providers.some((p) => p.canCollect) || payment.bankAccounts.active > 0 || payment.paymentLinks > 0))

  return (
    <section
      aria-labelledby="self-check-title"
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 grow basis-64 space-y-1">
          <h2 id="self-check-title" className="type-h2 text-ink">
            {copy.heading}
          </h2>
          <p className="type-body text-ink-muted">{copy.description}</p>
          <p className="text-xs tabular-nums text-ink-muted" data-self-check-time>
            {report ? `${copy.checkedAt}: ${report.checkedAt.slice(0, 19).replace('T', ' ')} UTC` : copy.never}
          </p>
        </div>
        <Button type="button" data-self-check-run className="ui-press-primary min-h-11" disabled={busy} aria-busy={busy} onClick={() => void run()}>
          {busy ? copy.running : copy.run}
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {copy.failed}
        </p>
      ) : null}
      {report && form && payment ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Block
            id="domain"
            title={copy.domain.title}
            tone={domainTone}
            summary={records.length === 0 ? copy.domain.none : copy.domain[domainTone]}
            steps={domainTone === 'ok' ? [] : copy.domain.steps}
            href="/site/domains"
            action={copy.domain.action}
          >
            <ul className="space-y-2 text-xs">
              {report.domains.map((domain) => (
                <li key={domain.hostname} className="rounded-[var(--radius-control)] border border-line bg-surface p-3 [overflow-wrap:anywhere]">
                  <p className="font-mono font-semibold text-ink">
                    {domain.hostname} {domain.kind === 'platform' ? `(${copy.domain.platform})` : ''}
                  </p>
                  {domain.records.map((r) => (
                    <p key={`${r.type}-${r.name}`} className="mt-1 text-ink-muted">
                      {r.type} {r.name}: {pick(copy.domain.results, r.result)}
                      <br />
                      {copy.domain.expected}: <span className="font-mono">{r.expected ?? copy.domain.anyAddress}</span>
                      <br />
                      {copy.domain.found}: <span className="font-mono">{r.found.join(', ') || copy.domain.nothing}</span>
                    </p>
                  ))}
                </li>
              ))}
            </ul>
          </Block>
          <Block
            id="form"
            title={copy.form.title}
            tone={formTone}
            summary={pick(copy.form.results, form.result) + (form.hostname ? ` (${form.hostname}${form.httpStatus ? `, HTTP ${form.httpStatus}` : ''})` : '')}
            steps={[
              ...(form.result === 'OK' ? [] : [pick(copy.form.steps, form.result)]),
              ...(form.botCheck === false ? [copy.form.noBotCheck] : []),
              form.mailConfigured ? copy.form.mailConfigured : copy.form.mailMissing,
            ]}
            href="/site/releases"
            action={copy.form.action}
          />
          <Block
            id="social"
            title={copy.social.title}
            tone={socialTone}
            summary={social.length === 0 ? copy.social.none : socialTone === 'ok' ? copy.social.ok : copy.social.bad}
            steps={socialTone === 'ok' ? [] : copy.social.steps}
            href="/marketing/accounts"
            action={copy.social.action}
          >
            <ul className="space-y-1 text-sm text-ink-muted">
              {social.map((account, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two accounts of one platform have no other public key
                <li key={index}>
                  {platformName(account.platform)}: {pick(copy.social.statuses, account.status)}
                  {account.paused ? ` · ${copy.social.paused}` : ''}
                </li>
              ))}
            </ul>
          </Block>
          <Block
            id="payment"
            title={copy.payment.title}
            tone={canCollect ? 'ok' : 'warn'}
            summary={canCollect ? copy.payment.ok : copy.payment.none}
            steps={canCollect ? [] : copy.payment.steps}
            href="/settings/payments"
            action={copy.payment.action}
          >
            <ul className="space-y-1 text-sm text-ink-muted">
              {payment.providers.length === 0 ? <li>{copy.payment.noProvider}</li> : null}
              {payment.providers.map((p) => (
                <li key={p.provider}>
                  {p.provider}: {pick(copy.payment.statuses, p.status)} · {p.mode === 'LIVE' ? copy.payment.live : copy.payment.test}
                  {p.mode === 'LIVE' && !p.canCollect ? ` · ${copy.payment.notEnabled}` : ''}
                </li>
              ))}
              <li>
                {copy.payment.bankActive}: {payment.bankAccounts.active} · {copy.payment.bankPending}: {payment.bankAccounts.pending}
              </li>
              <li>
                {copy.payment.links}: {payment.paymentLinks}
              </li>
              {payment.sandbox ? <li className="font-medium text-warn">{copy.payment.sandbox}</li> : null}
            </ul>
          </Block>
        </div>
      ) : null}
    </section>
  )
}
