// 买家侧合规举报页静态 HTML 生成器（供 GET /_api/report 直接返回无脚本、无 Cookie 的可提交表单页，消除页脚举报链接 405）。

export const BUYER_REPORT_CATEGORIES = [
  'COUNTERFEIT',
  'PROHIBITED_GOODS',
  'EXPORT_CONTROLLED',
  'FRAUD',
  'COPYRIGHT',
  'TRADEMARK',
  'IMPERSONATION',
  'OTHER',
] as const

export type BuyerReportCategory = (typeof BUYER_REPORT_CATEGORIES)[number]

export interface BuyerReportEntryInput {
  readonly canonicalSiteUrl: string
  readonly submissionId: string
}

const CATEGORY_LABELS: Readonly<Record<BuyerReportCategory, string>> = {
  COUNTERFEIT: 'Counterfeit or unauthorized replica goods',
  PROHIBITED_GOODS: 'Prohibited or illegal goods',
  EXPORT_CONTROLLED: 'Export-controlled or sanctioned items',
  FRAUD: 'Fraudulent or deceptive business listing',
  COPYRIGHT: 'Copyright infringement',
  TRADEMARK: 'Trademark infringement',
  IMPERSONATION: 'Impersonation of another company or brand',
  OTHER: 'Other compliance concern',
}

function escapeHtml(raw: string): string {
  return raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

/**
 * 确定性渲染买家站页脚「Report this site」表单页。
 * 严格遵循零外链、零内联脚本与无追踪约束，直接 POST 至同源 /_api/report。
 */
export function renderBuyerReportFormHtml(input: BuyerReportEntryInput): string {
  const safeSiteUrl = escapeHtml(input.canonicalSiteUrl)
  const safeSubmissionId = escapeHtml(input.submissionId)
  const optionsHtml = BUYER_REPORT_CATEGORIES.map((category) => `<option value="${category}">${escapeHtml(CATEGORY_LABELS[category])}</option>`).join(
    '\n          ',
  )

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Report This Site</title>
  <style>
    :root { color-scheme: light; }
    body { font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; padding: 2rem 1rem; background: #f8fafc; color: #0f172a; line-height: 1.5; }
    main { max-width: 36rem; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 0.75rem; padding: 1.75rem; }
    h1 { margin: 0 0 0.5rem; font-size: 1.375rem; }
    p { margin: 0 0 1.25rem; color: #475569; font-size: 0.95rem; }
    label { display: block; font-weight: 600; margin-bottom: 0.5rem; font-size: 0.925rem; }
    select { width: 100%; padding: 0.625rem 0.75rem; border: 1px solid #cbd5e1; border-radius: 0.5rem; background: #ffffff; font-size: 0.95rem; margin-bottom: 1.25rem; }
    button { display: inline-block; padding: 0.65rem 1.25rem; border: 0; border-radius: 0.5rem; background: #0f172a; color: #ffffff; font-size: 0.95rem; font-weight: 600; cursor: pointer; }
    .meta { font-size: 0.85rem; color: #64748b; margin-top: 1.25rem; word-break: break-all; }
  </style>
</head>
<body>
  <main>
    <h1>Report This Site</h1>
    <p>Submit a compliance or abuse report for <strong>${safeSiteUrl}</strong>. Your report is routed directly to the platform trust and safety queue.</p>
    <form method="post" action="/_api/report" data-buyer-report-form="true">
      <input type="hidden" name="submissionId" value="${safeSubmissionId}" />
      <label for="report-category">Report category</label>
      <select id="report-category" name="category" required>
        <option value="" disabled selected>Select a category</option>
          ${optionsHtml}
      </select>
      <button type="submit">Submit report</button>
    </form>
    <p class="meta">Site: ${safeSiteUrl}</p>
  </main>
</body>
</html>
`
}

const THANKS_COPY = {
  en: { title: 'Thank you', text: 'Your report has been received. The platform trust and safety team will review it.', back: 'Back to the site' },
  'zh-CN': { title: '感谢您的反馈', text: '我们已收到您的举报，平台的信任与安全团队会进行核查。', back: '返回网站' },
  'zh-TW': { title: '感謝您的回報', text: '我們已收到您的檢舉，平台的信任與安全團隊會進行查核。', back: '返回網站' },
} as const

/** What a browser sees after sending the report form, in the site's language (English where we have no text). */
export function renderBuyerReportThanksHtml(input: { readonly canonicalSiteUrl: string; readonly siteLanguage: string }): string {
  const lang = input.siteLanguage === 'zh-CN' || input.siteLanguage === 'zh-TW' ? input.siteLanguage : 'en'
  const copy = THANKS_COPY[lang]
  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${copy.title}</title>
  <style>
    :root { color-scheme: light; }
    body { font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; padding: 2rem 1rem; background: #f8fafc; color: #0f172a; line-height: 1.5; }
    main { max-width: 36rem; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 0.75rem; padding: 1.75rem; }
    h1 { margin: 0 0 0.5rem; font-size: 1.375rem; }
    a { color: #0f172a; }
  </style>
</head>
<body>
  <main>
    <h1>${copy.title}</h1>
    <p>${copy.text}</p>
    <p><a href="${escapeHtml(input.canonicalSiteUrl)}">${copy.back}</a></p>
  </main>
</body>
</html>
`
}
