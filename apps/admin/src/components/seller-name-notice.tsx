/** Shown before a quote is sent when the buyer would read a Chinese company name only; sending stays possible. */
export function SellerNameNotice({ locale, name }: { readonly locale: string; readonly name?: string | undefined }) {
  const zh = locale.startsWith('zh')
  return (
    <p data-seller-name-notice className="type-caption rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-ink [overflow-wrap:anywhere]">
      {zh
        ? `买家看到的公司名${name ? `是「${name}」，` : ''}只有中文。可在企业资料的「英文公司名」填写；不填也可以继续发送。`
        : `Your buyer would see the company name in Chinese only${name ? ` (“${name}”)` : ''}. You can add it under English company name in the company profile, or send as it is.`}{' '}
      <a href="/settings/profile-brand#company-name-en" target="_blank" rel="noopener" className="inline-block min-h-6 font-semibold underline">
        {zh ? '去填写英文名' : 'Add the English name'}
      </a>
    </p>
  )
}
