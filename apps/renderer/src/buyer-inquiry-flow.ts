// P0-3：买家三步询盘页（/inquiry，对齐 Figma 312:119950 BM/T01/*/09–11：核对/编辑 → 预览 → 已发送）。
// 在站点外壳中渲染，手机优先 390px 零横向溢出，交互脚本与样式外置为同源哈希文件（满足 script-src 'self'），
// 表单提交 JSON 到既有 /_api/inquiry，回执号仅使用接口返回的 inquiryId / receiptRef，不伪造发信承诺。

import { createHash } from 'node:crypto'
import type { SiteLocale } from '@platform/core'
import { REFUSED_FIELD_JS } from './inquiry-field-limits.ts'

export interface BuyerInquiryFlowAssets {
  readonly cssPath: string
  readonly cssContent: string
  readonly jsPath: string
  readonly jsContent: string
}

interface InquiryFlowCopy {
  readonly pageTitle: string
  readonly pageDescription: string
  readonly step1Label: string
  readonly step2Label: string
  readonly step3Label: string
  readonly editHeading: string
  readonly editIntro: string
  readonly nameLabel: string
  readonly emailLabel: string
  readonly companyLabel: string
  readonly countryLabel: string
  readonly messageLabel: string
  readonly consentLabel: string
  readonly toReviewButton: string
  readonly reviewHeading: string
  readonly reviewIntro: string
  readonly editButton: string
  readonly sendButton: string
  readonly sentHeading: string
  readonly sentIntro: string
  readonly referenceLabel: string
  readonly returnHomeLabel: string
  readonly sendingStatus: string
  readonly validationError: string
  readonly turnstileRequiredError: string
  readonly forbiddenError: string
  readonly rateLimitedError: string
  readonly unavailableError: string
  readonly submitError: string
  readonly networkError: string
  readonly unconfirmedReceiptError: string
  readonly unconfirmedNetworkError: string
  readonly emptyValue: string
}

const EN_COPY: InquiryFlowCopy = {
  pageTitle: 'Check your inquiry',
  pageDescription: 'Check, review, and send your trade inquiry directly to our export team.',
  step1Label: 'Check your inquiry',
  step2Label: 'Review inquiry',
  step3Label: 'Inquiry sent',
  editHeading: 'Check your inquiry',
  editIntro: 'Fill in your contact details and project requirements before reviewing your message.',
  nameLabel: 'Full name',
  emailLabel: 'Business email',
  companyLabel: 'Company (optional)',
  countryLabel: 'Country / Region (optional)',
  messageLabel: 'Project requirements',
  consentLabel: 'I agree to the processing of my business contact details to respond to this inquiry.',
  toReviewButton: 'Review inquiry',
  reviewHeading: 'Review inquiry',
  reviewIntro: 'Confirm the details below before sending your inquiry.',
  editButton: 'Edit inquiry',
  sendButton: 'Send inquiry',
  sentHeading: 'Inquiry sent',
  sentIntro: 'Your inquiry has been recorded by the supplier. Keep the reference number below for follow-up.',
  referenceLabel: 'Reference number',
  returnHomeLabel: 'Return to homepage',
  sendingStatus: 'Sending your inquiry…',
  validationError: 'Please complete all required fields and accept the consent checkbox.',
  turnstileRequiredError: 'Please complete the human verification check before submitting.',
  forbiddenError: 'Human verification failed. Please retry.',
  rateLimitedError: 'Too many submissions. Please try again later.',
  unavailableError: 'Verification service is temporarily unavailable. Please try again shortly.',
  submitError: 'Unable to submit your inquiry right now. Please check your entries and try again.',
  networkError: 'Network error while sending your inquiry. Please try again.',
  unconfirmedReceiptError:
    'Receipt could not be confirmed because no valid reference number was returned. Your entries are preserved—please do not submit repeatedly.',
  unconfirmedNetworkError: 'Connection interrupted—delivery could not be confirmed. Your entries are preserved; please do not submit repeatedly.',
  emptyValue: '—',
}

