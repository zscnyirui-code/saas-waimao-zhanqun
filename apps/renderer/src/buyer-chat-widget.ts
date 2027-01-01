// P1-4（D5-BUYER-CHAT-WIDGET）：买家站 AI 客服浮窗与原生 <dialog> 面板（三语 en / zh-CN / zh-TW）。
// 对接同域 POST /_api/chat（4 种响应态：AI_ANSWER / LEAD_CAPTURE_PROMPT / HANDOFF_TO_COLLEAGUE / BUDGET_DEGRADED_LEAVE_MESSAGE）
// 与 POST /_api/inquiry（显式勾选同意留资，不推断同意），满足 D5-01 欧盟 AI 法强制披露与 C7-08 70 KB 脚本预算。

import { createHash } from 'node:crypto'
import type { SiteLocale } from '@platform/core'
import { limitInquiryFields, REFUSED_FIELD_JS } from './inquiry-field-limits.ts'
import { CHAT_LAUNCHER_CSS } from './storefront-css.ts'

export interface BuyerChatWidgetAssets {
  readonly cssPath: string
  readonly cssContent: string
  readonly jsPath: string
  readonly jsContent: string
}

interface ChatWidgetCopy {
  readonly launcherLabel: string
  readonly dialogTitle: string
  readonly closeLabel: string
  readonly aiDisclosure: string
  readonly welcomeMessage: string
  readonly inputLabel: string
  readonly inputPlaceholder: string
  readonly sendButton: string
  readonly sendingStatus: string
  readonly networkError: string
  readonly handoffNotice: string
  readonly leadHeading: string
  readonly leadNameLabel: string
  readonly leadEmailLabel: string
  readonly leadCompanyLabel: string
  readonly leadMessageLabel: string
  readonly leadConsentLabel: string
  readonly leadSubmitButton: string
  readonly leadValidationError: string
  readonly leadSuccessPrefix: string
  readonly leadTurnstileRequired: string
  readonly leadTurnstileFailed: string
  readonly leadSubmitError: string
  readonly leadNetworkError: string
}

const EN_COPY: ChatWidgetCopy = {
  launcherLabel: 'AI Assistant',
  dialogTitle: 'AI Trade Assistant',
  closeLabel: 'Close chat',
  aiDisclosure: 'AI Disclosure: You are chatting with an AI assistant. Replies are strictly based on published company and product facts.',
  welcomeMessage: 'Ask about product specifications, certifications, or MOQ. For custom quotes, we can connect you with our export team.',
  inputLabel: 'Your message',
  inputPlaceholder: 'Ask about specs, MOQ, certifications…',
  sendButton: 'Send',
  sendingStatus: 'Thinking…',
  networkError: 'Network error. Please try again or leave a message below.',
  handoffNotice: 'A human export specialist will follow up with you directly.',
  leadHeading: 'Leave your details for our export team',
  leadNameLabel: 'Full name',
  leadEmailLabel: 'Business email',
  leadCompanyLabel: 'Company (optional)',
  leadMessageLabel: 'Inquiry details',
  leadConsentLabel: 'I explicitly consent to the processing of my business contact details to respond to this inquiry.',
  leadSubmitButton: 'Submit inquiry',
  leadValidationError: 'Please fill in your name, business email, message, and check the consent box.',
  leadSuccessPrefix: 'Inquiry submitted. Reference: ',
  leadTurnstileRequired: 'Please complete the human verification check before submitting.',
  leadTurnstileFailed: 'The human verification expired or was not accepted. Please complete it again and resubmit.',
  leadSubmitError: 'Unable to submit your inquiry right now. Please verify your entries and try again.',
  leadNetworkError: 'Network error while submitting your inquiry. Please try again.',
}

