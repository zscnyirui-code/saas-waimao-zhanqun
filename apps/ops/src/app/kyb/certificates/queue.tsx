'use client'

import { useRouter } from 'next/navigation'
import { useId, useState } from 'react'
import { postOpsJson } from '@/components/ops-post'
import type { OpsCertificateCheck } from '@/server/ops-certificate-checks'
import { schemeTitle } from '../../../../../admin/src/lib/certificate-words'

const COPY = {
  en: {
    empty: 'No certificate is waiting for a check.',
    number: 'Number',
    standard: 'Standard',
    issuer: 'Issuer',
    holder: 'Holder',
    own: 'the merchant itself',
    other: 'another company',
    models: 'Models',
    validity: 'Valid',
    file: 'Open certificate file',
    letter: 'Open authorization letter',
    show: 'Show the file here',
    showLetter: 'Show the letter here',
    hide: 'Hide',
    view: 'View certificate in a new tab',
    viewLetter: 'View letter in a new tab',
    noFile: 'No file that passed the virus scan: it cannot be marked checked.',
    noLetter: 'The authorization letter has not passed the virus scan: it cannot be marked checked.',
    wording: 'As the certificates page will word it',
    facts: 'What passing this lets the website say',
    company: 'Company',
    reason: 'Reason for refusing (the merchant reads it)',
    markChecked: 'Mark checked',
    refuse: 'Refuse',
    failed: 'Not recorded. The merchant may have changed it, or a reason is missing; the list has been read again.',
    ended: 'This certificate has already ended, so it cannot be marked checked. Refuse it and ask for the renewed one.',
  },
  'zh-CN': {
    empty: '没有等待核对的证书。',
    number: '编号',
    standard: '标准',
    issuer: '发证机构',
    holder: '持证人',
    own: '商户本公司',
    other: '其他公司',
    models: '适用型号',
    validity: '有效期',
    file: '打开证书文件',
    letter: '打开授权书',
    show: '在此显示文件',
    showLetter: '在此显示授权书',
    hide: '收起',
    view: '在新标签页查看证书',
    viewLetter: '在新标签页查看授权书',
    noFile: '没有通过病毒扫描的文件，不能标为核对通过。',
    noLetter: '授权书没有通过病毒扫描，不能标为核对通过。',
    wording: '证书页面将这样表述',
    facts: '核对通过后网站可以展示的内容',
    company: '公司',
    reason: '拒绝原因（商户会看到）',
    markChecked: '核对通过',
    refuse: '拒绝',
    failed: '没有记下。可能商户改过内容，或缺少原因；列表已重新读取。',
    ended: '这张证书已到期，不能标为核对通过。请拒绝，并让商户提交续期后的证书。',
  },
}

const BUTTON = 'min-h-11 rounded-[var(--radius-control)] border px-3.5 text-sm font-medium'

/** A photo is shown beside the details once asked for (every look is audited); the page's policy frames no PDF. */
function Preview({ src, name, showLabel, viewLabel, hideLabel }: { src: string; name: string; showLabel: string; viewLabel: string; hideLabel: string }) {
  const [open, setOpen] = useState(false)
  if (!/\.(?:png|jpe?g|webp)$/i.test(name)) {
    return (
      <a className="inline-flex min-h-11 items-center text-brand underline" href={src} target="_blank" rel="noopener">
        {viewLabel}
      </a>
    )
  }
  return (
    <>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`${BUTTON} border-line text-ink`}>
        {open ? hideLabel : showLabel}
      </button>
      {open ? (
        // biome-ignore lint/performance/noImgElement: a private file behind the staff session, not an asset to optimise
        <img src={src} alt={name} className="max-h-[70vh] w-full basis-full object-contain" />
      ) : null}
    </>
  )
}