const ZH_CN_COPY: InquiryFlowCopy = {
  pageTitle: '检查询盘',
  pageDescription: '填写、核对并发送您的采购询盘。',
  step1Label: '检查询盘',
  step2Label: '核对询盘',
  step3Label: '询盘已发送',
  editHeading: '检查询盘',
  editIntro: '请填写您的联系信息与采购需求，下一步可再次核对内容。',
  nameLabel: '联系人姓名',
  emailLabel: '商务邮箱',
  companyLabel: '公司名称（选填）',
  countryLabel: '国家 / 地区（选填）',
  messageLabel: '采购与项目需求',
  consentLabel: '我同意供应商为回复本次询盘处理我提交的商务联系方式。',
  toReviewButton: '核对询盘',
  reviewHeading: '核对询盘',
  reviewIntro: '提交前请确认以下询盘信息准确无误。',
  editButton: '返回修改',
  sendButton: '提交询盘',
  sentHeading: '询盘已发送',
  sentIntro: '您的询盘已成功登记，请保留下方回执编号以便后续沟通。',
  referenceLabel: '回执编号',
  returnHomeLabel: '返回首页',
  sendingStatus: '正在提交询盘…',
  validationError: '请先填写所有必填项并勾选同意项。',
  turnstileRequiredError: '请先完成人机验证后再提交。',
  forbiddenError: '人机验证未通过，请重试。',
  rateLimitedError: '提交过于频繁，请稍后再试。',
  unavailableError: '验证服务暂不可用，请稍后再试。',
  submitError: '询盘提交失败，请检查填写内容后重试。',
  networkError: '网络异常，询盘未能发送，请重试。',
  unconfirmedReceiptError: '未能确认服务端回执编号，暂无法确认是否已登记。您填写的内容已保留，请勿重复提交。',
  unconfirmedNetworkError: '网络连接中断，无法确认询盘是否已送达。您填写的内容已保留，请勿重复提交。',
  emptyValue: '—',
}

const ZH_TW_COPY: InquiryFlowCopy = {
  pageTitle: '檢查詢價',
  pageDescription: '填寫、核對並送出您的採購詢價。',
  step1Label: '檢查詢價',
  step2Label: '核對詢價',
  step3Label: '詢價已送出',
  editHeading: '檢查詢價',
  editIntro: '請填寫您的聯絡資訊與採購需求，下一步可再次核對內容。',
  nameLabel: '聯絡人姓名',
  emailLabel: '商務信箱',
  companyLabel: '公司名稱（選填）',
  countryLabel: '國家 / 地區（選填）',
  messageLabel: '採購與專案需求',
  consentLabel: '我同意供應商為回覆本次詢價處理我提交的商務聯絡方式。',
  toReviewButton: '核對詢價',
  reviewHeading: '核對詢價',
  reviewIntro: '送出前請確認以下詢價資訊正確無誤。',
  editButton: '返回修改',
  sendButton: '送出詢價',
  sentHeading: '詢價已送出',
  sentIntro: '您的詢價已成功登記，請保留下方回執編號以便後續聯繫。',
  referenceLabel: '回執編號',
  returnHomeLabel: '返回首頁',
  sendingStatus: '正在送出詢價…',
  validationError: '請先填寫所有必填欄位並勾選同意項目。',
  turnstileRequiredError: '請先完成人機驗證後再提交。',
  forbiddenError: '人機驗證未通過，請重試。',
  rateLimitedError: '提交過於頻繁，請稍後再試。',
  unavailableError: '驗證服務暫不可用，請稍後再試。',
  submitError: '詢價送出失敗，請檢查填寫內容後重試。',
  networkError: '網路異常，詢價未能送出，請重試。',
  unconfirmedReceiptError: '未能確認伺服器回執編號，暫無法確認是否已完成登記。您填寫的內容已保留，請勿重複送出。',
  unconfirmedNetworkError: '網路連線中斷，無法確認詢價是否已送達。您填寫的內容已保留，請勿重複送出。',
  emptyValue: '—',
}