const ZH_CN_COPY: ChatWidgetCopy = {
  launcherLabel: 'AI 客服',
  dialogTitle: '站内 AI 客服',
  closeLabel: '关闭客服窗口',
  aiDisclosure: 'AI 披露：您正在与人工智能客服对话，回复仅基于已公开的企业与产品事实信息。',
  welcomeMessage: '欢迎咨询产品规格、认证或起订量；涉及具体报价与定制需求时可留下联系方式由外贸专员跟进。',
  inputLabel: '输入您的问题',
  inputPlaceholder: '咨询规格、认证、起订量…',
  sendButton: '发送',
  sendingStatus: '正在回复…',
  networkError: '网络异常，请重试或直接留言。',
  handoffNotice: '已为您转接人工外贸专员跟进。',
  leadHeading: '留下联系方式，由外贸专员为您报价',
  leadNameLabel: '联系人姓名',
  leadEmailLabel: '商务邮箱',
  leadCompanyLabel: '公司名称（选填）',
  leadMessageLabel: '采购需求说明',
  leadConsentLabel: '我明确同意供应商为回复本次询盘处理我提交的商务联系方式。',
  leadSubmitButton: '提交留言',
  leadValidationError: '请填写姓名、商务邮箱、需求说明，并勾选明确同意项。',
  leadSuccessPrefix: '留言已提交，回执编号：',
  leadTurnstileRequired: '请先完成人机验证后再提交。',
  leadTurnstileFailed: '人机验证已过期或未通过，请重新验证后再提交。',
  leadSubmitError: '留言提交失败，请检查填写信息后重试。',
  leadNetworkError: '网络异常，留言未能发送，请重试。',
}

const ZH_TW_COPY: ChatWidgetCopy = {
  launcherLabel: 'AI 客服',
  dialogTitle: '站內 AI 客服',
  closeLabel: '關閉客服視窗',
  aiDisclosure: 'AI 揭露：您正在與人工智慧客服對話，回覆僅基於已公開的企業與產品事實資訊。',
  welcomeMessage: '歡迎詢問產品規格、認證或起訂量；涉及具體報價與客製需求時可留下聯絡方式由外貿專員跟進。',
  inputLabel: '輸入您的問題',
  inputPlaceholder: '詢問規格、認證、起訂量…',
  sendButton: '送出',
  sendingStatus: '正在回覆…',
  networkError: '網路異常，請重試或直接留言。',
  handoffNotice: '已為您轉接真人外貿專員跟進。',
  leadHeading: '留下聯絡方式，由外貿專員為您報價',
  leadNameLabel: '聯絡人姓名',
  leadEmailLabel: '商務信箱',
  leadCompanyLabel: '公司名稱（選填）',
  leadMessageLabel: '採購需求說明',
  leadConsentLabel: '我明確同意供應商為回覆本次詢價處理我提交的商務聯絡方式。',
  leadSubmitButton: '送出留言',
  leadValidationError: '請填寫姓名、商務信箱、需求說明，並勾選明確同意項。',
  leadSuccessPrefix: '留言已送出，回執編號：',
  leadTurnstileRequired: '請先完成人機驗證後再提交。',
  leadTurnstileFailed: '人機驗證已過期或未通過，請重新驗證後再提交。',
  leadSubmitError: '留言送出失敗，請檢查填寫資訊後重試。',
  leadNetworkError: '網路異常，留言未能送出，請重試。',
}

export function getBuyerChatWidgetCopy(locale: SiteLocale): ChatWidgetCopy {
  if (locale === 'zh-CN') return ZH_CN_COPY
  if (locale === 'zh-TW') return ZH_TW_COPY
  return EN_COPY
}

function sha256Short(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 12)
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

