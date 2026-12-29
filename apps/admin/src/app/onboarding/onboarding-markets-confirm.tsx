'use client'

import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { onboardingSessionReceiptSchema, type UnsavedSave, useOnboardingStep1Session } from './onboarding-step1-context'

type OnboardingStep1Session = z.infer<typeof onboardingSessionReceiptSchema>['session']

const REQUEST_TIMEOUT_MS = 15_000

const MARKET_OPTIONS = [
  { code: 'DE', label: { 'zh-CN': '德国 (DE)', en: 'Germany (DE)' } },
  { code: 'US', label: { 'zh-CN': '美国 (US)', en: 'United States (US)' } },
  { code: 'GB', label: { 'zh-CN': '英国 (GB)', en: 'United Kingdom (GB)' } },
  { code: 'AE', label: { 'zh-CN': '阿联酋 (AE)', en: 'United Arab Emirates (AE)' } },
  { code: 'VN', label: { 'zh-CN': '越南 (VN)', en: 'Vietnam (VN)' } },
  { code: 'AU', label: { 'zh-CN': '澳大利亚 (AU)', en: 'Australia (AU)' } },
] as const

const LOCALE_OPTIONS = [
  { code: 'en', label: { 'zh-CN': '英语 (en)', en: 'English (en)' } },
  { code: 'zh-CN', label: { 'zh-CN': '简体中文 (zh-CN)', en: 'Simplified Chinese (zh-CN)' } },
  { code: 'zh-TW', label: { 'zh-CN': '繁体中文 (zh-TW)', en: 'Traditional Chinese (zh-TW)' } },
  { code: 'de', label: { 'zh-CN': '德语 (de)', en: 'German (de)' } },
  { code: 'es', label: { 'zh-CN': '西班牙语 (es)', en: 'Spanish (es)' } },
] as const

// Ticked and kept, but no publish can produce them yet
const NOT_YET_PRODUCIBLE: readonly string[] = ['de', 'es']
const producible = (code: string) => !NOT_YET_PRODUCIBLE.includes(code)
const defaultAmong = (locales: readonly string[], chosen: string) =>
  locales.includes(chosen) && producible(chosen) ? chosen : (locales.find(producible) ?? locales[0] ?? 'en')

const marketsSessionSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(['IN_PROGRESS', 'COMPLETED']),
  currentStep: onboardingSessionReceiptSchema.shape.session.shape.currentStep,
  completedSteps: onboardingSessionReceiptSchema.shape.session.shape.completedSteps,
  industryCode: z.string().nullable().optional(),
  businessType: z.string().nullable().optional(),
  targetMarkets: z.array(z.string().regex(/^[A-Z]{2}$/)),
  siteLocales: z.array(z.string().min(2)),
  defaultLocale: z.string().min(2),
})

const getMarketsReceiptSchema = z.object({
  session: marketsSessionSchema.nullable(),
})

const saveMarketsReceiptSchema = z.object({
  changed: z.boolean(),
  session: marketsSessionSchema,
})

const COPY = {
  'zh-CN': {
    heading: '保存目标市场与站点语言到服务端',
    help: '在已确认行业与业务类型后，将目标出口国家（ISO 代码）与主站启用语言持久化到服务端站点配置，支持跨设备恢复进度。',
    load: '读取已保存的市场与语言',
    save: '确认并保存市场与语言',
    continueAction: '继续前往上传资料',
    marketsLegend: '目标出口国家 / 地区（至少选择 1 项）',
    localesLegend: '站点启用语言（至少选择 1 项，首项或选定项作为默认语言）',
    defaultLocaleLabel: '站点默认语言',
    producibleNow: '目前可以生成：英语、简体中文、繁体中文。德语和西班牙语暂时还不能生成：勾选会保存，发布时不包含，并会提示。',
    loading: '正在同步市场与语言配置…',
    loaded: '已从服务端读回目标市场与站点语言配置。',
    saved: '目标市场与站点语言已保存到服务端。',
    errors: {
      missingSession: '请先点击上方“开始或继续开通向导”读取开通进度，并先完成行业确认。',
      missingSelection: '请至少选择 1 个目标出口国家与 1 种站点语言。',
      noProducible: '请至少勾选英语、简体中文或繁体中文中的一种：德语和西班牙语暂时还不能生成。',
      login: '登录状态已过期，请重新登录后再保存。',
      forbidden: '当前账号无权修改开通向导配置。',
      conflict: '请先完成行业与业务类型确认后再保存市场与语言。',
      failed: '暂时无法同步市场与语言配置，您的当前勾选已保留，请稍后重试。',
    },
  },
  en: {
    heading: 'Save Target Markets & Site Locales to Server',
    help: 'After confirming your industry and business model, persist your export countries (ISO codes) and enabled site locales to your server-side site configuration.',
    load: 'Load saved markets & locales',
    save: 'Confirm & save markets and locales',
    continueAction: 'Continue to Upload Materials',
    marketsLegend: 'Target Export Countries (select at least 1)',
    localesLegend: 'Enabled Site Locales (select at least 1)',
    defaultLocaleLabel: 'Default site locale',
    producibleNow:
      'The site can be produced now in English, Simplified Chinese and Traditional Chinese. German and Spanish cannot yet: your choice is kept, and publishing leaves them out and says so.',
    loading: 'Syncing target markets and site locales…',
    loaded: 'Loaded saved target markets and site locales from server.',
    saved: 'Target markets and site locales saved to server.',
    errors: {
      missingSession: 'Select “Start or resume setup” above and confirm your industry before saving markets.',
      missingSelection: 'Select at least one target country and one site locale.',
      noProducible: 'Tick English, Simplified Chinese or Traditional Chinese as well: German and Spanish cannot be produced yet.',
      login: 'Your session expired. Sign in again to save.',
      forbidden: 'You do not have permission to update onboarding markets.',
      conflict: 'Confirm your industry and business model first before saving markets and locales.',
      failed: 'Could not sync target markets and locales right now. Your selections are preserved.',
    },
  },
} as const