const AR_COPY: InquiryFlowCopy = {
  pageTitle: 'راجع استفسارك',
  pageDescription: 'املأ استفسار الشراء وراجعه وأرسله إلى فريق التصدير لدينا.',
  step1Label: 'راجع استفسارك',
  step2Label: 'مراجعة الاستفسار',
  step3Label: 'تم إرسال الاستفسار',
  editHeading: 'راجع استفسارك',
  editIntro: 'أدخل بيانات الاتصال ومتطلبات المشروع، ثم راجع رسالتك قبل إرسالها.',
  nameLabel: 'الاسم الكامل',
  emailLabel: 'البريد الإلكتروني للعمل',
  companyLabel: 'الشركة (اختياري)',
  countryLabel: 'البلد / المنطقة (اختياري)',
  messageLabel: 'متطلبات المشروع',
  consentLabel: 'أوافق على معالجة بيانات الاتصال الخاصة بعملي للرد على هذا الاستفسار.',
  toReviewButton: 'مراجعة الاستفسار',
  reviewHeading: 'مراجعة الاستفسار',
  reviewIntro: 'تأكد من التفاصيل أدناه قبل إرسال استفسارك.',
  editButton: 'تعديل الاستفسار',
  sendButton: 'إرسال الاستفسار',
  sentHeading: 'تم إرسال الاستفسار',
  sentIntro: 'سجّل المورّد استفسارك. احتفظ بالرقم المرجعي أدناه للمتابعة.',
  referenceLabel: 'الرقم المرجعي',
  returnHomeLabel: 'العودة إلى الصفحة الرئيسية',
  sendingStatus: 'جارٍ إرسال استفسارك…',
  validationError: 'يرجى تعبئة جميع الحقول المطلوبة وتحديد مربع الموافقة.',
  turnstileRequiredError: 'يرجى إكمال التحقق البشري قبل الإرسال.',
  forbiddenError: 'فشل التحقق البشري. يرجى المحاولة مرة أخرى.',
  rateLimitedError: 'طلبات كثيرة جدًا. يرجى المحاولة لاحقًا.',
  unavailableError: 'خدمة التحقق غير متاحة مؤقتًا. يرجى المحاولة بعد قليل.',
  submitError: 'تعذّر إرسال استفسارك الآن. تحقق من البيانات وحاول مرة أخرى.',
  networkError: 'حدث خطأ في الشبكة أثناء إرسال استفسارك. حاول مرة أخرى.',
  unconfirmedReceiptError: 'تعذّر تأكيد الاستلام لعدم وصول رقم مرجعي صالح. بياناتك محفوظة، يرجى عدم تكرار الإرسال.',
  unconfirmedNetworkError: 'انقطع الاتصال وتعذّر تأكيد التسليم. بياناتك محفوظة، يرجى عدم تكرار الإرسال.',
  emptyValue: '—',
}

function getInquiryFlowCopy(locale: SiteLocale): InquiryFlowCopy {
  if (locale === 'ar') return AR_COPY
  if (locale === 'zh-CN') return ZH_CN_COPY
  if (locale === 'zh-TW') return ZH_TW_COPY
  return EN_COPY
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function sha256Short(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 12)
}

const INQUIRY_FLOW_CSS = [
  '.inquiry-flow-section { padding-block: clamp(1.5rem, 4vw, 3rem); }',
  '.inquiry-flow-shell { max-inline-size: 42rem; margin-inline: auto; min-inline-size: 0; }',
  '.inquiry-steps { list-style: none; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.5rem; margin: 0 0 1.5rem; padding: 0; }',
  '.inquiry-step-item { display: flex; align-items: center; gap: 0.4rem; padding: 0.5rem 0.65rem; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); font-size: 0.875rem; color: var(--color-text-muted); min-inline-size: 0; overflow-wrap: anywhere; }',
  '.inquiry-step-item[aria-current="step"] { border-color: var(--color-primary); background: var(--color-primary); color: var(--color-on-primary); font-weight: 600; }',
  '.inquiry-step-num { display: inline-grid; place-items: center; inline-size: 1.5rem; block-size: 1.5rem; flex: 0 0 auto; border-radius: 999px; border: 1px solid currentColor; font-size: 0.75rem; font-weight: 700; }',
  '.inquiry-panel { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-lg); padding: clamp(1rem, 3vw, 1.75rem); box-shadow: var(--shadow-card); }',
  '.inquiry-panel[hidden] { display: none; }',
  '.inquiry-intro { margin: 0 0 1.25rem; color: var(--color-text-muted); }',
  '.inquiry-field { display: flex; flex-direction: column; gap: 0.35rem; margin-block-end: 1rem; }',
  '.inquiry-field label { font-weight: 600; color: var(--color-text); }',
  '.inquiry-field input, .inquiry-field textarea { inline-size: 100%; max-inline-size: 100%; min-block-size: 44px; padding: 0.65rem 0.8rem; font: inherit; font-size: max(1rem, 1em); border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text); }',
  '.inquiry-field textarea { min-block-size: 6.5rem; resize: vertical; }',
  '.inquiry-consent { margin-block: 1rem 1.25rem; }',
  '.inquiry-consent-label { display: flex; align-items: flex-start; gap: 0.65rem; min-block-size: 44px; padding-block: 0.35rem; cursor: pointer; font-size: 0.9375rem; color: var(--color-text); }',
  '.inquiry-consent-label input[type="checkbox"] { inline-size: 1.25rem; block-size: 1.25rem; flex: 0 0 auto; margin-block-start: 0.15rem; accent-color: var(--color-primary); }',
  '.inquiry-actions { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-block-start: 1.25rem; }',
  '.inquiry-actions .btn { min-block-size: 44px; min-inline-size: 44px; display: inline-flex; align-items: center; justify-content: center; font: inherit; font-weight: 600; }',
  '.inquiry-summary { margin: 0; display: grid; gap: 0.75rem; }',
  '.inquiry-summary-row { padding: 0.75rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); overflow-wrap: anywhere; }',
  '.inquiry-summary-row dt { font-size: 0.8125rem; font-weight: 600; color: var(--color-text-muted); margin-block-end: 0.2rem; }',
  '.inquiry-summary-row dd { margin: 0; white-space: pre-wrap; color: var(--color-text); }',
  '.inquiry-ref-box { margin-block: 1rem; padding: 0.9rem 1rem; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-bg); }',
  '.inquiry-ref-label { display: block; font-size: 0.8125rem; color: var(--color-text-muted); margin-block-end: 0.25rem; }',
  '.inquiry-ref-value { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 1.05rem; font-weight: 700; overflow-wrap: anywhere; }',
  '.inquiry-turnstile { margin-block: 1rem 0; }',
  '.inquiry-turnstile[hidden] { display: none; }',
  '.inquiry-status { margin: 1rem 0 0; min-block-size: 1.5rem; font-size: 0.9375rem; color: var(--color-text); }',
  '.inquiry-status[data-state="error"], .inquiry-status[data-state="unconfirmed"] { padding: 0.65rem 0.85rem; border: 1px solid currentColor; border-radius: var(--radius-sm); background: var(--color-bg); font-weight: 500; }',
  '.inquiry-status[data-state="error"] { color: var(--color-danger); }',
  '@media (max-width: 30rem) { .inquiry-steps { grid-template-columns: 1fr; } .inquiry-actions .btn { inline-size: 100%; } }',
].join('\n')