const BUYER_CHAT_WIDGET_CSS = [
  ...CHAT_LAUNCHER_CSS,
  '.buyer-chat-fab { position: fixed; inset-inline-end: 1.25rem; inset-block-end: 1.25rem; z-index: 30; min-block-size: 48px; padding: 0.7rem 1.2rem; border-radius: 999px; border: 1px solid transparent; background: var(--color-primary); color: var(--color-on-primary); font: inherit; font-weight: 600; cursor: pointer; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.22); }',
  '.buyer-chat-fab:hover { filter: brightness(1.06); }',
  'dialog.buyer-chat-dialog { width: min(100% - 1.5rem, 26rem); max-height: min(85dvh, 42rem); padding: 0; border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-bg); color: var(--color-text); box-shadow: 0 18px 48px rgba(15, 23, 42, 0.28); }',
  'dialog.buyer-chat-dialog[open] { display: flex; flex-direction: column; }',
  'dialog.buyer-chat-dialog:modal { overscroll-behavior: contain; }',
  'dialog.buyer-chat-dialog::backdrop { background: rgba(15, 23, 42, 0.45); overflow: hidden; overscroll-behavior: contain; }',
  '.buyer-chat-header { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; padding: 0.9rem 1rem; border-bottom: 1px solid var(--color-border); background: var(--color-surface); }',
  '.buyer-chat-header h2 { margin: 0; font-size: 1rem; }',
  '.buyer-chat-close { min-width: 36px; min-height: 36px; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text); cursor: pointer; font-weight: 600; }',
  '.buyer-chat-disclosure { margin: 0; padding: 0.6rem 1rem; font-size: 0.82rem; line-height: 1.45; background: var(--color-surface); color: var(--color-text-muted); border-bottom: 1px solid var(--color-border); }',
  '.buyer-chat-body { flex: 1 1 auto; overflow-y: auto; padding: 0.9rem 1rem; display: flex; flex-direction: column; gap: 0.75rem; }',
  '.buyer-chat-messages { display: flex; flex-direction: column; gap: 0.6rem; }',
  '.buyer-chat-msg { margin: 0; padding: 0.65rem 0.8rem; border-radius: var(--radius-md); font-size: 0.92rem; line-height: 1.5; max-width: 90%; word-break: break-word; }',
  '.buyer-chat-msg-assistant { align-self: flex-start; background: var(--color-surface); border: 1px solid var(--color-border); color: var(--color-text); }',
  '.buyer-chat-msg-visitor { align-self: flex-end; background: var(--color-primary); color: var(--color-on-primary); }',
  '.buyer-chat-handoff { margin: 0; padding: 0.6rem 0.8rem; border-radius: var(--radius-sm); border: 1px solid var(--color-primary); background: var(--color-surface); font-size: 0.88rem; font-weight: 500; }',
  '.buyer-chat-handoff[hidden], .buyer-chat-lead[hidden] { display: none; }',
  '.buyer-chat-lead { padding: 0.85rem; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); }',
  '.buyer-chat-lead h3 { margin: 0 0 0.65rem; font-size: 0.95rem; }',
  '.buyer-chat-lead-field { display: flex; flex-direction: column; gap: 0.25rem; margin-bottom: 0.6rem; font-size: 0.85rem; }',
  '.buyer-chat-lead-field input, .buyer-chat-lead-field textarea { min-block-size: 40px; padding: 0.5rem 0.65rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text); font: inherit; }',
  '.buyer-chat-consent { display: flex; align-items: flex-start; gap: 0.5rem; margin: 0.6rem 0 0.75rem; font-size: 0.82rem; line-height: 1.4; }',
  '.buyer-chat-consent input { margin-top: 0.2rem; flex: 0 0 auto; }',
  '.buyer-chat-footer { padding: 0.75rem 1rem; border-top: 1px solid var(--color-border); background: var(--color-surface); }',
  '.buyer-chat-form { display: flex; gap: 0.5rem; align-items: center; }',
  '.buyer-chat-form input { flex: 1 1 auto; min-width: 0; min-block-size: 44px; padding: 0.55rem 0.75rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text); font: inherit; }',
  '.buyer-chat-form button { flex: none; white-space: nowrap; }',
  '.buyer-chat-status { margin: 0.4rem 0 0; min-height: 1.2em; font-size: 0.82rem; color: var(--color-text-muted); }',
  '.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }',
].join('\n')