function Item({ item, copy, locale }: { item: OpsCertificateCheck; copy: (typeof COPY)['en']; locale: 'en' | 'zh-CN' }) {
  const router = useRouter()
  const reasonId = useId()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function decide(decision: 'PASS' | 'REFUSE') {
    setBusy(true)
    const result = await postOpsJson('/api/ops/certificate-checks', { ref: item.ref, version: item.version, decision, reason })
    setFailed(!result.ok)
    setBusy(false)
    router.refresh()
  }
  const href = (which: string) => `/api/ops/certificate-checks/${item.ref}/file?which=${which}`
  const rows: [string, string][] = [
    [copy.number, item.number],
    [copy.standard, item.standard ?? '—'],
    [copy.issuer, item.issuer ?? '—'],
    [copy.holder, `${item.holderName} (${item.holderIsSelf ? copy.own : copy.other})`],
    [copy.models, item.models.join(', ') || '—'],
    [copy.validity, `${item.validFrom ?? '—'} → ${item.validUntil ?? '—'}`],
  ]

  return (
    <li data-certificate-check="" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <h2 className="text-base font-semibold text-ink [overflow-wrap:anywhere]">
        {item.merchant} · {schemeTitle(item.schemeCode)}
      </h2>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_1fr]">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-ink-muted">{label}</dt>
            <dd className="min-w-0 text-ink [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
      {item.publicWording ? (
        <div data-certificate-wording="" className="text-sm">
          <h3 className="text-ink-muted">{copy.wording}</h3>
          <p className="text-ink [overflow-wrap:anywhere]">{item.publicWording[locale]}</p>
        </div>
      ) : null}
      <div data-certificate-facts="" className="text-sm">
        <h3 className="text-ink-muted">{copy.facts}</h3>
        <ul>
          {item.facts.map((fact) => (
            <li key={`${fact.name}:${fact.value}:${fact.product ?? ''}`} className="text-ink [overflow-wrap:anywhere]">
              {fact.name}: {fact.value} ({fact.product ?? copy.company})
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap gap-3 text-sm">
        {item.fileScanned ? (
          <>
            <Preview src={`${href('certificate')}&view=1`} name={item.fileName ?? ''} showLabel={copy.show} viewLabel={copy.view} hideLabel={copy.hide} />
            <a className="inline-flex min-h-11 items-center text-brand underline" href={href('certificate')} download>
              {copy.file}
            </a>
          </>
        ) : (
          <p className="text-danger">{copy.noFile}</p>
        )}
        {item.letterName && !item.letterScanned ? <p className="text-danger">{copy.noLetter}</p> : null}
        {item.letterName && item.letterScanned ? (
          <>
            <Preview
              src={`${href('authorization')}&view=1`}
              name={item.letterName}
              showLabel={copy.showLetter}
              viewLabel={copy.viewLetter}
              hideLabel={copy.hide}
            />
            <a className="inline-flex min-h-11 items-center text-brand underline" href={href('authorization')} download>
              {copy.letter}
            </a>
          </>
        ) : null}
      </div>
      {item.ended ? <p className="text-sm text-danger">{copy.ended}</p> : null}
      <label htmlFor={reasonId} className="block text-sm text-ink">
        {copy.reason}
      </label>
      <textarea
        id={reasonId}
        value={reason}
        maxLength={500}
        rows={2}
        onChange={(e) => setReason(e.target.value)}
        className="w-full rounded-[var(--radius-control)] border border-line bg-surface p-2 text-sm text-ink"
      />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || item.ended || !item.fileScanned || Boolean(item.letterName && !item.letterScanned)}
          onClick={() => void decide('PASS')}
          className={`${BUTTON} border-brand text-brand disabled:opacity-50`}
        >
          {copy.markChecked}
        </button>
        <button
          type="button"
          disabled={busy || reason.trim().length < 4}
          onClick={() => void decide('REFUSE')}
          className={`${BUTTON} border-line text-danger disabled:opacity-50`}
        >
          {copy.refuse}
        </button>
      </div>
      {failed && !item.ended ? (
        <p role="alert" className="text-sm text-danger">
          {copy.failed}
        </p>
      ) : null}
    </li>
  )
}

export function CertificateCheckQueue({ locale, items }: { locale: string; items: readonly OpsCertificateCheck[] }) {
  const lang = locale === 'en' ? 'en' : 'zh-CN'
  const copy = COPY[lang]
  if (items.length === 0) return <p className="text-sm text-ink-muted">{copy.empty}</p>
  return (
    <ul className="max-w-3xl space-y-4">
      {items.map((item) => (
        <Item key={item.ref} item={item} copy={copy} locale={lang} />
      ))}
    </ul>
  )
}