function buildInquiryFlowJs(hasTurnstile: boolean): string {
  const loaderLines = hasTurnstile
    ? [
        '  var turnstileLoaded = false;',
        '  function loadTurnstileSdkOnce() {',
        '    if (turnstileLoaded || typeof document === "undefined" || !document.querySelector("[data-turnstile-container][data-sitekey]")) return;',
        '    if (document.querySelector("script[data-turnstile-sdk]") || document.querySelector(\'script[src*="challenges.cloudflare.com/turnstile/"]\')) {',
        '      turnstileLoaded = true;',
        '      return;',
        '    }',
        '    turnstileLoaded = true;',
        '    var s = document.createElement("script");',
        '    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";',
        '    s.async = true;',
        '    s.defer = true;',
        '    if (typeof s.setAttribute === "function") s.setAttribute("data-turnstile-sdk", "true");',
        '    if (document.head) document.head.appendChild(s);',
        '  }',
      ]
    : ['  function loadTurnstileSdkOnce() {}']

  return [
    '(function () {',
    '  "use strict";',
    ...loaderLines,
    '  document.querySelectorAll("[data-buyer-inquiry-flow]").forEach(function (root) {',
    '    var form = root.querySelector("form");',
    '    if (!form) return;',
    '    var stepEdit = root.querySelector(\'[data-step="edit"]\');',
    '    var stepReview = root.querySelector(\'[data-step="review"]\');',
    '    var stepSent = root.querySelector(\'[data-step="sent"]\');',
    '    var indicators = root.querySelectorAll("[data-step-indicator]");',
    '    var statusEl = root.querySelector("[data-inquiry-status]");',
    '    var refEl = root.querySelector("[data-inquiry-ref]");',
    '    var toReviewBtn = root.querySelector(\'[data-action="to-review"]\');',
    '    var toEditBtn = root.querySelector(\'[data-action="to-edit"]\');',
    '    var submitBtn = root.querySelector(\'[data-action="submit-inquiry"]\');',
    '    var tsWrap = root.querySelector("[data-inquiry-turnstile-wrap]");',
    '    var tsBox = form.querySelector("[data-turnstile-container][data-sitekey]");',
    '    var emptyVal = root.getAttribute("data-empty-value") || "—";',
    '    var currentIdempotencyKey = "";',
    '    var step1Controls = stepEdit ? stepEdit.querySelectorAll("input, textarea, select") : [];',
    '    step1Controls.forEach(function (ctrl) {',
    '      ctrl.setAttribute("aria-invalid", "false");',
    '    });',
    '    if (tsBox) {',
    '      form.addEventListener("focusin", loadTurnstileSdkOnce, { once: true });',
    '      form.addEventListener("pointerenter", loadTurnstileSdkOnce, { once: true });',
    '    }',
    '    function onFieldEdit(ev) {',
    '      var target = ev && ev.target;',
    '      var fieldName = target && typeof target.name === "string" ? target.name : "";',
    '      if (fieldName === "cf-turnstile-response" || fieldName === "turnstileToken") return;',
    '      currentIdempotencyKey = "";',
    '      if (target && typeof target.checkValidity === "function" && target.checkValidity()) {',
    '        target.setAttribute("aria-invalid", "false");',
    '      }',
    '    }',
    '    form.addEventListener("input", onFieldEdit);',
    '    form.addEventListener("change", onFieldEdit);',
    '    function ensureIdempotencyKey() {',
    '      if (currentIdempotencyKey) return currentIdempotencyKey;',
    '      if (typeof crypto === "object" && crypto && typeof crypto.randomUUID === "function") {',
    '        currentIdempotencyKey = crypto.randomUUID();',
    '      } else {',
    '        currentIdempotencyKey = "inq-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);',
    '      }',
    '      return currentIdempotencyKey;',
    '    }',
    '    function setStatus(msg, state) {',
    '      if (!statusEl) return;',
    '      statusEl.textContent = msg || "";',
    '      if (state) statusEl.setAttribute("data-state", state);',
    '      else statusEl.removeAttribute("data-state");',
    '    }',
    '    function setButtonsBusy(busy) {',
    '      if (submitBtn) submitBtn.disabled = busy;',
    '      if (toEditBtn) toEditBtn.disabled = busy;',
    '    }',
    '    function freshTurnstileCheck() {',
    '      if (tsBox && typeof window === "object" && window && window.turnstile && typeof window.turnstile.reset === "function") {',
    '        window.turnstile.reset(tsBox);',
    '      }',
    '    }',
    '    function errorMessageForStatus(code) {',
    '      if (code === 403) return root.getAttribute("data-msg-forbidden") || root.getAttribute("data-msg-error") || "";',
    '      if (code === 429) return root.getAttribute("data-msg-rate-limited") || root.getAttribute("data-msg-error") || "";',
    '      if (code === 503) return root.getAttribute("data-msg-unavailable") || root.getAttribute("data-msg-error") || "";',
    '      return root.getAttribute("data-msg-error") || "";',
    '    }',
    `    ${REFUSED_FIELD_JS}`,
    '    function showStep(name) {',
    '      var panels = { edit: stepEdit, review: stepReview, sent: stepSent };',
    '      Object.keys(panels).forEach(function (key) {',
    '        var panel = panels[key];',
    '        if (panel) panel.hidden = key !== name;',
    '      });',
    '      if (tsWrap) tsWrap.hidden = name === "sent";',
    '      indicators.forEach(function (item) {',
    '        if (item.getAttribute("data-step-indicator") === name) {',
    '          item.setAttribute("aria-current", "step");',
    '        } else {',
    '          item.removeAttribute("aria-current");',
    '        }',
    '      });',
    '      var targetPanel = panels[name];',
    '      var heading = targetPanel && targetPanel.querySelector("h1, h2");',
    '      if (heading) {',
    '        heading.setAttribute("tabindex", "-1");',
    '        heading.focus();',
    '      }',
    '    }',
    '    function readField(name) {',
    '      var el = form.elements.namedItem(name);',
    '      return el && typeof el.value === "string" ? el.value.trim() : "";',
    '    }',
    '    function validateStep1() {',
    '      var controls = stepEdit ? stepEdit.querySelectorAll("input, textarea, select") : [];',
    '      var firstInvalid = null;',
    '      for (var i = 0; i < controls.length; i++) {',
    '        var ctrl = controls[i];',
    '        if (typeof ctrl.checkValidity === "function" && !ctrl.checkValidity()) {',
    '          ctrl.setAttribute("aria-invalid", "true");',
    '          if (!firstInvalid) firstInvalid = ctrl;',
    '        } else {',
    '          ctrl.setAttribute("aria-invalid", "false");',
    '        }',
    '      }',
    '      if (firstInvalid) {',
    '        if (typeof firstInvalid.reportValidity === "function") firstInvalid.reportValidity();',
    '        firstInvalid.focus();',
    '        setStatus(root.getAttribute("data-msg-invalid") || "", "error");',
    '        return false;',
    '      }',
    '      setStatus("", "");',
    '      return true;',
    '    }',
    '    function syncReview() {',
    '      ["name", "email", "company", "country", "message"].forEach(function (field) {',
    "        var slot = root.querySelector('[data-review-field=\"' + field + '\"]');",
    '        if (slot) slot.textContent = readField(field) || emptyVal;',
    '      });',
    '    }',
    '    function extractVerifiedInquiryId(status, parsedOk, data) {',
    '      if (!parsedOk || !data || typeof data !== "object" || Array.isArray(data)) return "";',
    '      if (data.error !== undefined || data.code !== undefined) return "";',
    '      if (status === 202 && data.accepted === true && data.deduplicated === undefined && data.inquiryId === undefined) {',
    '        if (typeof data.receiptRef !== "string") return "";',
    '        var refTrimmed = data.receiptRef.trim();',
    '        return /^INQ-[0-9A-F]{16}$/.test(refTrimmed) ? refTrimmed : "";',
    '      }',
    '      var legalFirst = status === 201 && data.deduplicated === false;',
    '      var legalReplay = status === 200 && data.deduplicated === true;',
    '      if (!legalFirst && !legalReplay) return "";',
    '      if (typeof data.inquiryId !== "string") return "";',
    '      var trimmed = data.inquiryId.trim();',
    '      if (!trimmed || trimmed === emptyVal) return "";',
    '      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(trimmed)) return "";',
    '      if (/^(null|undefined|true|false|nan)$/i.test(trimmed)) return "";',
    '      if (data.status !== undefined && (typeof data.status !== "string" || !data.status.trim())) return "";',
    '      if (data.intentTier !== undefined && (typeof data.intentTier !== "string" || !data.intentTier.trim())) return "";',
    '      return trimmed;',
    '    }',
    '    if (toReviewBtn) {',
    '      toReviewBtn.addEventListener("click", function () {',
    '        if (!validateStep1()) return;',
    '        if (tsBox) loadTurnstileSdkOnce();',
    '        syncReview();',
    '        showStep("review");',
    '      });',
    '    }',
    '    if (toEditBtn) {',
    '      toEditBtn.addEventListener("click", function () {',
    '        setStatus("", "");',
    '        showStep("edit");',
    '      });',
    '    }',
    '    form.addEventListener("submit", function (ev) {',
    '      ev.preventDefault();',
    '      if (!validateStep1()) {',
    '        showStep("edit");',
    '        return;',
    '      }',
    '      var cfTurnstile = readField("cf-turnstile-response");',
    '      var turnstileToken = readField("turnstileToken");',
    '      if (tsBox && !cfTurnstile && !turnstileToken) {',
    '        loadTurnstileSdkOnce();',
    '        setStatus(root.getAttribute("data-msg-turnstile-required") || root.getAttribute("data-msg-error") || "", "error");',
    '        return;',
    '      }',
    '      setButtonsBusy(true);',
    '      setStatus(root.getAttribute("data-msg-sending") || "", "sending");',
    '      var buyerName = readField("name");',
    '      var buyerEmail = readField("email");',
    '      var companyVal = readField("company") || undefined;',
    '      var countryVal = readField("country") || undefined;',
    '      var messageVal = readField("message");',
    '      var landingPath = (typeof location === "object" && location && typeof location.pathname === "string" && location.pathname) ? location.pathname : undefined;',
    '      var payload = {',
    '        idempotencyKey: ensureIdempotencyKey(),',
    '        entryKind: "CONTACT_FORM",',
    '        buyerName: buyerName,',
    '        buyerEmail: buyerEmail,',
    '        companyName: companyVal,',
    '        name: buyerName,',
    '        email: buyerEmail,',
    '        company: companyVal,',
    '        country: countryVal,',
    '        message: messageVal,',
    '        landingPath: landingPath,',
    '        consent: true,',
    '        locale: root.getAttribute("data-locale") || "en"',
    '      };',
    '      if (cfTurnstile) payload["cf-turnstile-response"] = cfTurnstile;',
    '      else if (turnstileToken) payload.turnstileToken = turnstileToken;',
    '      fetch(form.getAttribute("action") || "/_api/inquiry", {',
    '        method: "POST",',
    '        headers: { "Content-Type": "application/json", "Accept": "application/json", "X-Inquiry-Receipt-Mode": "durable-ref" },',
    '        body: JSON.stringify(payload)',
    '      })',
    '        .then(function (res) {',
    '          return res.text().then(function (raw) {',
    '            if (!raw || !raw.trim()) {',
    '              return { ok: res.ok, status: res.status, parsedOk: false, data: null };',
    '            }',
    '            try {',
    '              return { ok: res.ok, status: res.status, parsedOk: true, data: JSON.parse(raw) };',
    '            } catch (_err) {',
    '              return { ok: res.ok, status: res.status, parsedOk: false, data: null };',
    '            }',
    '          });',
    '        })',
    '        .then(function (result) {',
    '          freshTurnstileCheck();',
    '          if (!result.ok) {',
    '            setButtonsBusy(false);',
    '            var refused = refusedField(form, result.data);',
    // the named field is on the first step
    '            if (refused) { showStep("edit"); var bad = form.querySelector("[aria-invalid=\\"true\\"]"); if (bad && bad.focus) bad.focus(); }',
    '            setStatus(refused || errorMessageForStatus(result.status), "error");',
    '            return;',
    '          }',
    '          var verifiedId = extractVerifiedInquiryId(result.status, result.parsedOk, result.data);',
    '          if (!verifiedId) {',
    '            setButtonsBusy(false);',
    '            if (refEl) refEl.textContent = emptyVal;',
    '            setStatus(root.getAttribute("data-msg-unconfirmed") || "", "unconfirmed");',
    '            return;',
    '          }',
    '          setButtonsBusy(false);',
    '          if (refEl) refEl.textContent = verifiedId;',
    '          setStatus("", "");',
    '          showStep("sent");',
    '        })',
    '        .catch(function () {',
    '          freshTurnstileCheck();',
    '          setButtonsBusy(false);',
    '          if (refEl) refEl.textContent = emptyVal;',
    '          setStatus(root.getAttribute("data-msg-network-unconfirmed") || root.getAttribute("data-msg-unconfirmed") || "", "unconfirmed");',
    '        });',
    '    });',
    '  });',
    '})();',
  ].join('\n')
}