const BUYER_CHAT_WIDGET_JS = [
  '(function () {',
  '  "use strict";',
  `  ${REFUSED_FIELD_JS}`,
  '  document.querySelectorAll("[data-buyer-chat-widget]").forEach(function (root) {',
  '    var dialog = root.querySelector("dialog");',
  '    if (!dialog) return;',
  '    var storageKey = "buyer-chat-key";',
  '    var sessionId = "";',
  '    try { sessionId = window.localStorage.getItem(storageKey) || ""; } catch (e) { sessionId = ""; }',
  '    var returning = sessionId !== "";',
  '    function randomPart() {',
  '      try { return Array.prototype.join.call(window.crypto.getRandomValues(new Uint32Array(4)), "-"); } catch (e) {}',
  '      return Math.random().toString(36).slice(2, 8);',
  '    }',
  '    if (!returning) sessionId = "chat-" + Date.now() + "-" + randomPart();',
  '    var shown = {};',
  '    var pollTimer = 0;',
  '    var factsRaw = root.getAttribute("data-published-facts") || "[]";',
  '    var publishedFactsSummary = [];',
  '    try {',
  '      var parsedFacts = JSON.parse(factsRaw);',
  '      if (Array.isArray(parsedFacts)) publishedFactsSummary = parsedFacts;',
  '    } catch (e) {',
  '      publishedFactsSummary = [];',
  '    }',
  '    var messagesEl = dialog.querySelector("[data-chat-messages]");',
  '    var handoffEl = dialog.querySelector("[data-chat-handoff]");',
  '    var chatForm = dialog.querySelector("[data-chat-form]");',
  '    var chatInput = dialog.querySelector("[data-chat-input]");',
  '    var chatSendBtn = dialog.querySelector("[data-chat-send]");',
  '    var chatStatus = dialog.querySelector("[data-chat-status]");',
  '    var leadSection = dialog.querySelector("[data-chat-lead-section]");',
  '    var leadForm = dialog.querySelector("[data-chat-lead-form]");',
  '    var leadStatus = dialog.querySelector("[data-lead-status]");',
  '    var lastVisitorMessage = "";',
  '    var leadHandoffToken = "";',
  '    var tsBox = leadForm ? leadForm.querySelector("[data-turnstile-container][data-sitekey]") : null;',
  // 与询盘表单同样按需加载；页面上已有脚本就不再加
  '    function loadTurnstile() {',
  '      if ((!tsBox && !startBox) || document.querySelector(\'script[src*="challenges.cloudflare.com/turnstile/"]\')) return;',
  '      var s = document.createElement("script");',
  '      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";',
  '      s.async = true;',
  '      s.defer = true;',
  '      s.setAttribute("data-turnstile-sdk", "true");',
  '      document.head.appendChild(s);',
  '    }',
  // 令牌只能用一次：每次提交后都换一个新的
  '    function resetTurnstile() {',
  '      if (tsBox && window.turnstile && typeof window.turnstile.reset === "function") window.turnstile.reset(tsBox);',
  '    }',
  '    var currentLeadIdemKey = "";',
  // the first message of a conversation carries its own check
  '    var startBox = dialog.querySelector("[data-chat-start-check]");',
  '    var hasConversation = false;',
  '    function markConversation() {',
  '      hasConversation = true;',
  '      if (startBox) startBox.hidden = true;',
  '    }',
  '    function openDialog() {',
  '      if (!dialog.open && typeof dialog.showModal === "function") dialog.showModal();',
  '    }',
  '    function closeDialog() {',
  '      if (dialog.open && typeof dialog.close === "function") dialog.close();',
  '    }',
  '    var supportsInvoker = typeof HTMLButtonElement !== "undefined" && ("commandForElement" in HTMLButtonElement.prototype);',
  '    if (!supportsInvoker) {',
  '      document.querySelectorAll("[data-chat-open]").forEach(function (btn) {',
  '        btn.addEventListener("click", openDialog);',
  '      });',
  '      dialog.querySelectorAll("[data-chat-close]").forEach(function (btn) {',
  '        btn.addEventListener("click", closeDialog);',
  '      });',
  '    }',
  '    if (typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {',
  '      var pressedOutside = false;',
  '      function isOutside(ev) {',
  '        if (typeof dialog.getBoundingClientRect !== "function") return false;',
  '        var r = dialog.getBoundingClientRect();',
  '        return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;',
  '      }',
  '      dialog.addEventListener("pointerdown", function (ev) { pressedOutside = isOutside(ev); });',
  '      dialog.addEventListener("pointerup", function (ev) { if (pressedOutside && isOutside(ev)) closeDialog(); });',
  '    }',
  '    function appendMessage(role, text, mode, aiDisclosureIncluded) {',
  '      if (!messagesEl) return;',
  '      var p = document.createElement("p");',
  '      p.setAttribute("class", role === "visitor" ? "buyer-chat-msg buyer-chat-msg-visitor" : "buyer-chat-msg buyer-chat-msg-assistant");',
  '      if (mode) p.setAttribute("data-chat-mode", String(mode));',
  '      if (typeof aiDisclosureIncluded === "boolean") p.setAttribute("data-ai-disclosure-included", aiDisclosureIncluded ? "true" : "false");',
  '      p.textContent = String(text || "");',
  '      messagesEl.appendChild(p);',
  '    }',
  '    function loadHistory(restore) {',
  '      return fetch("/_api/chat", {',
  '        method: "POST",',
  '        headers: { "content-type": "application/json", accept: "application/json" },',
  '        body: JSON.stringify({ sessionId: sessionId, action: "history" })',
  '      })',
  '        .then(function (res) { return res.ok ? res.json() : null; })',
  '        .then(function (data) {',
  '          if (!data || !Array.isArray(data.messages)) return;',
  '          if (data.messages.length) markConversation();',
  '          data.messages.forEach(function (m) {',
  '            if (shown[m.id]) return;',
  '            shown[m.id] = true;',
  '            if (restore || m.from === "team") appendMessage(m.from === "visitor" ? "visitor" : "assistant", m.text, m.from === "team" ? "TEAM_REPLY" : null, null);',
  '          });',
  '        })',
  '        .catch(function () {});',
  '    }',
  '    function startPolling() {',
  '      if (pollTimer) return;',
  '      pollTimer = window.setInterval(function () { if (dialog.open) loadHistory(false); }, 5000);',
  '    }',
  '    if (returning) {',
  '      loadHistory(true).then(startPolling);',
  '    }',
  '    function revealLeadForm(mode) {',
  '      if (!leadSection) return;',
  '      leadSection.hidden = false;',
  '      loadTurnstile();',
  '      leadSection.setAttribute("data-lead-mode", String(mode));',
  '      if (leadForm) {',
  '        var msgField = leadForm.querySelector("[name=\\"message\\"]");',
  '        if (msgField && !msgField.value && lastVisitorMessage) {',
  '          msgField.value = lastVisitorMessage;',
  '        }',
  '      }',
  '    }',
  '    if (chatForm && chatInput) {',
  '      chatInput.addEventListener("focus", function () { if (startBox && !hasConversation) loadTurnstile(); });',
  '      chatForm.addEventListener("submit", function (ev) {',
  '        ev.preventDefault();',
  '        var visitorMessage = String(chatInput.value || "").trim();',
  '        if (!visitorMessage) return;',
  '        var startEl = startBox && !hasConversation ? startBox.querySelector("[name=\\"cf-turnstile-response\\"]") : null;',
  '        var startToken = startEl ? String(startEl.value || "").trim() : "";',
  '        if (startBox && !hasConversation && !startToken) {',
  '          loadTurnstile();',
  '          if (chatStatus) chatStatus.textContent = root.getAttribute("data-msg-turnstile-required") || "";',
  '          return;',
  '        }',
  '        lastVisitorMessage = visitorMessage;',
  '        chatInput.value = "";',
  '        appendMessage("visitor", visitorMessage, null, null);',
  '        if (chatSendBtn) chatSendBtn.disabled = true;',
  '        if (chatStatus) chatStatus.textContent = root.getAttribute("data-msg-sending") || "";',
  '        var chatPayload = {',
  '          sessionId: sessionId,',
  '          visitorMessage: visitorMessage,',
  '          publishedFactsSummary: publishedFactsSummary,',
  '          locale: root.getAttribute("data-locale"),',
  '          pagePath: (typeof window !== "undefined" && window.location && window.location.pathname) || "/"',
  '        };',
  '        if (startToken) chatPayload["cf-turnstile-response"] = startToken;',
  '        fetch("/_api/chat", {',
  '          method: "POST",',
  '          headers: { "content-type": "application/json", accept: "application/json" },',
  '          body: JSON.stringify(chatPayload)',
  '        })',
  '          .then(function (res) {',
  '            return res.json().catch(function () { return {}; }).then(function (data) {',
  '              return { ok: res.ok, status: res.status, data: data };',
  '            });',
  '          })',
  '          .then(function (result) {',
  '            if (chatSendBtn) chatSendBtn.disabled = false;',
  '            if (chatStatus) chatStatus.textContent = "";',
  '            if (result.ok && result.data && result.data.stored) markConversation();',
  // a token works once
  '            if (startBox && !hasConversation && window.turnstile && typeof window.turnstile.reset === "function") window.turnstile.reset(startBox);',
  '            if (!result.ok || !result.data) {',
  '              if (result.status === 403) { chatInput.value = visitorMessage; if (chatStatus) chatStatus.textContent = root.getAttribute("data-msg-turnstile-failed") || ""; return; }',
  '              if (chatStatus) chatStatus.textContent = root.getAttribute("data-msg-network") || "Error";',
  '              return;',
  '            }',
  '            var mode = String(result.data.mode || "AI_ANSWER");',
  '            var replyText = String(result.data.replyText || "");',
  '            var disclosed = Boolean(result.data.aiDisclosureIncluded);',
  '            if (replyText) appendMessage("assistant", replyText, mode, disclosed);',
  '            if (result.data.stored) {',
  '              try { window.localStorage.setItem(storageKey, sessionId); } catch (e) {}',
  '              loadHistory(false).then(startPolling);',
  '            }',
  '            if (mode === "LEAD_CAPTURE_PROMPT" || mode === "BUDGET_DEGRADED_LEAVE_MESSAGE") {',
  '              if (typeof result.data.leadHandoffToken === "string" && result.data.leadHandoffToken.trim()) {',
  '                leadHandoffToken = result.data.leadHandoffToken.trim();',
  '              }',
  '              revealLeadForm(mode);',
  '            } else if (mode === "HANDOFF_TO_COLLEAGUE") {',
  '              if (handoffEl) handoffEl.hidden = false;',
  '            }',
  '          })',
  '          .catch(function () {',
  '            if (chatSendBtn) chatSendBtn.disabled = false;',
  '            if (chatStatus) chatStatus.textContent = root.getAttribute("data-msg-network") || "Network error";',
  '          });',
  '      });',
  '    }',
  '    if (leadForm) {',
  '      if (typeof leadForm.addEventListener === "function") {',
  '        leadForm.addEventListener("input", function () { currentLeadIdemKey = ""; });',
  '        leadForm.addEventListener("change", function () { currentLeadIdemKey = ""; });',
  '      }',
  '      leadForm.addEventListener("submit", function (ev) {',
  '        ev.preventDefault();',
  '        var nameEl = leadForm.querySelector("[name=\\"buyerName\\"]");',
  '        var emailEl = leadForm.querySelector("[name=\\"buyerEmail\\"]");',
  '        var companyEl = leadForm.querySelector("[name=\\"companyName\\"]");',
  '        var msgEl = leadForm.querySelector("[name=\\"message\\"]");',
  '        var consentEl = leadForm.querySelector("[name=\\"consent\\"]");',
  '        var submitBtn = leadForm.querySelector("[data-lead-submit]");',
  '        var buyerName = nameEl ? String(nameEl.value || "").trim() : "";',
  '        var buyerEmail = emailEl ? String(emailEl.value || "").trim() : "";',
  '        var companyName = companyEl ? String(companyEl.value || "").trim() : "";',
  '        var message = msgEl ? String(msgEl.value || "").trim() : "";',
  '        var hasExplicitConsent = Boolean(consentEl && consentEl.checked === true);',
  '        if (!buyerName || !buyerEmail || !message || !hasExplicitConsent) {',
  '          if (leadStatus) leadStatus.textContent = root.getAttribute("data-msg-lead-invalid") || "Required fields and consent are missing.";',
  '          return;',
  '        }',
  '        var tsEl = tsBox ? leadForm.querySelector("[name=\\"cf-turnstile-response\\"]") : null;',
  '        var tsToken = tsEl ? String(tsEl.value || "").trim() : "";',
  '        if (tsBox && !tsToken) {',
  '          loadTurnstile();',
  '          if (leadStatus) leadStatus.textContent = root.getAttribute("data-msg-turnstile-required") || "";',
  '          return;',
  '        }',
  '        if (submitBtn) submitBtn.disabled = true;',
  '        if (!currentLeadIdemKey) {',
  '          currentLeadIdemKey = "chat-lead-" + Date.now() + "-" + randomPart();',
  '        }',
  '        var payload = {',
  '          idempotencyKey: currentLeadIdemKey,',
  '          entryKind: "AI_CHAT_HANDOFF",',
  '          sessionId: sessionId,',
  '          leadHandoffToken: leadHandoffToken || undefined,',
  '          buyerName: buyerName,',
  '          buyerEmail: buyerEmail,',
  '          companyName: companyName || undefined,',
  '          message: message,',
  '          consent: true,',
  '          landingPath: (typeof window !== "undefined" && window.location && window.location.pathname) ? window.location.pathname : "/"',
  '        };',
  '        if (tsToken) payload["cf-turnstile-response"] = tsToken;',
  '        fetch(leadForm.getAttribute("action") || "/_api/inquiry", {',
  '          method: "POST",',
  '          headers: { "content-type": "application/json", accept: "application/json", "x-inquiry-receipt-mode": "durable-ref" },',
  '          body: JSON.stringify(payload)',
  '        })',
  '          .then(function (res) {',
  '            return res.json().then(',
  '              function (data) { return { ok: res.ok, status: res.status, parsedOk: true, data: data }; },',
  '              function () { return { ok: res.ok, status: res.status, parsedOk: false, data: null }; }',
  '            );',
  '          })',
  '          .then(function (result) {',
  '            if (submitBtn) submitBtn.disabled = false;',
  '            resetTurnstile();',
  '            var validStatus = result.status === 200 || result.status === 201;',
  '            var rawRef = (result.parsedOk && result.data && typeof result.data === "object" && result.data.error === undefined && result.data.code === undefined)',
  '              ? (result.data.inquiryId || (result.data.data && result.data.data.inquiryId) || "")',
  '              : "";',
  '            var refId = typeof rawRef === "string" ? rawRef.trim() : "";',
  // 线上（数据库）路径受理询盘回 202 加回执编号，不带内部询盘号；缺回执一律仍按失败提示。
  '            if (result.status === 202 && result.parsedOk && result.data && result.data.accepted === true && typeof result.data.receiptRef === "string") {',
  '              refId = result.data.receiptRef.trim();',
  '              validStatus = true;',
  '            }',
  '            if (!result.ok || !validStatus || !refId) {',
  '              if (leadStatus) {',
  '                leadStatus.textContent = refusedField(leadForm, result.data) || root.getAttribute(tsBox && result.status === 403 ? "data-msg-turnstile-failed" : "data-msg-lead-error") || "Error";',
  '                if (typeof leadStatus.removeAttribute === "function") leadStatus.removeAttribute("data-inquiry-id");',
  '              }',
  '              return;',
  '            }',
  '            var prefix = root.getAttribute("data-msg-lead-success") || "Submitted: ";',
  '            if (leadStatus) {',
  '              leadStatus.textContent = prefix + refId;',
  '              if (typeof leadStatus.setAttribute === "function") leadStatus.setAttribute("data-inquiry-id", refId);',
  '            }',
  '          })',
  '          .catch(function () {',
  '            if (submitBtn) submitBtn.disabled = false;',
  '            resetTurnstile();',
  '            if (leadStatus) {',
  '              leadStatus.textContent = root.getAttribute("data-msg-lead-network") || "Network error";',
  '              if (typeof leadStatus.removeAttribute === "function") leadStatus.removeAttribute("data-inquiry-id");',
  '            }',
  '          });',
  '      });',
  '    }',
  '  });',
  '})();',
].join('\n')

