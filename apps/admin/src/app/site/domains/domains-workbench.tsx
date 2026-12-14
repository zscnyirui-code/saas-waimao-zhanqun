'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  type CustomDomainItem,
  type DomainHealthEvent,
  validateCustomDomainHostname,
} from './domain-rules'

const COPY = {
  'zh-CN': {
    bindHeading: '绑定自定义域名（D07 · F03-C8）',
    bindDesc: '绑定前须确认您拥有该域名的 DNS 管理权，并承诺不改动企业邮箱 MX 记录。',
    hostLabel: '自定义域名',
    hostPlaceholder: '例如：www.yourfactory.com',
    identityCheck: '我已核验企业主体身份，确认本域名归本企业合法持有，且保留原有企业邮箱 MX 记录。',
    bindSubmit: '生成 TXT / CNAME 验证记录',
    errEmpty: '请输入要绑定的自定义域名。',
    errIp: '不支持 IP 地址或 localhost，请填写正式域名。',
    errReserved: '不支持保留后缀或平台托管域名，请填写企业自有域名。',
    errFormat: '域名格式不正确，请输入完整域名（如 www.yourfactory.com）。',
    errIdentity: '绑定前请先勾选身份与所有权核验确认。',
    errDuplicate: '该域名已在当前列表中。',
    listHeading: '已登记自定义域名',
    listEmpty: '暂未绑定自定义域名。当前站点仍通过平台子域提供 HTTPS 访问。',
    statusPendingTxt: '待 TXT 核验',
    txtHostLabel: 'TXT 主机记录',
    txtValueLabel: 'TXT 记录值',
    cnameLabel: 'CNAME 指向',
    caaNote: 'CAA 检查提示：若域名配置了 CAA 记录，请确保放行 letsencrypt.org 与 pki.goog 以便自动签发 TLS 证书。',
    checkTxtBtn: '校验 TXT / CAA',
    unbindBtn: '解绑域名',
    checkPendingNotice:
      '已记录本次 TXT / CAA 核验请求。当前环境尚未接入 Cloudflare 实时 DNS 探测与证书签发（B-006），状态保持“待 TXT 核验”，不会伪造已生效 HTTPS。',
    eventsHeading: '域名健康与解析事件日志',
    eventsEmpty: '暂无解析或证书事件记录。',
    unbindDialogTitle: '确认解绑自定义域名（OX14）',
    unbindDialogDesc: '解绑后该域名将停止指向当前站点，已收录链接可能短暂无法访问。请输入完整域名以二次确认：',
    unbindConfirmInputLabel: '输入待解绑域名确认',
    unbindConfirmMismatch: '输入的域名与待解绑域名不一致。',
    unbindConfirmAction: '确认解绑',
    cancel: '取消',
    eventBind: '已生成 TXT/CNAME 验证记录，等待 DNS 生效。',
    eventTxtCheck: '已提交 TXT 与 CAA 核验；外部 Cloudflare 探测通道待接入，状态维持待核验。',
    eventUnbind: '已从本工作台移除域名绑定记录。',
  },
  en: {
    bindHeading: 'Bind Custom Domain (D07 · F03-C8)',
    bindDesc: 'Confirm domain ownership and DNS access before binding. Existing corporate email MX records will not be altered.',
    hostLabel: 'Custom domain hostname',
    hostPlaceholder: 'e.g. www.yourfactory.com',
    identityCheck: 'I confirm our organization owns this domain and will preserve existing corporate email MX records.',
    bindSubmit: 'Generate TXT / CNAME Verification Records',
    errEmpty: 'Enter a custom domain hostname.',
    errIp: 'IP addresses and localhost are not supported. Enter a public domain name.',
    errReserved: 'Reserved or platform-hosted suffixes are not allowed. Use your own domain.',
    errFormat: 'Invalid domain format. Enter a valid hostname such as www.yourfactory.com.',
    errIdentity: 'Confirm identity and domain ownership before generating verification records.',
    errDuplicate: 'This domain is already in your list.',
    listHeading: 'Registered Custom Domains',
    listEmpty: 'No custom domain bound yet. Your site remains accessible over HTTPS via the platform subdomain.',
    statusPendingTxt: 'Pending TXT verification',
    txtHostLabel: 'TXT host',
    txtValueLabel: 'TXT value',
    cnameLabel: 'CNAME target',
    caaNote: 'CAA note: If your DNS zone has CAA records, allow letsencrypt.org and pki.goog for automated TLS issuance.',
    checkTxtBtn: 'Check TXT / CAA',
    unbindBtn: 'Unbind domain',
    checkPendingNotice:
      'TXT / CAA verification request logged. Live Cloudflare DNS probing and TLS issuance are not yet connected in this environment (B-006); status remains Pending TXT verification.',
    eventsHeading: 'Domain Health & DNS Event Log',
    eventsEmpty: 'No DNS or TLS events recorded yet.',
    unbindDialogTitle: 'Confirm Domain Unbind (OX14)',
    unbindDialogDesc: 'Unbinding stops routing traffic for this hostname to your storefront. Type the exact hostname to confirm:',
    unbindConfirmInputLabel: 'Type hostname to confirm unbind',
    unbindConfirmMismatch: 'Entered hostname does not match the domain being unbound.',
    unbindConfirmAction: 'Confirm Unbind',
    cancel: 'Cancel',
    eventBind: 'Generated TXT/CNAME verification records; awaiting DNS propagation.',
    eventTxtCheck: 'TXT/CAA check requested; live Cloudflare probe pending connection (B-006).',
    eventUnbind: 'Removed domain binding record from workbench.',
  },
} as const

