// E3-09: the slip upload on a bank transfer request of the live quote page. It posts the file itself; the server checks
// type and size again and the seller reviews the claim before anything counts as paid.
import { currencyExponent, type SiteLocale } from '@platform/core'

const LABELS = {
  en: {
    heading: 'Already paid? Upload your bank slip',
    file: 'Bank slip (PDF, JPG or PNG, up to 5 MB)',
    amount: 'Amount you transferred',
    reference: 'Your note to the seller (optional)',
    send: 'Send slip',
    sending: 'Sending…',
    done: 'We received your slip. The seller will check it against their bank account.',
    type: 'Only PDF, JPG or PNG files can be sent.',
    size: 'The file is larger than 5 MB.',
    amountError: 'Enter the amount you transferred, for example {example}.',
    limit: 'Three slips are already waiting for the seller to check. Please contact the seller.',
    failed: 'The slip was not sent. Please try again.',
    waitingState: 'Slip received, being checked',
    waiting:
      'We received your bank slip on {date}. The seller is checking it against their bank account; this page shows the result once they have. There is no need to pay or send it again.',
    another: 'Send another file',
    received: 'We received your bank slip on {date} and the seller is checking it.',
    restDue: 'You need not send that slip again; the rest of the amount is still due.',
  },
  'zh-CN': {
    heading: '已经付款？请上传转账凭证',
    file: '转账凭证（PDF、JPG 或 PNG，最大 5 MB）',
    amount: '您转账的金额',
    reference: '给卖家的附言（选填）',
    send: '提交凭证',
    sending: '正在提交…',
    done: '我们已收到您的凭证。卖家会与银行账户核对。',
    type: '只能提交 PDF、JPG 或 PNG 文件。',
    size: '文件超过 5 MB。',
    amountError: '请填写您转账的金额，例如 {example}。',
    limit: '已有三份凭证等待卖家核对。请直接联系卖家。',
    failed: '凭证没有提交成功，请重试。',
    waitingState: '凭证已收到，核对中',
    waiting: '我们已于 {date} 收到您的转账凭证。卖家正在与银行账户核对，核对后本页会显示结果。无需重复付款或再次发送。',
    another: '再发送一个文件',
    received: '我们已于 {date} 收到您的转账凭证，卖家正在核对。',
    restDue: '该凭证无需再次发送；其余款项仍需支付。',
  },
  'zh-TW': {
    heading: '已經付款？請上傳匯款憑證',
    file: '匯款憑證（PDF、JPG 或 PNG，最大 5 MB）',
    amount: '您匯款的金額',
    reference: '給賣家的附言（選填）',
    send: '送出憑證',
    sending: '正在送出…',
    done: '我們已收到您的憑證。賣家會與銀行帳戶核對。',
    type: '只能送出 PDF、JPG 或 PNG 檔案。',
    size: '檔案超過 5 MB。',
    amountError: '請填寫您匯款的金額，例如 {example}。',
    limit: '已有三份憑證等待賣家核對。請直接聯絡賣家。',
    failed: '憑證沒有送出成功，請重試。',
    waitingState: '憑證已收到，核對中',
    waiting: '我們已於 {date} 收到您的匯款憑證。賣家正在與銀行帳戶核對，核對後本頁會顯示結果。無需重複付款或再次傳送。',
    another: '再傳送一個檔案',
    received: '我們已於 {date} 收到您的匯款憑證，賣家正在核對。',
    restDue: '該憑證無需再次傳送；其餘款項仍需支付。',
  },
  ar: {
    heading: 'هل دفعت؟ ارفع إيصال التحويل',
    file: 'إيصال التحويل (PDF أو JPG أو PNG بحد أقصى 5 ميغابايت)',
    amount: 'المبلغ الذي حوّلته',
    reference: 'ملاحظتك للبائع (اختياري)',
    send: 'إرسال الإيصال',
    sending: 'جارٍ الإرسال…',
    done: 'استلمنا إيصالك. سيتحقق البائع منه في حسابه المصرفي.',
    type: 'يمكن إرسال ملفات PDF أو JPG أو PNG فقط.',
    size: 'الملف أكبر من 5 ميغابايت.',
    amountError: 'أدخل المبلغ الذي حوّلته، مثلًا {example}.',
    limit: 'هناك ثلاثة إيصالات بانتظار تحقق البائع. يرجى التواصل معه.',
    failed: 'لم يُرسل الإيصال. حاول مرة أخرى.',
    waitingState: 'استُلم الإيصال وهو قيد التحقق',
    waiting:
      'استلمنا إيصال التحويل بتاريخ {date}. يتحقق البائع منه في حسابه المصرفي، وستظهر النتيجة في هذه الصفحة بعد ذلك. لا حاجة إلى الدفع أو الإرسال مرة أخرى.',
    another: 'إرسال ملف آخر',
    received: 'استلمنا إيصال التحويل بتاريخ {date} ويتحقق البائع منه.',
    restDue: 'لا حاجة إلى إرسال ذلك الإيصال مرة أخرى؛ لا يزال باقي المبلغ مستحقًا.',
  },
} as const

