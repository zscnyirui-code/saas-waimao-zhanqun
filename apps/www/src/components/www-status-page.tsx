import type { ReactNode } from 'react'
import { getStatusIncidentsSectionCopy, listStatusIncidents } from '@/lib/status-incidents'
import type { LiveComponentKey, LiveServiceProbe, LiveStatusSnapshot } from '@/server/live-status'
import { getWwwCopy, WwwShell } from './www-shell'

function formatProbeLabel(probe: LiveServiceProbe, isZh: boolean): string {
  if (probe.status === 'ok') {
    const latency = probe.latencyMs !== null ? ` · ${probe.latencyMs}ms` : ''
    return isZh ? `正常 · HTTP ${probe.httpStatus ?? 200}${latency}` : `Operational · HTTP ${probe.httpStatus ?? 200}${latency}`
  }
  if (probe.status === 'degraded') {
    const code = probe.httpStatus !== null ? ` · HTTP ${probe.httpStatus}` : ''
    return isZh ? `异常${code}` : `Degraded${code}`
  }
  if (probe.status === 'unknown') {
    return isZh ? '探测未配置（状态未知）' : 'Probe Unconfigured (Unknown)'
  }
  return isZh ? '暂不可达' : 'Unreachable'
}

function formatProbeNote(probe: LiveServiceProbe, isZh: boolean): string {
  const endpointLabel = probe.service === 'storefront' ? '/_api/health' : '/api/health'
  const dbPart =
    probe.dbOk === true ? (isZh ? ' · 数据库连接正常' : ' · DB connected') : probe.dbOk === false ? (isZh ? ' · 数据库状态异常' : ' · DB degraded') : ''
  if (probe.status === 'unknown') {
    return isZh
      ? `当前运行环境未配置该服务的 ${endpointLabel} 实时探测地址，状态如实标为未知（零估算可用率）。`
      : `Live ${endpointLabel} probe URL is not configured in this environment; status is reported honestly as unknown.`
  }
  return isZh
    ? `服务端实时请求 ${probe.service} 核心服务 ${endpointLabel} 探针结果${dbPart}（不含历史可用率百分比估算）。`
    : `Server-side live ${endpointLabel} health check for ${probe.service}${dbPart} (no estimated historical uptime).`
}

function getProbeBadgeClass(status: LiveServiceProbe['status']): string {
  if (status === 'ok') return 'bg-ok-soft text-ok'
  if (status === 'degraded' || status === 'unknown') return 'bg-warning-soft text-warning'
  return 'bg-danger-soft text-danger'
}

/**
 * /status 公开状态、子处理方清单、历史演练/维护公告与安全披露页（Figma 2:5 · 54:128）：
 * 严禁伪造实时 99.99% 假监控数字；接入 liveStatus 时展示真实 /api/health 探测结果，
 * 未传入 liveStatus（如静态渲染/单测）时显式回退「状态源待接入 / 静态说明」。
 */
