'use client'

import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { COMPLIANCE_REGISTRY_ENDPOINT, maskRawUuidsInText, type OpsViewModeState } from './compliance-registry-model'

type Locale = string
type Activity = {
  code: string
  version: number
  name: string
  purpose: string
  legalBasis: string
  dataCategories: string[]
  dataSubjects: string[]
  subprocessorCodes: string[]
  locations: string[]
  effectiveFromIso: string
  effectiveUntilIso: string | null
  createdAtIso: string
}
type DataMap = Activity & {
  retentionDataCategory: string | null
  retentionPeriodText: string | null
  retentionAnchor: string | null
}
type ActivityVersion = Activity & { retentionPolicyId: string | null }
export type LiveComplianceRegistrySnapshot = {
  canWrite: boolean
  activities: ActivityVersion[]
  dataMap: DataMap[]
}

const BASIS = ['CONTRACT', 'LEGITIMATE_INTEREST', 'CONSENT', 'LEGAL_OBLIGATION']
const DATA = ['PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED']
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isString = (value: unknown): value is string => typeof value === 'string'
const isNullableText = (value: unknown): value is string | null => value === null || isString(value)
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString)
const isDate = (value: unknown): value is string => isString(value) && Number.isFinite(Date.parse(value))

// Match the actual O30/O46 API schema. Unknown or unsupported fields are not
// silently coerced into an enum, an invented retention term or a sample row.
function parseActivity(value: unknown): Activity | null {
  if (!isRecord(value)) return null
  const {
    code,
    version,
    name,
    purpose,
    legalBasis,
    dataCategories,
    dataSubjects,
    subprocessorCodes,
    locations,
    effectiveFromIso,
    effectiveUntilIso,
    createdAtIso,
  } = value
  if (
    !isString(code) ||
    !code ||
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    !isString(name) ||
    !name ||
    !isString(purpose) ||
    !isString(legalBasis) ||
    !BASIS.includes(legalBasis) ||
    !isStringList(dataCategories) ||
    !dataCategories.length ||
    dataCategories.some((item) => !DATA.includes(item)) ||
    !isStringList(dataSubjects) ||
    !isStringList(subprocessorCodes) ||
    !isStringList(locations) ||
    !isDate(effectiveFromIso) ||
    !(effectiveUntilIso === null || isDate(effectiveUntilIso)) ||
    !isDate(createdAtIso)
  )
    return null
  return {
    code,
    version,
    name,
    purpose,
    legalBasis,
    dataCategories,
    dataSubjects,
    subprocessorCodes,
    locations,
    effectiveFromIso,
    effectiveUntilIso,
    createdAtIso,
  }
}

export function parseLiveComplianceRegistryPayload(value: unknown): LiveComplianceRegistrySnapshot | null {
  if (!isRecord(value) || typeof value.canWrite !== 'boolean' || !Array.isArray(value.activities) || !Array.isArray(value.dataMap)) return null
  const activities: ActivityVersion[] = []
  for (const item of value.activities) {
    const activity = parseActivity(item)
    if (!activity || !isRecord(item) || !isNullableText(item.retentionPolicyId)) return null
    activities.push({ ...activity, retentionPolicyId: item.retentionPolicyId })
  }
  const dataMap: DataMap[] = []
  for (const item of value.dataMap) {
    const activity = parseActivity(item)
    if (
      !activity ||
      !isRecord(item) ||
      !isNullableText(item.retentionDataCategory) ||
      !isNullableText(item.retentionPeriodText) ||
      !isNullableText(item.retentionAnchor)
    )
      return null
    dataMap.push({
      ...activity,
      retentionDataCategory: item.retentionDataCategory,
      retentionPeriodText: item.retentionPeriodText,
      retentionAnchor: item.retentionAnchor,
    })
  }
  return { canWrite: value.canWrite, activities, dataMap }
}