type ErrorKey = keyof (typeof COPY)['en']['errors']

type MarketsPhase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'loaded' }
  | { readonly kind: 'saved' }
  | { readonly kind: 'error'; readonly reason: ErrorKey }

export interface StoredMarkets {
  readonly targetMarkets: readonly string[]
  readonly siteLocales: readonly string[]
}

export function OnboardingMarketsConfirm({
  locale,
  onContinue,
  unsaved,
  stored,
  autoSave = false,
  onStored,
  onRefused,
}: {
  readonly locale: 'en' | 'zh-CN'
  readonly onContinue: () => void
  readonly unsaved?: UnsavedSave
  /** what the server holds for this workspace; null when nothing was saved yet */
  readonly stored?: StoredMarkets | null
  /** the industry is confirmed, so Next also saves the shown choice when nothing is stored */
  readonly autoSave?: boolean
  readonly onStored?: (next: StoredMarkets) => void
  readonly onRefused?: () => void
}) {
  const t = COPY[locale]
  const step1Session = useOnboardingStep1Session()
  const activeSession = step1Session?.session ?? null

  const [markets, setMarkets] = useState<string[]>(() => (stored?.targetMarkets.length ? [...stored.targetMarkets] : ['DE', 'US']))
  const [locales, setLocales] = useState<string[]>(() => (stored?.siteLocales.length ? [...stored.siteLocales] : ['en', 'zh-CN']))
  // the stored list starts with the default language
  const [defaultLocale, setDefaultLocale] = useState<string>(() => stored?.siteLocales[0] ?? 'en')
  const [loadedSession, setLoadedSession] = useState<OnboardingStep1Session | null>(null)
  const [phase, setPhase] = useState<MarketsPhase>({ kind: 'idle' })
  const pendingRef = useRef<AbortController | null>(null)
  const touchedRef = useRef(false)
  // Read by the wizard's Next button: the save to run first while a choice here is not stored
  useEffect(() => {
    if (unsaved) unsaved.current = (shown) => (touchedRef.current || (shown && autoSave && !stored) ? handleSave() : Promise.resolve(true))
    return () => {
      if (unsaved) unsaved.current = null
    }
  })

  useEffect(() => () => pendingRef.current?.abort(), [])

  const isBusy = phase.kind === 'loading'
  const effectiveSession = activeSession ?? loadedSession

  function toggleValue(list: readonly string[], code: string): string[] {
    return list.includes(code) ? list.filter((x) => x !== code) : [...list, code]
  }

  function handleToggleLocale(code: string) {
    touchedRef.current = true
    const next = toggleValue(locales, code)
    setLocales(next)
    if (next.length > 0 && !next.includes(defaultLocale)) {
      setDefaultLocale(next[0] ?? 'en')
    }
    if (phase.kind === 'saved' || phase.kind === 'error') setPhase({ kind: 'idle' })
  }

  function handleToggleMarket(code: string) {
    touchedRef.current = true
    setMarkets((prev) => toggleValue(prev, code))
    if (phase.kind === 'saved' || phase.kind === 'error') setPhase({ kind: 'idle' })
  }

  async function handleLoad() {
    if (pendingRef.current) return
    const controller = new AbortController()
    const { signal } = controller
    pendingRef.current = controller
    setPhase({ kind: 'loading' })
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })

    try {
      const res = await fetch('/api/onboarding/markets', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal,
      })
      if (signal.aborted) {
        setPhase({ kind: 'error', reason: 'failed' })
        return
      }
      if (res.status === 401) {
        setPhase({ kind: 'error', reason: 'login' })
        return
      }
      if (res.status === 403) {
        setPhase({ kind: 'error', reason: 'forbidden' })
        return
      }
      if (res.status !== 200) {
        setPhase({ kind: 'error', reason: 'failed' })
        return
      }
      const parsed = getMarketsReceiptSchema.safeParse(await res.json().catch(() => null))
      if (!parsed.success) {
        setPhase({ kind: 'error', reason: 'failed' })
        return
      }
      if (parsed.data.session) {
        const s = parsed.data.session
        const synced: OnboardingStep1Session = {
          id: s.id,
          status: s.status,
          currentStep: s.currentStep,
          completedSteps: s.completedSteps,
        }
        setLoadedSession(synced)
        step1Session?.setSession(synced)
        if (s.targetMarkets.length > 0) setMarkets(s.targetMarkets)
        if (s.siteLocales.length > 0) setLocales(s.siteLocales)
        if (s.defaultLocale) setDefaultLocale(s.defaultLocale)
        if (s.targetMarkets.length > 0) onStored?.({ targetMarkets: s.targetMarkets, siteLocales: s.siteLocales })
      }
      touchedRef.current = false
      setPhase({ kind: 'loaded' })
    } catch {
      if (!signal.aborted) setPhase({ kind: 'error', reason: 'failed' })
      else setPhase({ kind: 'error', reason: 'failed' })
    } finally {
      clearTimeout(timer)
      if (pendingRef.current === controller) pendingRef.current = null
    }
  }

  async function startOrResume(signal: AbortSignal): Promise<OnboardingStep1Session | null> {
    const res = await fetch('/api/onboarding/session', { method: 'POST', mode: 'same-origin', cache: 'no-store', redirect: 'error', signal })
    if (res.status !== 200) return null
    const parsed = onboardingSessionReceiptSchema.safeParse(await res.json().catch(() => null))
    if (!parsed.success) return null
    step1Session?.setSession(parsed.data.session)
    return parsed.data.session
  }

  async function handleSave(): Promise<boolean> {
    if (pendingRef.current) return false
    if (effectiveSession && effectiveSession.status !== 'IN_PROGRESS') {
      setPhase({ kind: 'error', reason: 'missingSession' })
      return false
    }
    if (markets.length === 0 || locales.length === 0) {
      setPhase({ kind: 'error', reason: 'missingSelection' })
      return false
    }
    if (!locales.some(producible)) {
      setPhase({ kind: 'error', reason: 'noProducible' })
      return false
    }
    const effectiveDefault = defaultAmong(locales, defaultLocale)

    const controller = new AbortController()
    const { signal } = controller
    pendingRef.current = controller
    setPhase({ kind: 'loading' })
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })

    try {
      // The progress record may not have been read into this page yet: start or resume it, as the button above does
      const current = effectiveSession ?? (await startOrResume(signal))
      if (current?.status !== 'IN_PROGRESS') {
        setPhase({ kind: 'error', reason: 'missingSession' })
        return false
      }
      const res = await fetch('/api/onboarding/markets', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: current.id,
          targetMarkets: markets,
          siteLocales: locales,
          defaultLocale: effectiveDefault,
        }),
        signal,
      })
      if (signal.aborted) {
        setPhase({ kind: 'error', reason: 'failed' })
        return false
      }
      if (res.status === 401) {
        setPhase({ kind: 'error', reason: 'login' })
        return false
      }
      if (res.status === 403) {
        setPhase({ kind: 'error', reason: 'forbidden' })
        // nothing was typed by a member who may not save: Next goes on
        return !touchedRef.current
      }
      if (res.status === 409) {
        setPhase({ kind: 'error', reason: 'conflict' })
        onRefused?.()
        return false
      }
      if (res.status !== 200) {
        setPhase({ kind: 'error', reason: 'failed' })
        return false
      }
      const parsed = saveMarketsReceiptSchema.safeParse(await res.json().catch(() => null))
      if (!parsed.success || parsed.data.session.id !== current.id || !parsed.data.session.completedSteps.includes('MARKETS')) {
        setPhase({ kind: 'error', reason: 'failed' })
        return false
      }
      const nextSession: OnboardingStep1Session = {
        id: parsed.data.session.id,
        status: parsed.data.session.status,
        currentStep: parsed.data.session.currentStep,
        completedSteps: parsed.data.session.completedSteps,
      }
      setLoadedSession(nextSession)
      step1Session?.setSession(nextSession)
      setMarkets(parsed.data.session.targetMarkets)
      setLocales(parsed.data.session.siteLocales)
      setDefaultLocale(parsed.data.session.defaultLocale)
      touchedRef.current = false
      onStored?.({ targetMarkets: parsed.data.session.targetMarkets, siteLocales: parsed.data.session.siteLocales })
      setPhase({ kind: 'saved' })
      return true
    } catch {
      setPhase({ kind: 'error', reason: 'failed' })
      return false
    } finally {
      clearTimeout(timer)
      if (pendingRef.current === controller) pendingRef.current = null
    }
  }

  return (
    <div data-onboarding-markets-confirm="" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink">
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="space-y-1">
          <p className="font-medium text-ink">{t.heading}</p>
          <p className="text-xs text-ink-muted">{t.help}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          data-onboarding-markets-action="load"
          className="min-h-11 max-w-full whitespace-normal"
          aria-busy={isBusy}
          disabled={isBusy}
          onClick={() => void handleLoad()}
        >
          {t.load}
        </Button>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-xs font-medium text-ink">{t.marketsLegend}</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {MARKET_OPTIONS.map((opt) => (
            <label
              key={opt.code}
              className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
            >
              <input
                type="checkbox"
                data-onboarding-market-code={opt.code}
                checked={markets.includes(opt.code)}
                disabled={isBusy}
                onChange={() => handleToggleMarket(opt.code)}
                className="size-4 accent-brand"
              />
              <span>{opt.label[locale]}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-xs font-medium text-ink">{t.localesLegend}</legend>
        <p data-onboarding-producible-locales="" className="text-xs text-ink-muted">
          {t.producibleNow}
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {LOCALE_OPTIONS.map((opt) => (
            <label
              key={opt.code}
              className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
            >
              <input
                type="checkbox"
                data-onboarding-locale-code={opt.code}
                checked={locales.includes(opt.code)}
                disabled={isBusy}
                onChange={() => handleToggleLocale(opt.code)}
                className="size-4 accent-brand"
              />
              <span>{opt.label[locale]}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {locales.length > 1 ? (
        <div className="flex flex-wrap items-center gap-2.5">
          <label htmlFor="onboarding-default-site-locale" className="text-xs font-medium text-ink">
            {t.defaultLocaleLabel}
          </label>
          <select
            id="onboarding-default-site-locale"
            data-onboarding-default-locale=""
            value={defaultAmong(locales, defaultLocale)}
            disabled={isBusy}
            onChange={(e) => {
              touchedRef.current = true
              setDefaultLocale(e.target.value)
            }}
            className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
          >
            {locales.map((code) => (
              <option key={code} value={code} disabled={!producible(code)}>
                {LOCALE_OPTIONS.find((opt) => opt.code === code)?.label[locale] ?? code}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2.5">
        <Button
          type="button"
          data-onboarding-markets-action="save"
          className="min-h-11 max-w-full whitespace-normal"
          aria-busy={isBusy}
          disabled={isBusy}
          onClick={() => void handleSave()}
        >
          {t.save}
        </Button>
        {phase.kind === 'saved' ? (
          <Button
            type="button"
            variant="outline"
            data-onboarding-markets-action="continue"
            className="min-h-11 max-w-full whitespace-normal"
            onClick={onContinue}
          >
            {t.continueAction}
          </Button>
        ) : null}
      </div>

      {phase.kind === 'loading' ? (
        <p role="status" data-onboarding-markets-status="loading" className="text-xs text-ink-muted">
          {t.loading}
        </p>
      ) : null}

      {phase.kind === 'loaded' ? (
        <p
          role="status"
          data-onboarding-markets-status="loaded"
          className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs text-ink"
        >
          {t.loaded}
        </p>
      ) : null}

      {phase.kind === 'saved' ? (
        <p
          role="status"
          data-onboarding-markets-status="saved"
          className="rounded-[var(--radius-control)] border border-ok bg-ok-soft px-3 py-2 text-xs font-medium text-ok"
        >
          {t.saved}
        </p>
      ) : null}

      {phase.kind === 'error' ? (
        <p
          role="alert"
          data-onboarding-markets-alert={phase.reason}
          className="rounded-[var(--radius-control)] border border-danger px-3 py-2 text-xs text-danger"
        >
          {phase.reason === 'login' ? (
            <a className="inline-flex min-h-11 items-center text-brand underline" href="/login">
              {t.errors.login}
            </a>
          ) : (
            t.errors[phase.reason]
          )}
        </p>
      ) : null}
    </div>
  )
}
