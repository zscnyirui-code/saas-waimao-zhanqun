'use client'

import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react'
import { postOpsJson } from '@/components/ops-post'
import { OpsModalDialog } from '@/components/workbench/primitives'

const URL_PATH = '/api/ops/wallet-metering/price-lists'
const FEE_TYPES = ['X_POST', 'AGGREGATOR_POST', 'SMS', 'WHATSAPP_MESSAGE'] as const
// The per-use codes a5_execute_metered_usage_charge looks up by name; model prices use the checkbox or the model key
const CHARGED_FEE_CODES = [{ code: 'aggregator_post', en: 'Social aggregator publish', zh: '社媒聚合发布' }] as const

const COPY = {
  en: {
    title: 'Price lists',
    subtitle:
      'Merchants are charged at the published version in effect. Enter supplier list prices in US dollars; the markup is added automatically. Published versions cannot be changed, and a price increase must take effect at least 30 days after publishing.',
    loading: 'Loading price lists…',
    loadFailed: 'Could not load the price lists.',
    retry: 'Retry',
    empty: 'No price list yet. Usage cannot be charged until one is published.',
    none: 'No published version is in effect, so model usage is not charged.',
    newDraft: 'New draft version',
    markup: 'Markup % (20 to 50)',
    note: 'Change note (4-500 characters, published with the list)',
    create: 'Create draft',
    copy: 'Start with a copy of the prices in force',
    confirmTitle: 'Publish this version?',
    confirmBody: 'A published version cannot be edited or withdrawn.',
    noDefaultPrice:
      'No default text model price (platform-text-v1) in this version. Only the models listed can be charged: any other model cannot be called, and merchant pages say no price is published for it.',
    close: 'Close',
    cancel: 'Cancel',
    confirm: 'Publish now',
    allPrices: 'Prices in this version (merchant price, USD)',
    raised: 'Raised',
    removed: 'Removed (no longer priced)',
    nothing: 'None',
    now: 'now',
    version: 'Version',
    DRAFT: 'Draft',
    PUBLISHED: 'Published',
    inEffect: 'In effect',
    effective: 'Effective from (UTC)',
    publishedBy: 'Published by',
    noItems: 'No prices in this version.',
    cost: 'Supplier price (USD)',
    price: 'Merchant price (USD)',
    perMtok: 'per 1M tokens: input / output / cached',
    addModel: 'Add a model price',
    model: 'Registered model',
    noModels: 'No model is registered. A platform administrator registers the configured models on the Model gateway page (/model-gateway).',
    isDefault: 'Default text model (price code platform-text-v1)',
    input: 'Input, USD per 1M tokens',
    output: 'Output, USD per 1M tokens',
    cached: 'Cached input, USD per 1M tokens (optional)',
    addFee: 'Add a per-use fee',
    feeType: 'Fee type',
    feeCode: 'Price code (e.g. aggregator_post, sms:my)',
    unitCost: 'Supplier price per use, USD',
    add: 'Add price',
    remove: 'Remove',
    publish: 'Publish version',
    when: 'Effective from (your local time; empty = now)',
    reason: 'Reason for publishing (4-500 characters)',
    rates: 'Exchange rates',
    ratesHint: 'A wallet in another currency cannot be charged without a rate. A recorded rate cannot be changed.',
    noRates: 'No rate recorded yet.',
    adminPublishes: 'A platform administrator publishes this draft.',
    whoEdits: 'Your role reads this. A platform administrator or Operations edits price lists and exchange rates; a platform administrator publishes.',
    currency: 'Currency',
    rateDate: 'Effective date',
    rate: 'Rate: 1 USD equals',
    source: 'Source of the rate (4-500 characters)',
    record: 'Record rate',
    errors: {
      INVALID_RATE: 'Enter a rate above zero with up to 8 decimals.',
      DUPLICATE_RATE: 'This currency already has a rate for that date.',
      INVALID_PRICE: 'Enter prices as dollar amounts with up to 6 decimals.',
      INVALID_CODE: 'The price code may contain lower-case letters, digits and . _ : / - . Business verification (kyb_check) is free and cannot be priced.',
      INVALID_MARKUP: 'The markup must be between 20% and 50%.',
      DUPLICATE_CODE: 'This version already has that price code.',
      NO_ITEMS: 'Add at least one price before publishing.',
      INCREASE_NEEDS_30_DAYS: 'This version raises a price, so it can take effect no sooner than 30 days from now.',
      EFFECTIVE_IN_PAST: 'The effective time cannot be in the past.',
      DRAFT_CHANGED: 'This draft changed while you were reviewing it, so nothing was published. Check the prices and publish again.',
      ALREADY_PUBLISHED: 'This version is already published.',
      other: 'The change was not saved. Check the fields and try again.',
    },
  },
  'zh-CN': {
    title: '价目表',
    subtitle: '按已发布且生效的版本向商户扣费。按美元填供应商公开价，加价自动计算。发布后不可修改；涨价的版本须提前 30 天发布。',
    loading: '正在读取价目表…',
    loadFailed: '价目表读取失败。',
    retry: '重试',
    empty: '还没有价目表。发布之前，用量无法扣费。',
    none: '目前没有生效的已发布版本，模型用量不扣费。',
    newDraft: '新建草稿版本',
    markup: '加价率 %（20 到 50）',
    note: '变更说明（4 至 500 字，随价目表公布）',
    create: '建立草稿',
    copy: '从当前生效版本的价格复制开始',
    confirmTitle: '确认发布这一版？',
    confirmBody: '版本发布后不能修改，也不能撤回。',
    noDefaultPrice: '这一版没有默认文本模型价格（platform-text-v1）。只有列出的模型可以扣费：其他模型无法调用，商户页面也会显示尚未公布价格。',
    close: '关闭',
    cancel: '取消',
    confirm: '确认发布',
    allPrices: '本版价目（商户价，美元）',
    raised: '涨价',
    removed: '删去（不再有价格）',
    nothing: '无',
    now: '现在',
    version: '版本',
    DRAFT: '草稿',
    PUBLISHED: '已发布',
    inEffect: '当前生效',
    effective: '生效时间（UTC）',
    publishedBy: '发布人',
    noItems: '这一版还没有价目。',
    cost: '供应商原价（美元）',
    price: '商户价（美元）',
    perMtok: '每百万 token：输入 / 输出 / 缓存',
    addModel: '添加模型价目',
    model: '已登记的模型',
    noModels: '还没有登记模型。请平台管理员在模型网关页（/model-gateway）登记已配置的模型。',
    isDefault: '默认文本模型（价目代码 platform-text-v1）',
    input: '输入，美元 / 百万 token',
    output: '输出，美元 / 百万 token',
    cached: '缓存输入，美元 / 百万 token（可不填）',
    addFee: '添加按次费用',
    feeType: '费用类型',
    feeCode: '价目代码（如 aggregator_post、sms:my）',
    unitCost: '供应商每次价格（美元）',
    add: '添加价目',
    remove: '删除',
    publish: '发布版本',
    when: '生效时间（本地时间；不填即现在）',
    reason: '发布原因（4 至 500 字）',
    rates: '汇率',
    ratesHint: '其他币种的钱包没有汇率就无法扣费。汇率记下后不能修改。',
    noRates: '还没有记录汇率。',
    adminPublishes: '这份草稿由平台管理员发布。',
    whoEdits: '您的岗位只能查看。价目表和汇率由平台管理员或运营编辑，价目表由平台管理员发布。',
    currency: '币种',
    rateDate: '生效日期',
    rate: '汇率：1 美元等于',
    source: '汇率来源（4 至 500 字）',
    record: '记录汇率',
    errors: {
      INVALID_RATE: '汇率须大于 0，最多 8 位小数。',
      DUPLICATE_RATE: '这个币种在该日期已经有汇率。',
      INVALID_PRICE: '价格请按美元填写，最多 6 位小数。',
      INVALID_CODE: '价目代码只能用小写字母、数字和 . _ : / - 。企业验证（kyb_check）免费，不能定价。',
      INVALID_MARKUP: '加价率须在 20% 到 50% 之间。',
      DUPLICATE_CODE: '这一版里已经有这个价目代码。',
      NO_ITEMS: '发布前至少要添加一条价目。',
      INCREASE_NEEDS_30_DAYS: '这一版有涨价，最早只能从现在起 30 天后生效。',
      EFFECTIVE_IN_PAST: '生效时间不能早于现在。',
      DRAFT_CHANGED: '查看期间这份草稿被改过，因此没有发布。请核对价格后重新发布。',
      ALREADY_PUBLISHED: '这一版已经发布。',
      other: '没有保存。请检查填写内容后再试。',
    },
  },
} as const