const wording = (locale: Locale) =>
  locale === 'en'
    ? {
        dataMap: 'Persisted data map (currently effective)',
        history: 'Processing activity version history',
        code: 'Activity / version',
        purpose: 'Purpose',
        basis: 'Legal basis',
        locations: 'Countries',
        categories: 'Data categories',
        subjects: 'Data subjects',
        processors: 'Subprocessor codes',
        retention: 'Retention policy',
        effective: 'Effective window',
        recorded: 'Not recorded',
        none: 'None recorded',
        empty: 'No persisted processing activities',
        noMap: 'No currently effective data map records',
        other:
          'Not connected: subprocessor notices, tax configuration, policy versions, compliance contacts and audit history. These are not returned by this endpoint.',
        loading: 'Loading persisted registry…',
        error: 'Registry read failed; no data was substituted.',
        forbidden: 'Authorized Ops access required.',
        retry: 'Reload',
        search: 'Search persisted activity',
        country: 'Storage country code',
        all: 'All',
        append: 'Append processing activity version',
        name: 'Activity name',
        reason: 'Audit reason',
        start: 'Effective from (ISO timestamp)',
        until: 'Effective until (optional ISO timestamp)',
        retentionId: 'Retention policy inherited from selected persisted version',
        save: 'Save version to database',
        saving: 'Saving…',
        success: 'Persisted version read back successfully.',
        failed: 'Save failed; no successful readback confirmed.',
        readbackFailed: 'Write response received, but persisted readback could not be confirmed.',
        unknownProcessors: 'Save refused. Unknown subprocessor codes:',
        tooEarly: 'Save refused. A new version cannot start before the previous one, which starts at',
        comma: 'Comma-separated values',
        readOnly: 'Read-only for this staff role.',
        select: 'Load persisted version',
      }
    : {
        dataMap: '真实数据地图（当前有效）',
        history: '处理活动历史版本',
        code: '活动 / 版本',
        purpose: '处理用途',
        basis: '合法依据',
        locations: '存放国家',
        categories: '数据分类',
        subjects: '数据主体',
        processors: '子处理方代码',
        retention: '保留期限策略',
        effective: '生效窗口',
        recorded: '未登记',
        none: '无登记',
        empty: '暂无已持久化的处理活动',
        noMap: '暂无当前有效数据地图',
        other: '未接入：子处理方公告、税务配置、条款版本、合规联系方式及审计历史。当前接口未返回这些数据。',
        loading: '正在读取真实登记数据…',
        error: '登记数据读取失败，未替换为样例数据。',
        forbidden: '需要已授权运营员工会话。',
        retry: '重新加载',
        search: '检索已登记活动',
        country: '存放国家代码',
        all: '全部',
        append: '追加处理活动版本',
        name: '处理活动名称',
        reason: '审计原因',
        start: '生效时间（ISO 时间戳）',
        until: '失效时间（可选 ISO 时间戳）',
        retentionId: '沿用已选持久化版本的保留期限策略',
        save: '写入数据版本',
        saving: '写入中…',
        success: '已读取回写入的真实版本。',
        failed: '保存失败，未确认真实回读。',
        readbackFailed: '收到写入响应，但无法确认持久化回读。',
        unknownProcessors: '保存被拒绝。未登记的子处理方代码：',
        tooEarly: '保存被拒绝。新版本的生效时间不能早于上一版本，上一版本生效于',
        comma: '逗号分隔',
        readOnly: '当前员工角色只读。',
        select: '载入已登记版本',
      }

const safe = (value: string) => maskRawUuidsInText(value, 'MAP')

function matching(activity: Activity, query: string, country: string) {
  return (
    (!country || activity.locations.includes(country)) &&
    (!query || [activity.code, activity.name, activity.purpose, ...activity.subprocessorCodes].some((text) => text.toLowerCase().includes(query.toLowerCase())))
  )
}

