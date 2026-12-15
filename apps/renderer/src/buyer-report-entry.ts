// C10-05（C10-REPORT-ENTRY）：买家站点页脚“举报此网站”只读受理前说明页（/report-site 与各语种路由）。
// 复用站点外壳与 .block-legal 组件样式，明示当前暂未提交且未进入受理流程、列出买家当前可用步骤、保留同语种隐私政策链接；
// 外置同源哈希脚本仅用于安全解析同站来源页回跳链接（?from= 或同源 document.referrer），不采集信息、不触发任何写入或网络外发。

import { createHash } from 'node:crypto'
import type { SiteLocale } from '@platform/core'

export interface BuyerReportEntryAssets {
  readonly jsPath: string
  readonly jsContent: string
}

interface ReportEntryCopy {
  readonly pageTitle: string
  readonly pageDescription: string
  readonly heading: string
  readonly notSubmittedNotice: string
  readonly stepsHeading: string
  readonly step1: string
  readonly step2BeforePrivacy: string
  readonly privacyLinkText: string
  readonly step2AfterPrivacy: string
  readonly step3: string
  readonly cancelReturnLabel: string
  readonly privacyActionLabel: string
}

const EN_COPY: ReportEntryCopy = {
  pageTitle: 'Report this site',
  pageDescription: 'Read-only guidance before reporting suspected policy violations or inaccurate site disclosures.',
  heading: 'Report this site',
  notSubmittedNotice: 'No report has been submitted or accepted yet. Opening this guidance page does not record, file, or transmit any report.',
  stepsHeading: 'Steps you can take right now',
  step1: 'Record the exact page URL and keep a screenshot or excerpt of the claim, product specification, or payment detail you want to verify.',
  step2BeforePrivacy: 'Review this storefront’s ',
  privacyLinkText: 'Privacy Policy',
  step2AfterPrivacy: ' and published company disclosures, and do not transfer funds or share sensitive information with unverified contacts.',
  step3:
    'Online report intake is not collected on this page. You can cancel and return to your previous page at any time without leaving any submission record.',
  cancelReturnLabel: 'Cancel and return',
  privacyActionLabel: 'Privacy Policy',
}

const ZH_CN_COPY: ReportEntryCopy = {
  pageTitle: '举报此网站',
  pageDescription: '关于举报站点合规问题或信息存疑的只读受理前说明。',
  heading: '举报此网站',
  notSubmittedNotice: '当前暂未提交举报，也未进入受理流程。打开本说明页不会登记、保存或发送任何举报信息。',
  stepsHeading: '当前可用步骤',
  step1: '记录存疑页面的完整网址，并保存页面截图、产品参数或收款信息摘录，以便留存核对依据。',
  step2BeforePrivacy: '查阅本站公开的',
  privacyLinkText: '隐私政策',
  step2AfterPrivacy: '与主体披露信息；在核实无误前，请勿向未经确认的账户付款或提供敏感资料。',
  step3: '本说明页不在线采集或提交举报信息；您可随时取消并返回原页面，不会产生任何举报或提交记录。',
  cancelReturnLabel: '取消并返回原页',
  privacyActionLabel: '隐私政策',
}

const ZH_TW_COPY: ReportEntryCopy = {
  pageTitle: '檢舉此網站',
  pageDescription: '關於檢舉網站合規問題或資訊存疑的唯讀受理前說明。',
  heading: '檢舉此網站',
  notSubmittedNotice: '目前暫未提交檢舉，亦未進入受理流程。開啟本說明頁不會登記、儲存或傳送任何檢舉資訊。',
  stepsHeading: '目前可用步驟',
  step1: '記錄存疑頁面的完整網址，並保留畫面截圖、產品規格或收款資訊摘錄，以供後續核對。',
  step2BeforePrivacy: '查閱本站公開的',
  privacyLinkText: '隱私權政策',
  step2AfterPrivacy: '與企業揭露資訊；在確認無誤前，請勿向未經核實的帳戶匯款或提供敏感資料。',
  step3: '本說明頁不線上蒐集或送出檢舉資訊；您可隨時取消並返回原頁面，不會留下任何提交紀錄。',
  cancelReturnLabel: '取消並返回原頁',
  privacyActionLabel: '隱私權政策',
}

const AR_COPY: ReportEntryCopy = {
  pageTitle: 'الإبلاغ عن هذا الموقع',
  pageDescription: 'إرشادات للقراءة فقط قبل الإبلاغ عن محتوى الموقع أو التحقق من الإفصاحات.',
  heading: 'الإبلاغ عن هذا الموقع',
  notSubmittedNotice: 'لم يتم إرسال أي بلاغ ولم يُقبل للمعالجة بعد. فتح صفحة الإرشادات هذه لا يسجل أو يحفظ أو يرسل أي بلاغ.',
  stepsHeading: 'الخطوات المتاحة حالياً',
  step1: 'احتفظ بعنوان الصفحة الكامل ولقطة شاشة أو مقتطف من المحتوى أو المواصفات أو بيانات الدفع محل المراجعة.',
  step2BeforePrivacy: 'راجع ',
  privacyLinkText: 'سياسة الخصوصية',
  step2AfterPrivacy: ' والإفصاحات المنشورة في هذا الموقع، وتجنب تحويل الأموال أو مشاركة بيانات حساسة مع جهات غير موثقة.',
  step3: 'لا تجمع هذه الصفحة أي بيانات ولا ترسل بلاغات عبر الإنترنت؛ يمكنك الإلغاء والعودة إلى صفحتك السابقة في أي وقت دون إنشاء أي سجل.',
  cancelReturnLabel: 'إلغاء والعودة',
  privacyActionLabel: 'سياسة الخصوصية',
}