type Copy = (typeof COPY)[keyof typeof COPY]

interface Item {
  readonly id: string
  readonly kind: 'MODEL' | 'THIRD_PARTY'
  readonly code: string
  readonly model: string | null
  readonly provider: string | null
  readonly feeType: string | null
  readonly inputCost: string | null
  readonly outputCost: string | null
  readonly cachedCost: string | null
  readonly inputPrice: string | null
  readonly outputPrice: string | null
  readonly cachedPrice: string | null
  readonly unitCost: string | null
  readonly unitPrice: string | null
}

interface List {
  readonly id: string
  readonly version: number
  readonly status: 'DRAFT' | 'PUBLISHED'
  readonly markupBps: number
  readonly effectiveFrom: string | null
  readonly publishedBy: string | null
  readonly note: string | null
  readonly inEffect: boolean
  readonly items: readonly Item[]
}

interface Data {
  readonly canWrite: boolean
  readonly canPublish?: boolean
  readonly models: readonly { readonly id: string; readonly key: string; readonly model: string; readonly provider: string }[]
  readonly lists: readonly List[]
  readonly rates: readonly { readonly currency: string; readonly date: string; readonly rate: string; readonly source: string }[]
}

const FIELD = 'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink'
const BUTTON =
  'ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink disabled:opacity-50'