export function WwwStatusPage({
  locale,
  adminUrl,
  skipToContentLabel,
  languageSwitcher,
  liveStatus,
}: {
  locale: string
  adminUrl: string
  skipToContentLabel: string
  languageSwitcher: ReactNode
  liveStatus?: LiveStatusSnapshot
}) {
  const copy = getWwwCopy(locale).pages.status
  const incidentsCopy = getStatusIncidentsSectionCopy(locale)
  const incidents = listStatusIncidents(locale)
  const isZh = locale.toLowerCase().startsWith('zh')

  const components: Array<{ key: LiveComponentKey; name: string; note: string }> = [
    { key: 'comp1', name: copy.comp1Name, note: copy.comp1Note },
    { key: 'comp2', name: copy.comp2Name, note: copy.comp2Note },
    { key: 'comp3', name: copy.comp3Name, note: copy.comp3Note },
    { key: 'comp4', name: copy.comp4Name, note: copy.comp4Note },
  ]

  const subprocessors = [
    { name: copy.sub1Name, role: copy.sub1Role, notice: copy.sub1Notice },
    { name: copy.sub2Name, role: copy.sub2Role, notice: copy.sub2Notice },
  ]

  const dpaClause = getWwwCopy(locale).pages.legal.docs.dpa.sections[4]

  const bannerText = liveStatus
    ? liveStatus.overall === 'operational'
      ? isZh
        ? `实时健康探测 · 全部服务正常（${liveStatus.checkedAt.slice(0, 19).replace('T', ' ')} UTC）`
        : `Live health probe · All systems operational (${liveStatus.checkedAt.slice(0, 19).replace('T', ' ')} UTC)`
      : liveStatus.overall === 'outage'
        ? isZh
          ? `实时健康探测 · 检测到服务不可达（${liveStatus.checkedAt.slice(0, 19).replace('T', ' ')} UTC）`
          : `Live health probe · Service outage detected (${liveStatus.checkedAt.slice(0, 19).replace('T', ' ')} UTC)`
        : liveStatus.overall === 'unknown'
          ? isZh
            ? `实时健康探测 · 探针未配置（状态未知 · ${liveStatus.checkedAt.slice(0, 19).replace('T', ' ')} UTC）`
            : `Live health probe · Probe unconfigured / status unknown (${liveStatus.checkedAt.slice(0, 19).replace('T', ' ')} UTC)`
          : isZh
            ? `实时健康探测 · 部分服务异常（${liveStatus.checkedAt.slice(0, 19).replace('T', ' ')} UTC）`
            : `Live health probe · Partial degradation (${liveStatus.checkedAt.slice(0, 19).replace('T', ' ')} UTC)`
    : copy.statusBanner

  const bannerClass = liveStatus
    ? liveStatus.overall === 'operational'
      ? 'bg-ok-soft text-ok'
      : liveStatus.overall === 'outage'
        ? 'bg-danger-soft text-danger'
        : 'bg-warning-soft text-warning'
    : 'bg-info-soft text-info'

  return (
    <WwwShell locale={locale} activePath="/status" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <section className="border-b border-line bg-surface px-4 py-12 md:px-8 md:py-16">
        <div className="mx-auto max-w-6xl">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs font-medium text-brand-strong">{copy.eyebrow}</p>
            <span className={`inline-flex rounded-[var(--radius-pill)] px-3 py-0.5 text-xs font-medium ${bannerClass}`}>{bannerText}</span>
          </div>
          <h1 className="mt-2 max-w-4xl text-balance text-3xl font-bold leading-[1.25] text-ink md:text-4xl">{copy.title}</h1>
          <p className="mt-4 max-w-3xl text-pretty text-sm leading-6 text-ink-muted md:text-base">{liveStatus ? copy.subtitleLive : copy.subtitle}</p>
        </div>
      </section>

      <section aria-labelledby="status-components-heading" className="px-4 py-12 md:px-8">
        <div className="mx-auto max-w-6xl space-y-8">
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
            <h2 id="status-components-heading" className="text-lg font-bold text-ink">
              {copy.componentsHeading}
            </h2>
            <p className="mt-1.5 text-xs text-ink-muted">
              {liveStatus
                ? isZh
                  ? `以下状态来自服务端实时请求各核心服务健康检查接口（/api/health、/_api/health），不包含历史可用率估算。`
                  : `Statuses below come directly from server-side health checks (/api/health, /_api/health) with no estimated historical uptime.`
                : copy.componentsNote}
            </p>
            <ul className="mt-5 divide-y divide-line">
              {components.map((item) => {
                const probe = liveStatus?.probes[item.key]
                return (
                  <li key={item.name} className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink">{item.name}</p>
                      <p className="mt-0.5 text-xs text-ink-muted">{probe ? formatProbeNote(probe, isZh) : item.note}</p>
                    </div>
                    <span
                      className={`inline-flex w-fit shrink-0 rounded-[var(--radius-pill)] px-3 py-1 text-xs font-medium tabular-nums ${
                        probe ? getProbeBadgeClass(probe.status) : 'bg-surface-muted text-ink-muted'
                      }`}
                    >
                      {probe ? formatProbeLabel(probe, isZh) : copy.badgePending}
                    </span>
                  </li>
                )
              })}
            </ul>
          </div>

          <section
            id="incidents"
            aria-labelledby="status-incidents-heading"
            className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <h2 id="status-incidents-heading" className="text-lg font-bold text-ink">
              {incidentsCopy.heading}
            </h2>
            <p className="mt-1.5 max-w-[75ch] text-pretty text-xs leading-5 text-ink-muted">{incidentsCopy.subtitle}</p>
            <ul className="mt-5 space-y-3">
              {incidents.map((incident) => (
                <li key={incident.id} className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex rounded-[var(--radius-pill)] bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info">
                          {incident.categoryLabel}
                        </span>
                        <span className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">
                          {incident.statusLabel}
                        </span>
                        <time dateTime={incident.publishedAtIso} className="text-xs tabular-nums text-ink-muted">
                          {incident.publishedAtIso.slice(0, 10)} UTC
                        </time>
                      </div>
                      <h3 className="text-sm font-bold text-ink [overflow-wrap:anywhere]">{incident.title}</h3>
                      <p className="max-w-[65ch] text-pretty text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{incident.summary}</p>
                    </div>
                    <a
                      href={`/status/incidents/${incident.id}`}
                      className="ui-interactive inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover"
                    >
                      {incidentsCopy.viewDetail}
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <div className="grid gap-6 lg:grid-cols-2">
            <section
              id="subprocessors"
              aria-labelledby="status-subprocessors-heading"
              className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
            >
              <h2 id="status-subprocessors-heading" className="text-lg font-bold text-ink">
                {copy.subprocessorsHeading}
              </h2>
              <p className="mt-1.5 text-xs text-ink-muted">{copy.subprocessorsNotice}</p>
              <ul className="mt-4 space-y-3">
                {subprocessors.map((sub) => (
                  <li key={sub.name} className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-bold text-ink">{sub.name}</span>
                      <span className="rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">{sub.notice}</span>
                    </div>
                    <p className="mt-1.5 text-sm text-ink-muted">{sub.role}</p>
                  </li>
                ))}
              </ul>
              {/* 同一份文案即 DPA 子处理方条款，状态页不另维护一份会过期的清单 */}
              <div className="mt-4 space-y-2 text-sm text-ink-muted">
                {dpaClause?.body.map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
              </div>
            </section>

            <section
              id="security"
              aria-labelledby="status-security-heading"
              className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
            >
              <h2 id="status-security-heading" className="text-lg font-bold text-ink">
                {copy.securityHeading}
              </h2>
              <dl className="mt-4 space-y-4 text-sm">
                <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                  <dt className="text-xs font-medium text-ink-muted">{copy.dpoLabel}</dt>
                  <dd className="mt-1 break-words font-medium text-ink [overflow-wrap:anywhere]">{copy.dpoValue}</dd>
                </div>
                <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                  <dt className="text-xs font-medium text-ink-muted">{copy.secLabel}</dt>
                  <dd className="mt-1 break-words font-medium text-ink [overflow-wrap:anywhere]">{copy.secValue}</dd>
                  <dd className="mt-2">
                    <a
                      href="/.well-known/security.txt"
                      className="ui-interactive inline-flex min-h-11 items-center text-xs font-medium text-brand hover:text-brand-strong"
                    >
                      {copy.secTxtLink}
                    </a>
                  </dd>
                </div>
              </dl>
            </section>
          </div>

          <div className="flex flex-wrap gap-3">
            <a
              href="/help"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.ctaHelp}
            </a>
            <a
              href="/"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.ctaHome}
            </a>
          </div>
        </div>
      </section>
    </WwwShell>
  )
}