function getCopy(locale: SiteLocale): ReportEntryCopy {
  if (locale === 'zh-CN') return ZH_CN_COPY
  if (locale === 'zh-TW') return ZH_TW_COPY
  if (locale === 'ar') return AR_COPY
  return EN_COPY
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function sha256Short(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 12)
}

const REPORT_ENTRY_JS = `(function () {
  'use strict';
  var link = document.querySelector('a[data-report-return]');
  if (!link) return;
  var loc = window.location;
  if (!loc) return;

  function sanitizeSameSiteTarget(raw) {
    if (typeof raw !== 'string') return null;
    var trimmed = raw.trim();
    if (!trimmed || trimmed.charAt(0) !== '/' || trimmed.slice(0, 2) === '//') return null;
    if (trimmed.indexOf('\\\\') !== -1) return null;
    for (var i = 0; i < trimmed.length; i += 1) {
      var code = trimmed.charCodeAt(i);
      if (code <= 31 || code === 127) return null;
    }
    try {
      var parsed = new URL(trimmed, loc.origin);
      if (parsed.origin !== loc.origin) return null;
      var normTarget = parsed.pathname.replace(/\\/+$/, '') || '/';
      var normCurrent = (loc.pathname || '/').replace(/\\/+$/, '') || '/';
      if (normTarget === normCurrent) return null;
      if (parsed.pathname === '/_api' || parsed.pathname.indexOf('/_api/') === 0) return null;
      return parsed.pathname + parsed.search + parsed.hash;
    } catch (_e) {
      return null;
    }
  }

  try {
    var params = new URLSearchParams(loc.search || '');
    var fromParam = params.get('from');
    if (fromParam !== null) {
      var explicitTarget = sanitizeSameSiteTarget(fromParam);
      if (explicitTarget) {
        link.setAttribute('href', explicitTarget);
      }
      return;
    }
  } catch (_e) {}

  var ref = document.referrer;
  if (typeof ref === 'string' && ref.length > 0) {
    try {
      var refUrl = new URL(ref);
      if (refUrl.origin === loc.origin) {
        var refTarget = sanitizeSameSiteTarget(refUrl.pathname + refUrl.search + refUrl.hash);
        if (refTarget) {
          link.setAttribute('href', refTarget);
        }
      }
    } catch (_e) {}
  }
})();`

let cachedAssets: BuyerReportEntryAssets | null = null

export function getBuyerReportEntryAssets(): BuyerReportEntryAssets {
  if (cachedAssets) return cachedAssets
  cachedAssets = {
    jsPath: `assets/report-entry.${sha256Short(REPORT_ENTRY_JS)}.js`,
    jsContent: REPORT_ENTRY_JS,
  }
  return cachedAssets
}

export function renderBuyerReportEntryMainHtml(params: { readonly locale: SiteLocale; readonly homeHref: string; readonly privacyHref: string }): {
  readonly title: string
  readonly description: string
  readonly mainHtml: string
} {
  const copy = getCopy(params.locale)
  const mainHtml = [
    `<article class="block-legal container" data-report-entry="pre-intake">`,
    `<h1>${escapeHtml(copy.heading)}</h1>`,
    `<p class="disclaimer" data-report-status="pre-intake">${escapeHtml(copy.notSubmittedNotice)}</p>`,
    `<div class="prose">`,
    `<h2>${escapeHtml(copy.stepsHeading)}</h2>`,
    `<ol>`,
    `<li>${escapeHtml(copy.step1)}</li>`,
    `<li>${escapeHtml(copy.step2BeforePrivacy)}<a href="${escapeHtml(params.privacyHref)}">${escapeHtml(copy.privacyLinkText)}</a>${escapeHtml(copy.step2AfterPrivacy)}</li>`,
    `<li>${escapeHtml(copy.step3)}</li>`,
    `</ol>`,
    `</div>`,
    `<div class="hero-actions">`,
    `<a class="btn btn-primary" href="${escapeHtml(params.homeHref)}" data-report-return>${escapeHtml(copy.cancelReturnLabel)}</a>`,
    `<a class="btn" href="${escapeHtml(params.privacyHref)}" data-report-privacy>${escapeHtml(copy.privacyActionLabel)}</a>`,
    `</div>`,
    `</article>`,
  ].join('')

  return {
    title: copy.pageTitle,
    description: copy.pageDescription,
    mainHtml,
  }
}