export function LiveComplianceRegistryReadback({
  snapshot,
  locale,
  query = '',
  country = '',
}: {
  snapshot: LiveComplianceRegistrySnapshot
  locale: Locale
  query?: string
  country?: string
}) {
  const c = wording(locale)
  const map = snapshot.dataMap.filter((x) => matching(x, query, country))
  const versions = snapshot.activities.filter((x) => matching(x, query, country))
  const list = (values: string[]) => (values.length ? safe(values.join(', ')) : c.none)
  return (
    <section data-compliance-registry-state={map.length || versions.length ? 'ready' : 'empty'} className="space-y-5">
      <section className="space-y-3 rounded border border-line bg-surface p-4">
        <h2 className="type-h2">{c.dataMap}</h2>
        {map.length === 0 ? (
          <p>{c.noMap}</p>
        ) : (
          map.map((item) => (
            <article key={item.code + ':' + item.version} className="space-y-2 rounded border border-line p-3">
              <h3 className="type-h3">
                {safe(item.name)} · {safe(item.code)} v{item.version}
              </h3>
              <dl className="grid gap-2 sm:grid-cols-2">
                <div>
                  <dt>{c.purpose}</dt>
                  <dd>{safe(item.purpose)}</dd>
                </div>
                <div>
                  <dt>{c.basis}</dt>
                  <dd>{item.legalBasis}</dd>
                </div>
                <div>
                  <dt>{c.locations}</dt>
                  <dd>{list(item.locations)}</dd>
                </div>
                <div>
                  <dt>{c.categories}</dt>
                  <dd>{list(item.dataCategories)}</dd>
                </div>
                <div>
                  <dt>{c.subjects}</dt>
                  <dd>{list(item.dataSubjects)}</dd>
                </div>
                <div>
                  <dt>{c.processors}</dt>
                  <dd>{list(item.subprocessorCodes)}</dd>
                </div>
                <div>
                  <dt>{c.retention}</dt>
                  <dd>{[item.retentionDataCategory, item.retentionPeriodText, item.retentionAnchor].filter(isString).map(safe).join(' · ') || c.recorded}</dd>
                </div>
                <div>
                  <dt>{c.effective}</dt>
                  <dd>
                    {item.effectiveFromIso} → {item.effectiveUntilIso ?? c.recorded}
                  </dd>
                </div>
              </dl>
            </article>
          ))
        )}
      </section>
      <section className="space-y-3 rounded border border-line bg-surface p-4">
        <h2 className="type-h2">{c.history}</h2>
        {versions.length === 0 ? (
          <p>{c.empty}</p>
        ) : (
          <ul className="space-y-2">
            {versions.map((item) => (
              <li key={item.code + ':' + item.version}>
                {safe(item.name)} · {safe(item.code)} v{item.version} · {safe(item.purpose)} · {item.effectiveFromIso}
              </li>
            ))}
          </ul>
        )}
      </section>
      <p role="note" className="rounded border border-line p-3 text-ink-muted">
        {c.other}
      </p>
    </section>
  )
}

type Draft = {
  code: string
  name: string
  purpose: string
  legalBasis: string
  dataCategories: string
  dataSubjects: string
  subprocessorCodes: string
  locations: string
  retentionPolicyId: string
  effectiveFromIso: string
  effectiveUntilIso: string
  reason: string
}
const emptyDraft: Draft = {
  code: '',
  name: '',
  purpose: '',
  legalBasis: '',
  dataCategories: '',
  dataSubjects: '',
  subprocessorCodes: '',
  locations: '',
  retentionPolicyId: '',
  effectiveFromIso: '',
  effectiveUntilIso: '',
  reason: '',
}
const csv = (value: string) =>
  value
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
type State = 'loading' | 'error' | 'forbidden' | 'ready' | 'empty'