let cachedPlainAssets: BuyerInquiryFlowAssets | null = null
let cachedTurnstileAssets: BuyerInquiryFlowAssets | null = null

export function getBuyerInquiryFlowAssets(opts?: { readonly hasTurnstile?: boolean }): BuyerInquiryFlowAssets {
  if (opts?.hasTurnstile) {
    if (!cachedTurnstileAssets) {
      const jsContent = buildInquiryFlowJs(true)
      cachedTurnstileAssets = {
        cssPath: `assets/inquiry-flow.${sha256Short(INQUIRY_FLOW_CSS)}.css`,
        cssContent: INQUIRY_FLOW_CSS,
        jsPath: `assets/inquiry-flow.${sha256Short(jsContent)}.js`,
        jsContent,
      }
    }
    return cachedTurnstileAssets
  }
  if (!cachedPlainAssets) {
    const jsContent = buildInquiryFlowJs(false)
    cachedPlainAssets = {
      cssPath: `assets/inquiry-flow.${sha256Short(INQUIRY_FLOW_CSS)}.css`,
      cssContent: INQUIRY_FLOW_CSS,
      jsPath: `assets/inquiry-flow.${sha256Short(jsContent)}.js`,
      jsContent,
    }
  }
  return cachedPlainAssets
}

export function renderBuyerInquiryFlowMainHtml(params: { readonly locale: SiteLocale; readonly homeHref: string; readonly turnstileSiteKey?: string }): {
  readonly title: string
  readonly description: string
  readonly mainHtml: string
} {
  const copy = getInquiryFlowCopy(params.locale)
  const safeTurnstileSiteKey = params.turnstileSiteKey?.trim() || ''
  const turnstileShellAttrs = safeTurnstileSiteKey
    ? ` data-msg-turnstile-required="${escapeHtml(copy.turnstileRequiredError)}" data-msg-forbidden="${escapeHtml(copy.forbiddenError)}" data-msg-rate-limited="${escapeHtml(copy.rateLimitedError)}" data-msg-unavailable="${escapeHtml(copy.unavailableError)}"`
    : ''
  const turnstileSectionHtml = safeTurnstileSiteKey
    ? `<div class="inquiry-turnstile" data-inquiry-turnstile-wrap="true"><div class="cf-turnstile" data-sitekey="${escapeHtml(safeTurnstileSiteKey)}" data-turnstile-container="true"></div></div>`
    : ''
  const mainHtml = [
    `<section class="inquiry-flow-section">`,
    `<div class="container inquiry-flow-shell" data-buyer-inquiry-flow="true" data-locale="${escapeHtml(params.locale)}" data-empty-value="${escapeHtml(copy.emptyValue)}" data-msg-sending="${escapeHtml(copy.sendingStatus)}" data-msg-invalid="${escapeHtml(copy.validationError)}" data-msg-error="${escapeHtml(copy.submitError)}" data-msg-network="${escapeHtml(copy.networkError)}" data-msg-unconfirmed="${escapeHtml(copy.unconfirmedReceiptError)}" data-msg-network-unconfirmed="${escapeHtml(copy.unconfirmedNetworkError)}"${turnstileShellAttrs}>`,
    `<ol class="inquiry-steps" aria-label="${escapeHtml(copy.pageTitle)}">`,
    `<li class="inquiry-step-item" data-step-indicator="edit" aria-current="step"><span class="inquiry-step-num" aria-hidden="true">1</span><span>${escapeHtml(copy.step1Label)}</span></li>`,
    `<li class="inquiry-step-item" data-step-indicator="review"><span class="inquiry-step-num" aria-hidden="true">2</span><span>${escapeHtml(copy.step2Label)}</span></li>`,
    `<li class="inquiry-step-item" data-step-indicator="sent"><span class="inquiry-step-num" aria-hidden="true">3</span><span>${escapeHtml(copy.step3Label)}</span></li>`,
    `</ol>`,
    `<form method="post" action="/_api/inquiry" novalidate>`,
    `<section class="inquiry-panel" data-step="edit">`,
    `<h1>${escapeHtml(copy.editHeading)}</h1>`,
    `<p class="inquiry-intro">${escapeHtml(copy.editIntro)}</p>`,
    `<div class="inquiry-field"><label for="inquiry-name">${escapeHtml(copy.nameLabel)} <span aria-hidden="true">*</span></label><input id="inquiry-name" name="name" type="text" required autocomplete="name" enterkeyhint="next"></div>`,
    `<div class="inquiry-field"><label for="inquiry-email">${escapeHtml(copy.emailLabel)} <span aria-hidden="true">*</span></label><input id="inquiry-email" name="email" type="email" required autocomplete="email" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="next"></div>`,
    `<div class="inquiry-field"><label for="inquiry-company">${escapeHtml(copy.companyLabel)}</label><input id="inquiry-company" name="company" type="text" autocomplete="organization" enterkeyhint="next"></div>`,
    `<div class="inquiry-field"><label for="inquiry-country">${escapeHtml(copy.countryLabel)}</label><input id="inquiry-country" name="country" type="text" autocomplete="country-name" enterkeyhint="next"></div>`,
    `<div class="inquiry-field"><label for="inquiry-message">${escapeHtml(copy.messageLabel)} <span aria-hidden="true">*</span></label><textarea id="inquiry-message" name="message" rows="4" required></textarea></div>`,
    `<div class="inquiry-consent"><label class="inquiry-consent-label" for="inquiry-consent"><input id="inquiry-consent" name="consent" type="checkbox" required><span>${escapeHtml(copy.consentLabel)}</span></label></div>`,
    `<div class="inquiry-actions"><button type="button" class="btn btn-primary" data-action="to-review">${escapeHtml(copy.toReviewButton)}</button></div>`,
    `</section>`,
    `<section class="inquiry-panel" data-step="review" hidden>`,
    `<h2>${escapeHtml(copy.reviewHeading)}</h2>`,
    `<p class="inquiry-intro">${escapeHtml(copy.reviewIntro)}</p>`,
    `<dl class="inquiry-summary">`,
    `<div class="inquiry-summary-row"><dt>${escapeHtml(copy.nameLabel)}</dt><dd data-review-field="name">${escapeHtml(copy.emptyValue)}</dd></div>`,
    `<div class="inquiry-summary-row"><dt>${escapeHtml(copy.emailLabel)}</dt><dd data-review-field="email">${escapeHtml(copy.emptyValue)}</dd></div>`,
    `<div class="inquiry-summary-row"><dt>${escapeHtml(copy.companyLabel)}</dt><dd data-review-field="company">${escapeHtml(copy.emptyValue)}</dd></div>`,
    `<div class="inquiry-summary-row"><dt>${escapeHtml(copy.countryLabel)}</dt><dd data-review-field="country">${escapeHtml(copy.emptyValue)}</dd></div>`,
    `<div class="inquiry-summary-row"><dt>${escapeHtml(copy.messageLabel)}</dt><dd data-review-field="message">${escapeHtml(copy.emptyValue)}</dd></div>`,
    `</dl>`,
    `<div class="inquiry-actions">`,
    `<button type="button" class="btn btn-secondary" data-action="to-edit">${escapeHtml(copy.editButton)}</button>`,
    `<button type="submit" class="btn btn-primary" data-action="submit-inquiry">${escapeHtml(copy.sendButton)}</button>`,
    `</div>`,
    `</section>`,
    turnstileSectionHtml,
    `<section class="inquiry-panel" data-step="sent" hidden>`,
    `<h2>${escapeHtml(copy.sentHeading)}</h2>`,
    `<p class="inquiry-intro">${escapeHtml(copy.sentIntro)}</p>`,
    `<div class="inquiry-ref-box"><span class="inquiry-ref-label">${escapeHtml(copy.referenceLabel)}</span><span class="inquiry-ref-value" data-inquiry-ref="true">${escapeHtml(copy.emptyValue)}</span></div>`,
    `<div class="inquiry-actions"><a class="btn btn-primary" href="${escapeHtml(params.homeHref)}">${escapeHtml(copy.returnHomeLabel)}</a></div>`,
    `</section>`,
    `<p class="inquiry-status" data-inquiry-status="true" role="status" aria-live="polite"></p>`,
    `</form>`,
    `</div>`,
    `</section>`,
  ]
    .filter(Boolean)
    .join('\n')

  return {
    title: copy.pageTitle,
    description: copy.pageDescription,
    mainHtml,
  }
}