const usd = (micros: string | null) => {
  if (micros === null) return '—'
  const value = BigInt(micros)
  const fraction = String(value % 1_000_000n)
    .padStart(6, '0')
    .replace(/0+$/, '')
  return fraction ? `${value / 1_000_000n}.${fraction}` : String(value / 1_000_000n)
}

/** Posts one change, then reloads the lists; the error stays next to the form that caused it */
function ChangeForm({
  copy,
  label,
  submit,
  body,
  onDone,
  children,
}: {
  readonly copy: Copy
  readonly label: string
  readonly submit: string
  readonly body: (form: FormData) => Record<string, unknown>
  readonly onDone: () => Promise<void>
  readonly children?: ReactNode
}) {
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const form = event.currentTarget
    setSaving(true)
    setError('')
    const result = await postOpsJson(URL_PATH, body(new FormData(form)))
    if (result.ok) {
      form.reset()
      await onDone()
    } else {
      setError(copy.errors[result.detailCode as keyof Copy['errors']] ?? copy.errors.other)
    }
    setSaving(false)
  }

  return (
    <form onSubmit={send} aria-label={label} className="grid min-w-0 grid-cols-1 items-end gap-3 md:grid-cols-3">
      {children}
      <button type="submit" disabled={saving} className={BUTTON}>
        {submit}
      </button>
      {error ? (
        <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs font-medium text-danger md:col-span-3">
          {error}
        </p>
      ) : null}
    </form>
  )
}

const LABEL = 'min-w-0 space-y-1 text-xs font-medium text-ink'