// Only for a site with a right-to-left language: an Arabic or Hebrew letter makes the whole message run right to left,
// also when it starts with a Latin word ("CE ..."). Other sites keep the script byte for byte.
const APPEND = '      messagesEl.appendChild(p);'
const BUYER_CHAT_WIDGET_RTL_JS = BUYER_CHAT_WIDGET_JS.replace(
  APPEND,
  `      p.setAttribute("dir", /(?=\\p{L})[\\p{Script=Arabic}\\p{Script=Hebrew}]/u.test(p.textContent) ? "rtl" : "ltr");\n${APPEND}`,
)

export function getBuyerChatWidgetAssets(rtlSite = false): BuyerChatWidgetAssets {
  const js = rtlSite ? BUYER_CHAT_WIDGET_RTL_JS : BUYER_CHAT_WIDGET_JS
  return {
    cssPath: `assets/buyer-chat-widget.${sha256Short(BUYER_CHAT_WIDGET_CSS)}.css`,
    cssContent: BUYER_CHAT_WIDGET_CSS,
    jsPath: `assets/buyer-chat-widget.${sha256Short(js)}.js`,
    jsContent: js,
  }
}

export interface RenderBuyerChatWidgetParams {
  readonly locale: SiteLocale
  readonly launcherLabel?: string
  readonly welcomeMessage?: string
  readonly publishedFactsSummary?: readonly string[]
  readonly turnstileSiteKey?: string
}

