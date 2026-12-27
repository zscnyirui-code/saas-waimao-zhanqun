// The block a buyer pays into, shown on a bank transfer request of the live quote page. The data comes from
// /_api/quote/<token> (`paymentRequests[].bankAccount`), which only has it for an unpaid request with an active account.
import type { SiteLocale } from '@platform/core'

const LABELS = {
  en: ['Pay by bank transfer to', 'Account holder', 'Bank', 'Bank country', 'Account number / IBAN', 'SWIFT / BIC', 'Currency', 'Bank address'],
  'zh-CN': ['请电汇至以下账户', '户名', '开户银行', '银行所在国家或地区', '账号 / IBAN', 'SWIFT / BIC', '币种', '银行地址'],
  'zh-TW': ['請電匯至以下帳戶', '戶名', '開戶銀行', '銀行所在國家或地區', '帳號 / IBAN', 'SWIFT / BIC', '幣別', '銀行地址'],
  ar: ['ادفع بالتحويل البنكي إلى', 'صاحب الحساب', 'البنك', 'بلد البنك', 'رقم الحساب / IBAN', 'SWIFT / BIC', 'العملة', 'عنوان البنك'],
} as const

/** Declares `btBankAccount(card, account)` for the live quote page script */
export function buildBankAccountBlockScript(locale: SiteLocale): string {
  const labels = LABELS[locale === 'zh-CN' || locale === 'zh-TW' || locale === 'ar' ? locale : 'en']
  return `function btBankAccount(card, account) {
  const labels = ${JSON.stringify(labels)};
  const values = [account.holderName, account.bankName, account.bankCountry, account.accountNumber, account.swiftBic, account.currency, account.bankAddress];
  const heading = document.createElement('h4');
  heading.textContent = labels[0];
  const grid = document.createElement('dl');
  grid.className = 'bt-live-meta-grid';
  grid.setAttribute('data-bank-account', '');
  values.forEach(function (value, index) {
    if (!value) return;
    const item = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = labels[index + 1];
    const dd = document.createElement('dd');
    dd.style.margin = '0';
    dd.style.overflowWrap = 'anywhere';
    // the value keeps its own direction while the line stays aligned with its label
    const part = document.createElement('bdi');
    part.textContent = String(value);
    dd.appendChild(part);
    item.appendChild(dt);
    item.appendChild(dd);
    grid.appendChild(item);
  });
  card.appendChild(heading);
  card.appendChild(grid);
}`
}