export function SiteDomainsWorkbench({ locale }: { locale: string }) {
  const c = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [hostInput, setHostInput] = useState('')
  const [identityConfirmed, setIdentityConfirmed] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [statusNotice, setStatusNotice] = useState<string | null>(null)
  const [domains, setDomains] = useState<CustomDomainItem[]>([])
  const [events, setEvents] = useState<DomainHealthEvent[]>([])

  const [unbindTarget, setUnbindTarget] = useState<string | null>(null)
  const [unbindConfirmText, setUnbindConfirmText] = useState('')
  const [unbindError, setUnbindError] = useState<string | null>(null)

  const hostInputId = useId()
  const identityId = useId()
  const unbindInputId = useId()
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const dlg = dialogRef.current
    if (!dlg) return
    if (unbindTarget) {
      if (!dlg.open && typeof dlg.showModal === 'function') dlg.showModal()
    } else if (dlg.open) {
      dlg.close()
      lastTriggerRef.current?.focus()
    }
  }, [unbindTarget])

  const appendEvent = (hostname: string, kind: DomainHealthEvent['kind'], level: DomainHealthEvent['level'], summary: string) => {
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    setEvents((prev) => [{ id: `${Date.now()}-${prev.length}`, hostname, kind, level, summary, at: now }, ...prev].slice(0, 20))
  }

  const handleBind = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setStatusNotice(null)
    const result = validateCustomDomainHostname(hostInput)
    if (!result.ok) {
      const msgMap = {
        empty: c.errEmpty,
        ip_not_allowed: c.errIp,
        reserved_suffix: c.errReserved,
        invalid_format: c.errFormat,
      } as const
      setFormError(msgMap[result.reasonCode])
      return
    }
    if (!identityConfirmed) {
      setFormError(c.errIdentity)
      return
    }
    if (domains.some((d) => d.hostname === result.hostname)) {
      setFormError(c.errDuplicate)
      return
    }
    setFormError(null)
    const nextItem: CustomDomainItem = {
      hostname: result.hostname,
      txtRecordName: result.txtRecordName,
      txtRecordValue: result.txtRecordValue,
      cnameTarget: result.cnameTarget,
      status: 'pending_txt',
      identityConfirmed: true,
      createdAt: new Date().toISOString().slice(0, 10),
    }
    setDomains((prev) => [nextItem, ...prev])
    appendEvent(result.hostname, 'bind', 'info', c.eventBind)
    setHostInput('')
  }

  const handleCheckTxtCaa = (hostname: string) => {
    setStatusNotice(c.checkPendingNotice)
    appendEvent(hostname, 'txt_check', 'warn', c.eventTxtCheck)
  }

  const openUnbindDialog = (hostname: string, trigger: HTMLButtonElement) => {
    lastTriggerRef.current = trigger
    setUnbindConfirmText('')
    setUnbindError(null)
    setUnbindTarget(hostname)
  }

  const handleConfirmUnbind = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!unbindTarget) return
    if (unbindConfirmText.trim().toLowerCase() !== unbindTarget) {
      setUnbindError(c.unbindConfirmMismatch)
      return
    }
    const removed = unbindTarget
    setDomains((prev) => prev.filter((d) => d.hostname !== removed))
    appendEvent(removed, 'unbind', 'warn', c.eventUnbind)
    setUnbindTarget(null)
  }

  return (
    <div className="space-y-6">
      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="space-y-1">
          <h2 className="type-h2 text-ink">{c.bindHeading}</h2>
          <p className="text-sm text-ink-muted">{c.bindDesc}</p>
        </div>

        {formError ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
            {formError}
          </p>
        ) : null}

        {statusNotice ? (
          <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-3 py-2 text-xs text-info">
            {statusNotice}
          </p>
        ) : null}

        <form onSubmit={handleBind} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <label htmlFor={hostInputId} className="block text-sm font-medium text-ink">
              {c.hostLabel}
            </label>
            <input
              id={hostInputId}
              name="hostname"
              type="text"
              value={hostInput}
              onChange={(e) => setHostInput(e.target.value)}
              placeholder={c.hostPlaceholder}
              className="w-full min-h-11 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
            />
          </div>

          <label htmlFor={identityId} className="flex min-h-11 cursor-pointer items-start gap-2.5 text-sm text-ink">
            <input
              id={identityId}
              type="checkbox"
              checked={identityConfirmed}
              onChange={(e) => setIdentityConfirmed(e.target.checked)}
              className="mt-1 size-4 shrink-0 accent-brand"
            />
            <span>{c.identityCheck}</span>
          </label>

          <Button type="submit" className="min-h-11">
            {c.bindSubmit}
          </Button>
        </form>
      </section>

      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <h2 className="type-h2 text-ink">{c.listHeading}</h2>
        {domains.length === 0 ? (
          <p className="text-sm text-ink-muted">{c.listEmpty}</p>
        ) : (
          <ul className="space-y-4">
            {domains.map((item) => (
              <li key={item.hostname} className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-ink">{item.hostname}</span>
                    <span className="rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">{c.statusPendingTxt}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="outline" className="min-h-11" onClick={() => handleCheckTxtCaa(item.hostname)}>
                      {c.checkTxtBtn}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 border-danger/40 text-danger hover:bg-danger/10"
                      onClick={(e) => openUnbindDialog(item.hostname, e.currentTarget)}
                    >
                      {c.unbindBtn}
                    </Button>
                  </div>
                </div>

                <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                  <div className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                    <dt className="text-ink-muted">{c.txtHostLabel}</dt>
                    <dd className="mt-1 break-all font-mono text-ink">{item.txtRecordName}</dd>
                  </div>
                  <div className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                    <dt className="text-ink-muted">{c.txtValueLabel}</dt>
                    <dd className="mt-1 break-all font-mono text-ink">{item.txtRecordValue}</dd>
                  </div>
                  <div className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                    <dt className="text-ink-muted">{c.cnameLabel}</dt>
                    <dd className="mt-1 break-all font-mono text-ink">{item.cnameTarget}</dd>
                  </div>
                </dl>

                <p className="text-xs text-ink-muted">{c.caaNote}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <h2 className="type-h2 text-ink">{c.eventsHeading}</h2>
        {events.length === 0 ? (
          <p className="text-sm text-ink-muted">{c.eventsEmpty}</p>
        ) : (
          <ul className="space-y-2">
            {events.map((ev) => (
              <li key={ev.id} className="flex flex-wrap items-baseline justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs">
                <div>
                  <span className="font-mono font-semibold text-ink">{ev.hostname}</span>
                  <span className="ml-2 text-ink-muted">{ev.summary}</span>
                </div>
                <time className="font-mono text-ink-subtle">{ev.at} UTC</time>
              </li>
            ))}
          </ul>
        )}
      </section>

      <dialog
        ref={dialogRef}
        onCancel={(e) => {
          e.preventDefault()
          setUnbindTarget(null)
        }}
        className="w-full max-w-md rounded-[var(--radius-card)] border border-line bg-surface p-5 text-ink shadow-xl backdrop:bg-black/40"
      >
        <form onSubmit={handleConfirmUnbind} className="space-y-4">
          <h3 className="text-base font-semibold text-ink">{c.unbindDialogTitle}</h3>
          <p className="text-sm text-ink-muted">
            {c.unbindDialogDesc} <code className="font-mono font-semibold text-ink">{unbindTarget ?? ''}</code>
          </p>
          {unbindError ? (
            <p role="alert" className="text-xs text-danger">
              {unbindError}
            </p>
          ) : null}
          <div className="space-y-1.5">
            <label htmlFor={unbindInputId} className="block text-sm font-medium text-ink">
              {c.unbindConfirmInputLabel}
            </label>
            <input
              id={unbindInputId}
              type="text"
              value={unbindConfirmText}
              onChange={(e) => setUnbindConfirmText(e.target.value)}
              className="w-full min-h-11 rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono text-sm text-ink"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setUnbindTarget(null)}>
              {c.cancel}
            </Button>
            <Button type="submit" className="min-h-11 bg-danger text-white hover:opacity-90">
              {c.unbindConfirmAction}
            </Button>
          </div>
        </form>
      </dialog>
    </div>
  )
}