export function renderBuyerChatWidgetHtml(params: RenderBuyerChatWidgetParams): string {
  const copy = getBuyerChatWidgetCopy(params.locale)
  const launcherText = params.launcherLabel?.trim() || copy.launcherLabel
  const welcomeText = params.welcomeMessage?.trim() || copy.welcomeMessage
  const factsJson = JSON.stringify((params.publishedFactsSummary ?? []).slice(0, 20))

  return limitInquiryFields(
    [
      `<div class="buyer-chat-root" data-buyer-chat-widget="true" data-locale="${escapeHtml(params.locale)}" data-published-facts="${escapeHtml(factsJson)}" data-msg-sending="${escapeHtml(copy.sendingStatus)}" data-msg-network="${escapeHtml(copy.networkError)}" data-msg-lead-invalid="${escapeHtml(copy.leadValidationError)}" data-msg-lead-success="${escapeHtml(copy.leadSuccessPrefix)}" data-msg-lead-error="${escapeHtml(copy.leadSubmitError)}" data-msg-lead-network="${escapeHtml(copy.leadNetworkError)}" data-msg-turnstile-required="${escapeHtml(copy.leadTurnstileRequired)}" data-msg-turnstile-failed="${escapeHtml(copy.leadTurnstileFailed)}">`,
      `<button type="button" class="buyer-chat-fab" data-chat-open="true" command="show-modal" commandfor="buyer-chat-dialog">${escapeHtml(launcherText)}</button>`,
      `<dialog id="buyer-chat-dialog" class="buyer-chat-dialog" aria-labelledby="buyer-chat-title" closedby="any">`,
      `<div class="buyer-chat-header">`,
      `<h2 id="buyer-chat-title">${escapeHtml(copy.dialogTitle)}</h2>`,
      `<button type="button" class="buyer-chat-close" data-chat-close="true" command="close" commandfor="buyer-chat-dialog" aria-label="${escapeHtml(copy.closeLabel)}">&times;</button>`,
      `</div>`,
      `<p class="buyer-chat-disclosure" data-ai-disclosure="true">${escapeHtml(copy.aiDisclosure)}</p>`,
      `<div class="buyer-chat-body">`,
      `<div class="buyer-chat-messages" data-chat-messages="true" role="log" aria-live="polite">`,
      `<p class="buyer-chat-msg buyer-chat-msg-assistant" data-chat-welcome="true">${escapeHtml(welcomeText)}</p>`,
      `</div>`,
      `<p class="buyer-chat-handoff" data-chat-handoff="true" role="status" aria-live="polite" hidden>${escapeHtml(copy.handoffNotice)}</p>`,
      `<section class="buyer-chat-lead" data-chat-lead-section="true" hidden>`,
      `<h3>${escapeHtml(copy.leadHeading)}</h3>`,
      `<form method="post" action="/_api/inquiry" data-chat-lead-form="true" novalidate>`,
      `<div class="buyer-chat-lead-field"><label for="buyer-chat-lead-name">${escapeHtml(copy.leadNameLabel)} <span aria-hidden="true">*</span></label><input id="buyer-chat-lead-name" name="buyerName" type="text" required autocomplete="name"></div>`,
      `<div class="buyer-chat-lead-field"><label for="buyer-chat-lead-email">${escapeHtml(copy.leadEmailLabel)} <span aria-hidden="true">*</span></label><input id="buyer-chat-lead-email" name="buyerEmail" type="email" required autocomplete="email" autocorrect="off" autocapitalize="none" spellcheck="false"></div>`,
      `<div class="buyer-chat-lead-field"><label for="buyer-chat-lead-company">${escapeHtml(copy.leadCompanyLabel)}</label><input id="buyer-chat-lead-company" name="companyName" type="text" autocomplete="organization"></div>`,
      `<div class="buyer-chat-lead-field"><label for="buyer-chat-lead-message">${escapeHtml(copy.leadMessageLabel)} <span aria-hidden="true">*</span></label><textarea id="buyer-chat-lead-message" name="message" rows="3" required></textarea></div>`,
      `<label class="buyer-chat-consent" for="buyer-chat-lead-consent"><input id="buyer-chat-lead-consent" name="consent" type="checkbox" required><span>${escapeHtml(copy.leadConsentLabel)}</span></label>`,
      // 与站内询盘表单同一个站点密钥；没配密钥就不放组件
      params.turnstileSiteKey
        ? `<div class="cf-turnstile" data-sitekey="${escapeHtml(params.turnstileSiteKey)}" data-turnstile-container="true" data-size="flexible"></div>`
        : '',
      `<button type="submit" class="btn btn-primary" data-lead-submit="true">${escapeHtml(copy.leadSubmitButton)}</button>`,
      `<p class="buyer-chat-status" data-lead-status="true" role="status" aria-live="polite"></p>`,
      `</form>`,
      `</section>`,
      `</div>`,
      `<div class="buyer-chat-footer">`,
      params.turnstileSiteKey
        ? `<div class="cf-turnstile" data-sitekey="${escapeHtml(params.turnstileSiteKey)}" data-turnstile-container="true" data-chat-start-check="true" data-size="flexible"></div>`
        : '',
      `<form class="buyer-chat-form" data-chat-form="true" novalidate>`,
      `<label class="sr-only" for="buyer-chat-input">${escapeHtml(copy.inputLabel)}</label>`,
      `<input id="buyer-chat-input" name="visitorMessage" data-chat-input="true" type="text" placeholder="${escapeHtml(copy.inputPlaceholder)}" autocomplete="off" autofocus required>`,
      `<button type="submit" class="btn btn-primary" data-chat-send="true">${escapeHtml(copy.sendButton)}</button>`,
      `</form>`,
      `<p class="buyer-chat-status" data-chat-status="true" role="status" aria-live="polite"></p>`,
      `</div>`,
      `</dialog>`,
      `</div>`,
    ].join('\n'),
  )
}
