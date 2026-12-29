'use client'

// 人工制裁筛查：逐个主体记录员工手工核对的结果；齐了之后带风险等级提交通过判定，由另一位员工确认。

import { type FormEvent, useId, useRef, useState } from 'react'
import type { KybScreeningView } from '@/server/ops-kyb-manual-screening'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'

const COPY = {
  en: {
    title: 'Sanctions screening by hand',
    accessIntro:
      'The registration certificate and the owner and controller names are restricted. One staff member asks to open them, a different one approves. The approval lasts seven days.',
    documents: 'Uploaded documents. Open the registration certificate and check it before deciding; each opening is logged.',
    download: 'Download',
    docTypes: {
      REGISTRATION_CERT: 'Certified business registration extract',
      LEGAL_REP_ID: "Legal representative's ID",
      OWNER_ID: "Owner or controller's ID",
      ADDRESS_PROOF: 'Operating address utility or lease statement within last 3 months',
      OWNERSHIP_PROOF: 'Signed ultimate beneficial owner declaration',
      OTHER: 'Authorized signatory appointment letter or other document',
    } as Record<string, string>,
    accessReason: 'Why the details are needed (4-2000 characters)',
    request: 'Request access',
    waiting: 'Waiting for a different staff member to approve this request. Reload to check.',
    approveNote: 'Why you approve (4-2000 characters)',
    approve: 'Approve access',
    intro: 'No screening provider is connected. Check each name against the lists yourself and record what you found. A record cannot be edited afterwards.',
    unassessed: 'not assessed yet',
    company: 'Company',
    owner: 'Beneficial owner or controller',
    noOwner: 'No beneficial owner or controller is on file. This case cannot be approved; request more information.',
    lists: 'Lists you checked (both US OFAC lists are required)',
    date: 'Date checked',
    result: 'Result',
    choose: 'Choose a result',
    results: { CLEAR: 'No match', POTENTIAL_MATCH: 'Possible match', FALSE_POSITIVE: 'False positive', TRUE_MATCH: 'Confirmed match', PENDING: 'Pending' },
    note: 'What you compared (4-2000 characters)',
    record: 'Record this check',
    by: 'checked by hand by',
    providerBy: 'provider record',
    blocked: 'A possible match is recorded. This case cannot be approved.',
    high: 'This case is high risk. It cannot be approved without a screening provider.',
    propose: 'Propose approval',
    level: 'Risk level',
    chooseLevel: 'Choose a level',
    levels: { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High (cannot be approved)' },
    reason: 'Reason for the level and the approval (4-2000 characters)',
    submit: 'Send for second-person approval',
    saving: 'Saving…',
    invalid: 'Not saved. Tick both US lists and fill every field.',
    refused: 'Refused. A high risk level cannot be approved.',
    conflict: 'The case changed in the meantime. Reload the page.',
    failed: 'Not saved. Try again.',
  },
  'zh-CN': {
    title: '人工制裁筛查',
    accessIntro: '登记证明与受益人、控制人姓名属受限资料：一位员工提出查看申请，由另一位员工批准，批准有效期七天。',
    documents: '商户上传的文件。作出判定前请打开登记证明核对；每次打开都会记录。',
    download: '下载',
    docTypes: {
      REGISTRATION_CERT: '最新企业注册登记证明核验件',
      LEGAL_REP_ID: '法定代表人证件',
      OWNER_ID: '受益人或控制人证件',
      ADDRESS_PROOF: '近三个月实际经营场所水电或物业账单',
      OWNERSHIP_PROOF: '最终受益所有人签章穿透声明',
      OTHER: '授权签署人授权委托书或其他文件',
    } as Record<string, string>,
    accessReason: '为什么需要查看（4 到 2000 字）',
    request: '申请查看',
    waiting: '等待另一位员工批准，刷新页面查看。',
    approveNote: '批准理由（4 到 2000 字）',
    approve: '批准查看',
    intro: '尚未接入筛查服务商。请亲自把每个名称对照名单核对并记录结果，记录提交后不能修改。',
    unassessed: '尚未评定',
    company: '公司',
    owner: '受益所有人或实际控制人',
    noOwner: '没有登记受益所有人或实际控制人，这件不能通过；请要求补充材料。',
    lists: '已核对的名单（两份美国 OFAC 名单必查）',
    date: '核对日期',
    result: '结果',
    choose: '请选择结果',
    results: { CLEAR: '无命中', POTENTIAL_MATCH: '疑似命中', FALSE_POSITIVE: '已排除误报', TRUE_MATCH: '确认命中', PENDING: '待返回' },
    note: '核对说明（4 到 2000 字）',
    record: '记录本次核对',
    by: '人工核对人',
    providerBy: '服务商记录',
    blocked: '已记录疑似命中，这件不能通过。',
    high: '这件是高风险，没有接入筛查服务商前不能通过。',
    propose: '提交通过判定',
    level: '风险等级',
    chooseLevel: '请选择等级',
    levels: { LOW: '低', MEDIUM: '中', HIGH: '高（不能通过）' },
    reason: '定级与通过的理由（4 到 2000 字）',
    submit: '提交第二人复核',
    saving: '正在保存……',
    invalid: '没有保存。请勾选两份美国名单并填完每一项。',
    refused: '已拒绝。高风险不能通过。',
    conflict: '案件状态已变化，请刷新页面。',
    failed: '没有保存，请重试。',
  },
}

const FIELD = 'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink'
const BUTTON =
  'ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong'

export function KybManualScreening({
  locale,
  view,
  version,
  lists,
  required,
  awaitingSecond,
}: {
  readonly locale: string
  readonly view: KybScreeningView
  readonly version: number
  readonly lists: Readonly<Record<string, string>>
  readonly required: readonly string[]
  readonly awaitingSecond: boolean
}) {
  const c = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const titleId = useId()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const key = useRef('')
  const open = view.status === 'IN_REVIEW'

  const post = async (path: string, body: unknown, invalid: string) => {
    setBusy(true)
    setNotice(c.saving)
    try {
      const res = await fetch(`/api/ops/kyb/cases/${view.caseId}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (res.ok) return window.location.reload()
      setNotice(res.status === 400 ? invalid : res.status === 409 ? c.conflict : res.status === 412 ? c.refused : c.failed)
    } catch {
      setNotice(c.failed)
    }
    setBusy(false)
  }

  const access = (op: 'request' | 'approve') => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void post('access', { op, reason: new FormData(event.currentTarget).get('reason') }, c.failed)
  }

  const record = (subject: string) => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void post(
      'screening',
      { subject, lists: form.getAll('lists'), checkedOn: form.get('checkedOn'), result: form.get('result'), note: form.get('note') },
      c.invalid,
    )
  }

  const propose = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    key.current ||= crypto.randomUUID()
    void post(
      'decision',
      {
        expectedVersion: version,
        decision: 'APPROVED',
        reason: form.get('reason'),
        riskLevel: form.get('riskLevel'),
        idempotencyKey: key.current,
        reviewMode: 'SECOND_PERSON',
      },
      c.failed,
    )
  }

  return (
    <section
      data-kyb-manual-screening=""
      aria-labelledby={titleId}
      className="mb-6 min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 text-sm text-ink shadow-[var(--shadow-card)] [overflow-wrap:anywhere]"
    >
      <h2 id={titleId} className="type-h2">
        {c.title}
      </h2>
      {open ? <p className="text-ink-muted">{c.intro}</p> : null}
      <p data-kyb-screening-risk="" className="font-medium">
        {c.level}: {view.riskLevel ? c.levels[view.riskLevel as keyof typeof c.levels] : c.unassessed}
      </p>
      {open && view.access.state !== 'granted' ? (
        <div data-kyb-view-access={view.access.state} className="space-y-3">
          <p className="text-ink-muted">{c.accessIntro}</p>
          {view.access.state === 'pending' && !view.access.canApprove ? <p className="font-medium">{c.waiting}</p> : null}
          {view.access.state === 'none' || view.access.canApprove ? (
            <form onSubmit={access(view.access.state === 'none' ? 'request' : 'approve')} className="space-y-3">
              <label className="block min-w-0 space-y-1 text-xs font-medium text-ink-muted">
                <span>{view.access.state === 'none' ? c.accessReason : c.approveNote}</span>
                <textarea name="reason" required minLength={4} maxLength={2000} rows={2} className={FIELD} />
              </label>
              <button type="submit" disabled={busy} className={BUTTON}>
                {view.access.state === 'none' ? c.request : c.approve}
              </button>
            </form>
          ) : null}
        </div>
      ) : null}
      {view.documents.length > 0 ? (
        <div data-kyb-documents="" className="space-y-2">
          <p className="text-ink-muted">{c.documents}</p>
          <ul className="space-y-2">
            {view.documents.map((d) => (
              <li key={d.id}>
                <a href={`/api/ops/kyb/cases/${view.caseId}/documents/${d.id}`} download className={BUTTON}>
                  {c.download}: {c.docTypes[d.docType] ?? c.docTypes.OTHER} · {formatOpsMalaysiaDateTime(d.createdAtIso)}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {view.hasOwner || view.access.state !== 'granted' ? null : <p className="font-medium">{c.noOwner}</p>}
      {view.subjects.map((s) => (
        <article
          key={s.key}
          data-screening-subject={s.key === 'COMPANY' ? 'COMPANY' : 'PERSON'}
          className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3"
        >
          <h3 className="font-medium">
            {s.key === 'COMPANY' ? c.company : c.owner}: {s.name}
          </h3>
          {s.record ? (
            <div data-screening-record={s.record.result} className="space-y-1">
              <p className="font-medium">
                {c.results[s.record.result as keyof typeof c.results]} ·{' '}
                {s.record.provider === 'MANUAL' ? `${c.by} ${s.record.staffRef}` : `${c.providerBy} ${s.record.provider}`} · {s.record.checkedOn}
              </p>
              <p>{s.record.lists.map((l) => lists[l] ?? l).join('; ')}</p>
              <p className="whitespace-pre-wrap">{s.record.note}</p>
            </div>
          ) : open ? (
            <form onSubmit={record(s.key)} className="space-y-3">
              <fieldset className="min-w-0 space-y-1">
                <legend className="text-xs font-medium text-ink-muted">{c.lists}</legend>
                {Object.entries(lists).map(([code, label]) => (
                  <label key={code} className="flex min-h-11 items-center gap-2">
                    <input type="checkbox" name="lists" value={code} />
                    <span className="min-w-0">
                      {label}
                      {required.includes(code) ? ' *' : ''}
                    </span>
                  </label>
                ))}
              </fieldset>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block min-w-0 space-y-1 text-xs font-medium text-ink-muted">
                  <span>{c.date}</span>
                  <input type="date" name="checkedOn" required className={FIELD} />
                </label>
                <label className="block min-w-0 space-y-1 text-xs font-medium text-ink-muted">
                  <span>{c.result}</span>
                  <select name="result" required defaultValue="" className={FIELD}>
                    <option value="">{c.choose}</option>
                    <option value="CLEAR">{c.results.CLEAR}</option>
                    <option value="POTENTIAL_MATCH">{c.results.POTENTIAL_MATCH}</option>
                  </select>
                </label>
              </div>
              <label className="block min-w-0 space-y-1 text-xs font-medium text-ink-muted">
                <span>{c.note}</span>
                <textarea name="note" required minLength={4} maxLength={2000} rows={2} className={FIELD} />
              </label>
              <button type="submit" disabled={busy} className={BUTTON}>
                {c.record}
              </button>
            </form>
          ) : null}
        </article>
      ))}
      {view.blocked ? <p className="font-medium">{c.blocked}</p> : null}
      {view.riskLevel === 'HIGH' && open ? <p className="font-medium">{c.high}</p> : null}
      {open && view.manual && view.complete && !view.blocked && view.riskLevel !== 'HIGH' && !awaitingSecond ? (
        <form data-screening-propose="" onSubmit={propose} className="space-y-3 border-t border-line pt-4">
          <h3 className="font-medium">{c.propose}</h3>
          <label className="block min-w-0 space-y-1 text-xs font-medium text-ink-muted">
            <span>{c.level}</span>
            <select name="riskLevel" required defaultValue={view.riskLevel ?? ''} className={FIELD}>
              <option value="">{c.chooseLevel}</option>
              {Object.entries(c.levels).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="block min-w-0 space-y-1 text-xs font-medium text-ink-muted">
            <span>{c.reason}</span>
            <textarea name="reason" required minLength={4} maxLength={2000} rows={2} className={FIELD} />
          </label>
          <button type="submit" disabled={busy} className={BUTTON}>
            {c.submit}
          </button>
        </form>
      ) : null}
      <p role="status" aria-live="polite" className="font-medium">
        {notice}
      </p>
    </section>
  )
}
