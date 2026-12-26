'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'

type Metric = { observedDays: number; total: string | null }
type Report = {
  kind: 'weekly_analytics_report'
  from: string
  through: string
  pageviews: Metric
  validInquiries: Metric
}

export function SandboxWeeklyReportButton({ locale, scope }: { locale: EnabledAdminLocale; scope: string }) {
  const en = locale === 'en'
  const router = useRouter()
  const pending = useRef<string | null>(null)
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [report, setReport] = useState<Report | null>(null)
  const storageKey = `wallet:qa-weekly-report:${scope}`

  function requestId() {
    if (pending.current) return pending.current
    try {
      pending.current = sessionStorage.getItem(storageKey) || crypto.randomUUID()
      sessionStorage.setItem(storageKey, pending.current)
    } catch {
      pending.current ??= crypto.randomUUID()
    }
    return pending.current
  }

  async function generate() {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setReport(null)
    setMessage('')
    try {
      const res = await fetch('/api/wallet/sandbox-charges', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: requestId(), feature: 'weekly_analytics_report' }),
      })
      if (!res.ok) {
        setMessage(
          res.status === 422
            ? en
              ? 'No archived analytics or insufficient sandbox credit. No charge.'
              : '暂无归档数据或沙盒余额不足，未扣费。'
            : en
              ? 'Report unavailable. Only eligible QA workspace owners may generate it.'
              : '报告不可用，仅符合条件的 QA 工作区所有者可以生成。',
        )
        return
      }
      const body = (await res.json()) as { feature?: Report; chargedMicros?: string; currency?: string }
      if (body.feature?.kind !== 'weekly_analytics_report' || !body.chargedMicros || !body.currency) {
        setMessage(en ? 'Receipt incomplete. Retry the same request.' : '回执不完整，请重试同一请求。')
        return
      }
      setReport(body.feature)
      const amount = new Intl.NumberFormat(en ? 'en-US' : 'zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(
        Number(body.chargedMicros) / 1_000_000,
      )
      setMessage(en ? `Report saved. Sandbox charged ${body.currency} ${amount} once.` : `报告已保存，沙盒仅扣费一次：${body.currency} ${amount}。`)
      pending.current = null
      try {
        sessionStorage.removeItem(storageKey)
      } catch {
        // The in-memory receipt is still valid; storage may not be available.
      }
      router.refresh()
    } catch {
      setMessage(en ? 'Request interrupted. Retry to recover the same receipt.' : '请求中断，请重试以恢复同一回执。')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const metricText = (m: Metric) =>
    m.total === null ? (en ? 'No recorded data' : '暂无记录') : `${m.total} (${m.observedDays}/7 ${en ? 'recorded days' : '天有记录'})`

  return (
    <div className="space-y-2 pt-2">
      <Button type="button" variant="outline" className="min-h-12" disabled={busy} onClick={generate}>
        {busy ? (en ? 'Generating report…' : '正在生成报告…') : en ? 'Generate weekly report (sandbox)' : '生成周报（沙盒）'}
      </Button>
      <p className="type-caption text-ink-muted">
        {en
          ? 'QA owners only. Reads the last seven complete UTC days from the real analytics archive; charges the equivalent of USD 1.30 in sandbox credit. No AI or external send.'
          : '仅 QA 工作区所有者。读取最近七个完整 UTC 日的真实统计归档，使用等值 1.30 美元的沙盒余额扣费。不调用 AI 或对外发送。'}
      </p>
      <p role="status" className="type-caption text-ink">
        {message}
      </p>
      {report ? (
        <section aria-label={en ? 'Saved weekly report' : '已保存周报'} className="rounded-[var(--radius-control)] border border-line p-3 text-sm">
          <p>
            {report.from} – {report.through} (UTC)
          </p>
          <dl className="space-y-1">
            <dt>{en ? 'Observed pageviews' : '已记录浏览量'}</dt>
            <dd>{metricText(report.pageviews)}</dd>
            <dt>{en ? 'Observed valid inquiries' : '已记录有效询盘'}</dt>
            <dd>{metricText(report.validInquiries)}</dd>
          </dl>
        </section>
      ) : null}
    </div>
  )
}
