'use client'
// The member's own word on a model-written text. Sending or saving it waits for this tick; the server refuses without it.
const LABEL = {
  en: 'I have read every sentence: the AI may have added promises, prices, origin or certificate claims',
  'zh-CN': '我已逐句读过：AI 可能加入了承诺、价格、原产地或认证说法',
}

export function AiCheckTick({ locale, checked, onChange }: { locale: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-ink">
      <input type="checkbox" data-ai-check="" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-5 shrink-0" />
      {LABEL[locale === 'en' ? 'en' : 'zh-CN']}
    </label>
  )
}