export function LiveComplianceRegistryWorkbench({
  locale,
  viewState,
  initialFilters,
}: {
  locale: Locale
  viewState?: OpsViewModeState | null
  initialFilters?: { jurisdiction?: string; keyword?: string }
}) {
  const c = wording(locale)
  const [snapshot, setSnapshot] = useState<LiveComplianceRegistrySnapshot | null>(null)
  const [state, setState] = useState<State>('loading')
  const [query, setQuery] = useState(initialFilters?.keyword ?? '')
  const [country, setCountry] = useState(initialFilters?.jurisdiction === 'ALL' ? '' : (initialFilters?.jurisdiction ?? ''))
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const attempt = useRef<{ payload: string; key: string } | null>(null)
  const busy = useRef(false)

  const load = useCallback(async () => {
    setState('loading')
    try {
      const resp = await fetch(COMPLIANCE_REGISTRY_ENDPOINT, { method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store' })
      if (!resp.ok) {
        setSnapshot(null)
        setState(resp.status === 401 || resp.status === 403 ? 'forbidden' : 'error')
        return null
      }
      const parsed = parseLiveComplianceRegistryPayload(await resp.json())
      if (!parsed) {
        setSnapshot(null)
        setState('error')
        return null
      }
      setSnapshot(parsed)
      setState('ready')
      return parsed
    } catch {
      setSnapshot(null)
      setState('error')
      return null
    }
  }, [])
  useEffect(() => {
    if (!viewState) void load()
  }, [load, viewState])
  const patch = (key: keyof Draft, value: string) => setDraft((previous) => ({ ...previous, [key]: value }))
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy.current || !snapshot?.canWrite) return
    busy.current = true
    setSaving(true)
    setNotice('')
    try {
      const payload = {
        ...draft,
        dataCategories: csv(draft.dataCategories),
        dataSubjects: csv(draft.dataSubjects),
        subprocessorCodes: csv(draft.subprocessorCodes),
        locations: csv(draft.locations),
        retentionPolicyId: draft.retentionPolicyId.trim() || null,
        effectiveUntilIso: draft.effectiveUntilIso.trim() || null,
      }
      const serialized = JSON.stringify(payload)
      if (attempt.current?.payload !== serialized) attempt.current = { payload: serialized, key: crypto.randomUUID() }
      const resp = await fetch(COMPLIANCE_REGISTRY_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, idempotencyKey: attempt.current.key }),
      })
      if (!resp.ok) {
        const refusal: unknown = await resp.json().catch(() => null)
        const unknownCodes = isRecord(refusal) && isStringList(refusal.unknownCodes) ? refusal.unknownCodes : []
        const previousStart = isRecord(refusal) && isString(refusal.previousEffectiveFromIso) ? refusal.previousEffectiveFromIso : ''
        setNotice(unknownCodes.length ? `${c.unknownProcessors} ${unknownCodes.join(', ')}` : previousStart ? `${c.tooEarly} ${previousStart}` : c.failed)
        return
      }
      const receipt: unknown = await resp.json()
      const written = isRecord(receipt) ? parseActivity(receipt.activity) : null
      const readback = await load()
      if (
        !written ||
        !readback?.activities.some(
          (row) =>
            row.code === written.code &&
            row.version === written.version &&
            row.name === written.name &&
            row.purpose === written.purpose &&
            row.legalBasis === written.legalBasis &&
            JSON.stringify(row.locations) === JSON.stringify(written.locations) &&
            JSON.stringify(row.dataCategories) === JSON.stringify(written.dataCategories) &&
            JSON.stringify(row.dataSubjects) === JSON.stringify(written.dataSubjects) &&
            JSON.stringify(row.subprocessorCodes) === JSON.stringify(written.subprocessorCodes) &&
            row.effectiveFromIso === written.effectiveFromIso &&
            row.effectiveUntilIso === written.effectiveUntilIso,
        )
      ) {
        setNotice(c.readbackFailed)
        return
      }
      attempt.current = null
      setDraft(emptyDraft)
      setNotice(c.success)
    } catch {
      setNotice(c.failed)
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  const effective = viewState ?? state
  if (effective !== 'ready' || !snapshot)
    return (
      <section
        data-compliance-registry-state={effective}
        className="space-y-3 rounded border border-line bg-surface p-4"
        role={effective === 'error' ? 'alert' : undefined}
      >
        <p>{effective === 'loading' ? c.loading : effective === 'forbidden' ? c.forbidden : effective === 'empty' ? c.empty : c.error}</p>
        {effective === 'error' && (
          <button type="button" onClick={() => void load()}>
            {c.retry}
          </button>
        )}
        {notice && <p role="status">{notice}</p>}
      </section>
    )
  const fields: { key: keyof Draft; label: string; required?: boolean }[] = [
    { key: 'code', label: c.code, required: true },
    { key: 'name', label: c.name, required: true },
    { key: 'purpose', label: c.purpose, required: true },
    { key: 'dataSubjects', label: c.subjects + ' (' + c.comma + ')', required: true },
    { key: 'subprocessorCodes', label: c.processors + ' (' + c.comma + ')' },
    { key: 'locations', label: c.locations + ' (' + c.comma + ')' },
    { key: 'effectiveFromIso', label: c.start, required: true },
    { key: 'effectiveUntilIso', label: c.until },
    { key: 'reason', label: c.reason, required: true },
  ]
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-3">
        <label>
          {c.search}
          <input className="border border-line p-2" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <label>
          {c.country}
          <input className="border border-line p-2" value={country} onChange={(e) => setCountry(e.target.value.toUpperCase())} />
        </label>
        <button type="button" onClick={() => void load()}>
          {c.retry}
        </button>
      </div>
      <LiveComplianceRegistryReadback snapshot={snapshot} locale={locale} query={query.trim()} country={country.trim()} />
      {snapshot.canWrite ? (
        <form onSubmit={save} className="space-y-3 rounded border border-line bg-surface p-4">
          <h2 className="type-h2">{c.append}</h2>
          {draft.retentionPolicyId && <p>{c.retentionId}</p>}
          <label>
            {c.select}
            <select
              name="sourceVersion"
              defaultValue=""
              onChange={(e) => {
                const row = snapshot.activities.find((item) => item.code + ':' + item.version === e.target.value)
                if (!row) return
                setDraft({
                  code: row.code,
                  name: row.name,
                  purpose: row.purpose,
                  legalBasis: row.legalBasis,
                  dataCategories: row.dataCategories.join(', '),
                  dataSubjects: row.dataSubjects.join(', '),
                  subprocessorCodes: row.subprocessorCodes.join(', '),
                  locations: row.locations.join(', '),
                  retentionPolicyId: row.retentionPolicyId ?? '',
                  effectiveFromIso: row.effectiveFromIso,
                  effectiveUntilIso: row.effectiveUntilIso ?? '',
                  reason: '',
                })
              }}
            >
              <option value="">{c.select}</option>
              {snapshot.activities.map((row) => (
                <option key={row.code + ':' + row.version} value={row.code + ':' + row.version}>
                  {safe(row.name)} v{row.version}
                </option>
              ))}
            </select>
          </label>
          <label>
            {c.basis}
            <select required value={draft.legalBasis} onChange={(e) => patch('legalBasis', e.target.value)}>
              <option value="">{c.basis}</option>
              {BASIS.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              {c.categories}
              <select
                multiple
                required
                name="dataCategories"
                size={DATA.length}
                className="border border-line p-2"
                value={csv(draft.dataCategories)}
                onChange={(e) =>
                  patch(
                    'dataCategories',
                    Array.from(e.target.options)
                      .filter((option) => option.selected)
                      .map((option) => option.value)
                      .join(', '),
                  )
                }
              >
                {DATA.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            {fields.map((field) => (
              <label key={field.key} className="flex flex-col gap-1">
                {field.label}
                <input
                  className="border border-line p-2"
                  name={field.key}
                  required={field.required}
                  value={draft[field.key]}
                  onChange={(e) => patch(field.key, e.target.value)}
                />
              </label>
            ))}
          </div>
          <button type="submit" disabled={saving} className="rounded border border-line px-3 py-2">
            {saving ? c.saving : c.save}
          </button>
        </form>
      ) : (
        <p>{c.readOnly}</p>
      )}
      {notice && <p role="status">{notice}</p>}
    </div>
  )
}