const priceText = (item: Item) =>
  item.kind === 'MODEL' ? `${usd(item.inputPrice)} / ${usd(item.outputPrice)} / ${usd(item.cachedPrice)}` : usd(item.unitPrice)

const isRaised = (item: Item, before: Item) =>
  (['inputPrice', 'outputPrice', 'cachedPrice', 'unitPrice'] as const).some((key) => {
    const [now, was] = [item[key], before[key]]
    return now !== null && was !== null && BigInt(now) > BigInt(was)
  })

/** Publishing cannot be undone: the dialog names the prices, and what rises or disappears against the version they replace */
function PublishForm({
  copy,
  list,
  lists,
  onDone,
}: {
  readonly copy: Copy
  readonly list: List
  readonly lists: readonly List[]
  readonly onDone: () => Promise<void>
}) {
  const [pending, setPending] = useState<{ readonly effectiveFrom: string; readonly reason: string } | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const at = pending?.effectiveFrom ? Date.parse(pending.effectiveFrom) : Date.now()
  const replaced = lists
    .filter((l) => l.status === 'PUBLISHED' && l.effectiveFrom !== null && Date.parse(l.effectiveFrom) <= at)
    .sort((a, b) => Date.parse(b.effectiveFrom ?? '') - Date.parse(a.effectiveFrom ?? '') || b.version - a.version)[0]
  const before = new Map((replaced?.items ?? []).map((item) => [item.code, item]))
  const raised = list.items.filter((item) => {
    const old = before.get(item.code)
    return old !== undefined && isRaised(item, old)
  })
  const removed = (replaced?.items ?? []).filter((old) => !list.items.some((item) => item.code === old.code))

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const when = String(form.get('effectiveFrom') ?? '')
    setError('')
    setPending({ effectiveFrom: when ? new Date(when).toISOString() : '', reason: String(form.get('reason') ?? '').trim() })
  }

  async function publish() {
    if (saving || !pending) return
    setSaving(true)
    // what the dialog lists: the server refuses to publish anything else
    const listed = list.items.map((i) => [i.id, i.inputPrice, i.outputPrice, i.cachedPrice, i.unitPrice].map((v) => v ?? '').join('|'))
    const result = await postOpsJson(URL_PATH, { action: 'publish', priceListId: list.id, ...pending, listed })
    setPending(null)
    if (result.ok || result.detailCode === 'DRAFT_CHANGED') await onDone()
    if (!result.ok) setError(copy.errors[result.detailCode as keyof Copy['errors']] ?? copy.errors.other)
    setSaving(false)
  }

  const change = (kind: 'raised' | 'removed', title: string, rows: readonly string[]) => (
    <div data-price-change={kind}>
      <p className="font-medium">{title}</p>
      {rows.length === 0 ? <p className="text-ink-muted">{copy.nothing}</p> : null}
      <ul className="tabular-nums [overflow-wrap:anywhere]">
        {rows.map((row) => (
          <li key={row}>{row}</li>
        ))}
      </ul>
    </div>
  )

  return (
    <>
      <form onSubmit={review} aria-label={copy.publish} className="grid min-w-0 grid-cols-1 items-end gap-3 md:grid-cols-3">
        <label className={LABEL}>
          <span className="block">{copy.when}</span>
          <input name="effectiveFrom" type="datetime-local" className={FIELD} />
        </label>
        <label className={LABEL}>
          <span className="block">{copy.reason}</span>
          <input name="reason" required minLength={4} maxLength={500} autoComplete="off" className={FIELD} />
        </label>
        <button type="submit" disabled={saving} className={BUTTON}>
          {copy.publish}
        </button>
        {error ? (
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs font-medium text-danger md:col-span-3">
            {error}
          </p>
        ) : null}
      </form>
      <OpsModalDialog
        open={pending !== null}
        onClose={() => setPending(null)}
        modalId={`publish-price-list-${list.version}`}
        title={copy.confirmTitle}
        subtitle={`${copy.version} ${list.version} · ${copy.effective}: ${pending?.effectiveFrom ? pending.effectiveFrom.slice(0, 16).replace('T', ' ') : copy.now}`}
        closeLabel={copy.close}
      >
        <div className="space-y-3 text-xs text-ink">
          <p>{copy.confirmBody}</p>
          {list.items.some((item) => item.code === 'platform-text-v1') ? null : (
            <p data-no-default-price="" role="alert" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 font-medium">
              {copy.noDefaultPrice}
            </p>
          )}
          <div>
            <p className="font-medium">{copy.allPrices}</p>
            <ul className="tabular-nums [overflow-wrap:anywhere]">
              {list.items.map((item) => (
                <li key={item.id}>{`${item.code}: ${priceText(item)}`}</li>
              ))}
            </ul>
          </div>
          {change(
            'raised',
            copy.raised,
            raised.map((item) => `${item.code}: ${priceText(before.get(item.code) as Item)} → ${priceText(item)}`),
          )}
          {change(
            'removed',
            copy.removed,
            removed.map((item) => `${item.code}: ${priceText(item)}`),
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => setPending(null)} className={BUTTON}>
              {copy.cancel}
            </button>
            <button type="button" onClick={() => void publish()} disabled={saving} className={BUTTON}>
              {copy.confirm}
            </button>
          </div>
        </div>
      </OpsModalDialog>
    </>
  )
}