/** Decimals of the currencies that do not have two, from the core money rules, for the page script */
export const CURRENCY_DIGITS: Readonly<Record<string, number>> = Object.fromEntries(
  Intl.supportedValuesOf('currency')
    .map((code) => [code, currencyExponent(code)] as const)
    .filter(([, digits]) => digits !== 2),
)

/** Declares `btSlipUpload(card, request, token, action)` for the live quote page script */
export function buildSlipUploadScript(locale: SiteLocale): string {
  const labels = LABELS[locale === 'zh-CN' || locale === 'zh-TW' || locale === 'ar' ? locale : 'en']
  return `function btSlipUpload(card, pr, token, action, reread) {
  const t = ${JSON.stringify(labels)};
  const exponents = ${JSON.stringify(CURRENCY_DIGITS)};
  const digits = Object.prototype.hasOwnProperty.call(exponents, pr.currency) ? exponents[pr.currency] : 2;
  const form = document.createElement('form');
  form.className = 'bt-live-accept';
  form.noValidate = true;
  form.setAttribute('data-slip-form', '');
  const heading = document.createElement('h4');
  heading.textContent = pr.slipSentAtIso ? t.another : t.heading;
  form.appendChild(heading);
  function field(name, type, text) {
    const id = 'bt-slip-' + name + '-' + pr.id;
    const label = document.createElement('label');
    label.htmlFor = id;
    label.textContent = text;
    const input = document.createElement('input');
    input.id = id;
    input.name = name;
    input.type = type;
    form.appendChild(label);
    form.appendChild(input);
    return input;
  }
  const file = field('slip', 'file', t.file);
  file.accept = 'application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png';
  const amount = field('amount', 'text', t.amount + ' (' + pr.currency + ')');
  amount.inputMode = 'decimal';
  // with a slip waiting, what is left to cover would give its amount away, so nothing is filled in
  amount.value = pr.slipSentAtIso ? '' : (Number(pr.stillDueMinor || pr.amountMinor) / Math.pow(10, digits)).toFixed(digits);
  const reference = field('payerReference', 'text', t.reference);
  reference.maxLength = 140;
  const message = document.createElement('p');
  message.setAttribute('role', 'alert');
  message.setAttribute('data-slip-message', '');
  message.tabIndex = -1;
  const send = document.createElement('button');
  send.type = 'submit';
  send.className = 'bt-btn bt-btn-primary';
  send.textContent = t.send;
  form.appendChild(message);
  form.appendChild(send);
  function say(text) {
    message.textContent = text;
  }
  file.addEventListener('change', function () {
    const picked = file.files && file.files[0];
    say(!picked ? '' : picked.size > 5 * 1024 * 1024 ? t.size : !/\\.(pdf|jpe?g|png)$/i.test(picked.name) ? t.type : '');
  });
  form.addEventListener('submit', function (event) {
    event.preventDefault();
    const picked = file.files && file.files[0];
    if (!picked) { say(t.type); file.focus(); return; }
    if (picked.size > 5 * 1024 * 1024) { say(t.size); file.focus(); return; }
    // 12500, 12500.00 or 12,500.00; commas only where they group thousands, so "12,5" and "12.500,00" are not guessed at
    const whole = '([1-9]\\\\d{0,2}(?:,\\\\d{3}){1,3}|\\\\d{1,12})';
    const match = amount.value.trim().match(new RegExp(digits ? '^' + whole + '(?:\\\\.(\\\\d{1,' + digits + '}))?$' : '^' + whole + '$'));
    const minor = match ? (match[1].replace(/,/g, '') + (digits ? (match[2] || '').padEnd(digits, '0') : '')).replace(/^0+(?=\\d)/, '') : '';
    // with three decimals "12,500" may mean 12.5: commas are read only next to a decimal point
    const ambiguous = digits === 3 && amount.value.indexOf(',') >= 0 && amount.value.indexOf('.') < 0;
    if (!minor || minor === '0' || ambiguous) {
      say(t.amountError.replace('{example}', digits ? '12,500.' + '0'.repeat(digits) : '12,500'));
      amount.focus();
      return;
    }
    const body = new FormData();
    body.set('buyerToken', token);
    body.set('paymentRequestId', pr.id);
    body.set('currency', pr.currency);
    body.set('amountMinor', minor);
    if (reference.value.trim()) body.set('payerReference', reference.value.trim());
    body.set('slip', picked);
    send.disabled = true;
    say(t.sending);
    fetch(action, { method: 'POST', mode: 'same-origin', body: body })
      .then(function (res) {
        if (res.status === 202) {
          form.textContent = '';
          form.appendChild(heading);
          say(t.done);
          form.appendChild(message);
          message.focus();
          const refused = card.querySelector('[data-slip-rejected]');
          if (refused) refused.remove();
          // what was said about an earlier slip no longer holds
          const earlier = card.querySelector('[data-slip-waiting]');
          if (earlier) earlier.remove();
          const more = card.querySelector('[data-slip-another]');
          if (more) more.remove();
          // only the server knows what the slips add up to: ask it, and say no more if it cannot be asked
          reread().then(function (now) {
            if (!now || !now.slipSentAtIso) return;
            if (now.slipCoversDue === true) markWaiting();
            else say(t.done + ' ' + t.restDue);
          }).catch(function () {});
          return;
        }
        send.disabled = false;
        say(res.status === 413 ? t.size : res.status === 415 ? t.type : res.status === 409 ? t.limit : t.failed);
      })
      .catch(function () {
        send.disabled = false;
        say(t.failed);
      });
  });
  function markWaiting() {
    const state = card.querySelector('[data-payment-status]');
    if (state) state.textContent = t.waitingState;
    const late = card.querySelector('[data-payment-overdue]');
    if (late) late.remove();
  }
  if (pr.slipSentAtIso) {
    // the server has a slip that waits: say so, and make a second file a step of its own.
    // Only one that covers what is due ends the call to pay; no slip is ever shown as money received.
    if (pr.slipCoversDue === true) markWaiting();
    const waiting = document.createElement('p');
    waiting.setAttribute('data-slip-waiting', '');
    const text = pr.slipCoversDue === true ? t.waiting : t.received + ' ' + t.restDue;
    waiting.textContent = text.replace('{date}', String(pr.slipSentAtIso).slice(0, 10));
    const another = document.createElement('button');
    another.type = 'button';
    another.className = 'bt-btn bt-btn-secondary';
    another.setAttribute('data-slip-another', '');
    another.textContent = t.another;
    another.addEventListener('click', function () {
      another.remove();
      form.hidden = false;
      file.focus();
    });
    form.hidden = true;
    card.appendChild(waiting);
    card.appendChild(another);
  }
  card.appendChild(form);
}`
}