function Version({
  locale,
  copy,
  list,
  data,
  reload,
}: {
  readonly locale: string
  readonly copy: Copy
  readonly list: List
  readonly data: Data
  readonly reload: () => Promise<void>
}) {
  const draft = list.status === 'DRAFT' && data.canWrite
  const text = (form: FormData, name: string) => String(form.get(name) ?? '').trim()
  return (
    <article data-price-list={list.version} className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
      <h3 className="type-h3 text-ink">
        {`${copy.version} ${list.version} · ${copy[list.status]} · ${list.markupBps / 100}%`}
        {list.inEffect ? ` · ${copy.inEffect}` : ''}
      </h3>
      <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
        {list.note}
        {list.effectiveFrom ? ` · ${copy.effective}: ${list.effectiveFrom.slice(0, 16).replace('T', ' ')}` : ''}
        {list.publishedBy ? ` · ${copy.publishedBy}: ${list.publishedBy}` : ''}
      </p>
      {list.items.length === 0 ? <p className="text-xs text-ink-muted">{copy.noItems}</p> : null}
      <ul className="space-y-2">
        {list.items.map((item) => (
          <li key={item.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-line pt-2 text-xs text-ink">
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <p className="font-medium">
                {item.code} · {item.kind === 'MODEL' ? `${item.provider} ${item.model}` : item.feeType}
              </p>
              <p className="tabular-nums">
                {copy.cost}: {item.kind === 'MODEL' ? `${usd(item.inputCost)} / ${usd(item.outputCost)} / ${usd(item.cachedCost)}` : usd(item.unitCost)}
              </p>
              <p className="tabular-nums">
                {copy.price}:{' '}
                {item.kind === 'MODEL'
                  ? `${usd(item.inputPrice)} / ${usd(item.outputPrice)} / ${usd(item.cachedPrice)} (${copy.perMtok})`
                  : usd(item.unitPrice)}
              </p>
            </div>
            {draft ? (
              <ChangeForm
                copy={copy}
                label={`${copy.remove} ${item.code}`}
                submit={copy.remove}
                body={() => ({ action: 'remove_item', priceListId: list.id, itemId: item.id })}
                onDone={reload}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {draft ? (
        <div className="space-y-4 border-t border-line pt-3">
          <h4 className="text-sm font-medium text-ink">{copy.addModel}</h4>
          {data.models.length === 0 ? (
            <p className="text-xs text-ink-muted">{copy.noModels}</p>
          ) : (
            <ChangeForm
              copy={copy}
              label={copy.addModel}
              submit={copy.add}
              onDone={reload}
              body={(form) => {
                const model = data.models.find((m) => m.id === text(form, 'endpointId'))
                return {
                  action: 'add_item',
                  priceListId: list.id,
                  kind: 'MODEL',
                  endpointId: model?.id,
                  code: form.get('isDefault') ? 'platform-text-v1' : model?.key.toLowerCase(),
                  inputCost: text(form, 'inputCost'),
                  outputCost: text(form, 'outputCost'),
                  cachedCost: text(form, 'cachedCost'),
                }
              }}
            >
              <label className={LABEL}>
                <span className="block">{copy.model}</span>
                <select name="endpointId" required className={FIELD}>
                  {data.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.provider} · {m.model}
                    </option>
                  ))}
                </select>
              </label>
              <label className={LABEL}>
                <span className="block">{copy.input}</span>
                <input name="inputCost" required inputMode="decimal" autoComplete="off" className={FIELD} />
              </label>
              <label className={LABEL}>
                <span className="block">{copy.output}</span>
                <input name="outputCost" required inputMode="decimal" autoComplete="off" className={FIELD} />
              </label>
              <label className={LABEL}>
                <span className="block">{copy.cached}</span>
                <input name="cachedCost" inputMode="decimal" autoComplete="off" className={FIELD} />
              </label>
              <label className="flex min-h-11 items-center gap-2 text-xs font-medium text-ink">
                <input name="isDefault" type="checkbox" className="size-5" />
                {copy.isDefault}
              </label>
            </ChangeForm>
          )}
          <h4 className="text-sm font-medium text-ink">{copy.addFee}</h4>
          <ChangeForm
            copy={copy}
            label={copy.addFee}
            submit={copy.add}
            onDone={reload}
            body={(form) => ({
              action: 'add_item',
              priceListId: list.id,
              kind: 'THIRD_PARTY',
              feeType: text(form, 'feeType'),
              code: text(form, 'code'),
              unitCost: text(form, 'unitCost'),
            })}
          >
            <label className={LABEL}>
              <span className="block">{copy.feeType}</span>
              <select name="feeType" className={FIELD}>
                {FEE_TYPES.map((fee) => (
                  <option key={fee}>{fee}</option>
                ))}
              </select>
            </label>
            <label className={LABEL}>
              <span className="block">{copy.feeCode}</span>
              <input name="code" list={`fee-codes-${list.version}`} required maxLength={100} autoComplete="off" spellCheck={false} className={FIELD} />
              <datalist id={`fee-codes-${list.version}`}>
                {CHARGED_FEE_CODES.map((fee) => (
                  <option key={fee.code} value={fee.code}>
                    {locale === 'en' ? fee.en : fee.zh}
                  </option>
                ))}
              </datalist>
            </label>
            <label className={LABEL}>
              <span className="block">{copy.unitCost}</span>
              <input name="unitCost" required inputMode="decimal" autoComplete="off" className={FIELD} />
            </label>
          </ChangeForm>
          <h4 className="text-sm font-medium text-ink">{copy.publish}</h4>
          {data.canPublish === false ? (
            <p data-publish-not-yours="" className="text-xs text-ink-muted">
              {copy.adminPublishes}
            </p>
          ) : (
            <PublishForm copy={copy} list={list} lists={data.lists} onDone={reload} />
          )}
        </div>
      ) : null}
    </article>
  )
}

export function PriceListPanel({ locale }: { readonly locale: string }) {
  const copy: Copy = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [data, setData] = useState<Data | 'loading' | 'error'>('loading')

  const load = useCallback(async () => {
    try {
      const response = await fetch(URL_PATH, { headers: { Accept: 'application/json' } })
      const body = response.ok ? await response.json() : null
      setData(Array.isArray(body?.lists) ? body : 'error')
    } catch {
      setData('error')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <section data-price-list-panel="" className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
      <div className="min-w-0 space-y-1">
        <h2 className="type-h2 text-ink">{copy.title}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.subtitle}</p>
      </div>
      {data === 'loading' ? <p className="text-xs text-ink-muted">{copy.loading}</p> : null}
      {data === 'error' ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-xs text-danger">
          {copy.loadFailed}
          <button type="button" onClick={() => void load()} className={BUTTON}>
            {copy.retry}
          </button>
        </div>
      ) : null}
      {typeof data === 'object' ? (
        <>
          {data.lists.length === 0 ? <p className="text-xs text-ink-muted">{copy.empty}</p> : null}
          {data.lists.length > 0 && !data.lists.some((l) => l.inEffect) ? <p className="text-xs font-medium text-warn">{copy.none}</p> : null}
          {data.canWrite ? null : (
            <p data-price-who-edits="" className="text-xs text-ink-muted">
              {copy.whoEdits}
            </p>
          )}
          {data.canWrite ? (
            <ChangeForm
              copy={copy}
              label={copy.newDraft}
              submit={copy.create}
              onDone={load}
              body={(form) => ({
                action: 'create',
                markupBps: Math.round(Number(form.get('markup')) * 100),
                note: String(form.get('note')).trim(),
                copyFromInForce: form.get('copy') === 'on',
              })}
            >
              <label className={LABEL}>
                <span className="block">{copy.markup}</span>
                <input name="markup" type="number" required min={20} max={50} step={0.01} defaultValue={30} className={FIELD} />
              </label>
              <label className={LABEL}>
                <span className="block">{copy.note}</span>
                <input name="note" required minLength={4} maxLength={500} autoComplete="off" className={FIELD} />
              </label>
              <label className="flex min-h-11 items-center gap-2 text-xs font-medium text-ink">
                <input name="copy" type="checkbox" defaultChecked className="size-5" />
                {copy.copy}
              </label>
            </ChangeForm>
          ) : null}
          {data.lists.map((list) => (
            <Version key={list.id} locale={locale} copy={copy} list={list} data={data} reload={load} />
          ))}
          <div data-fx-rates="" className="min-w-0 space-y-3 border-t border-line pt-4">
            <h3 className="type-h3 text-ink">{copy.rates}</h3>
            <p className="text-xs text-ink-muted">{copy.ratesHint}</p>
            {data.rates.length === 0 ? <p className="text-xs text-ink-muted">{copy.noRates}</p> : null}
            <ul className="space-y-1 text-xs tabular-nums text-ink [overflow-wrap:anywhere]">
              {data.rates.map((r) => (
                <li key={r.currency}>{`1 USD = ${r.rate} ${r.currency} · ${r.date} · ${r.source}`}</li>
              ))}
            </ul>
            {data.canWrite ? (
              <ChangeForm
                copy={copy}
                label={copy.rates}
                submit={copy.record}
                onDone={load}
                body={(form) => ({
                  action: 'record_rate',
                  currency: form.get('currency'),
                  date: form.get('date'),
                  rate: String(form.get('rate')).trim(),
                  source: String(form.get('source')).trim(),
                })}
              >
                <label className={LABEL}>
                  <span className="block">{copy.currency}</span>
                  <select name="currency" className={FIELD}>
                    {['MYR', 'SGD', 'VND', 'CNY'].map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label className={LABEL}>
                  <span className="block">{copy.rateDate}</span>
                  <input name="date" type="date" required defaultValue={new Date().toISOString().slice(0, 10)} className={FIELD} />
                </label>
                <label className={LABEL}>
                  <span className="block">{copy.rate}</span>
                  <input name="rate" required inputMode="decimal" autoComplete="off" className={FIELD} />
                </label>
                <label className={LABEL}>
                  <span className="block">{copy.source}</span>
                  <input name="source" required minLength={4} maxLength={500} autoComplete="off" className={FIELD} />
                </label>
              </ChangeForm>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  )
}
