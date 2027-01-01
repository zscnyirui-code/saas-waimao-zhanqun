// What the published inquiry forms and the server that takes them agree on: how long each field may be, which product
// questions our own forms ask, and how a page tells a buyer which field was refused.

export const MAX_INQUIRY_MESSAGE_CHARS = 10_000
/** digits of a quantity */
export const MAX_INQUIRY_QUANTITY_CHARS = 32
/** human-check proofs and handoff tokens */
export const MAX_INQUIRY_TOKEN_CHARS = 4096

/**
 * The product questions of the built-in templates (T01, T02) and of the OEM page, by field name, with the words the merchant
 * reads in front of the answer. A closed list: any other name is refused.
 */
export const INQUIRY_PRODUCT_FIELDS: Readonly<Record<string, string>> = {
  productSku: 'Product SKU',
  model: 'Model',
  opticalSpec: 'Optical specification',
  driverProtocol: 'Driver and control protocol',
  targetCerts: 'Target certificates',
  voltagePlug: 'Voltage and plug',
  capacityMaterial: 'Capacity and material',
  productSpec: 'Specification and dimensions',
  materialFinish: 'Material and finish',
}

/** Characters each text field of an inquiry may hold. */
export const INQUIRY_FIELD_LIMITS: Readonly<Record<string, number>> = {
  name: 200,
  buyerName: 200,
  email: 320,
  buyerEmail: 320,
  phone: 50,
  buyerPhone: 50,
  company: 300,
  buyerCompany: 300,
  companyName: 300,
  country: 100,
  buyerCountry: 100,
  subject: 300,
  message: MAX_INQUIRY_MESSAGE_CHARS,
  address: 512,
  shippingAddress: 512,
  slot: 200,
  callTime: 200,
  preferredCallTime: 200,
  ...Object.fromEntries(Object.keys(INQUIRY_PRODUCT_FIELDS).map((name) => [name, 200])),
}

/** Makes the fields of every inquiry form in `html` stop at the length the server takes. */
export function limitInquiryFields(html: string): string {
  return html.replace(/<form\b[^>]*(?:\/_api\/inquiry|data-chat-lead-form)[^>]*>[\s\S]*?<\/form>/g, (form) =>
    form.replace(/<(?:input|textarea)\b[^>]*>/g, (control) => {
      const name = /\sname="([^"]+)"/.exec(control)?.[1] ?? ''
      const max = name === 'quantity' ? MAX_INQUIRY_QUANTITY_CHARS : Object.hasOwn(INQUIRY_FIELD_LIMITS, name) ? INQUIRY_FIELD_LIMITS[name] : undefined
      if (max === undefined || /\stype="(?:checkbox|radio|hidden|file)"/.test(control)) return control
      return control.replace(/\smaxlength="[^"]*"/, '').replace(/^<(input|textarea)/, `<$1 maxlength="${max}"`)
    }),
  )
}

/**
 * Page script: `refusedField(form, answer)` marks the field the server's refusal names and returns what to tell the buyer in
 * the page's language, or '' when the refusal names no field of this form.
 */
export const REFUSED_FIELD_JS = [
  'function refusedField(form,data){',
  'var text=data&&data.code==="invalid_input"&&typeof data.message==="string"?data.message:"";',
  'if(!text||!form.querySelectorAll)return "";',
  'var best=null,at=text.length;',
  'Array.prototype.forEach.call(form.querySelectorAll("input[name],textarea[name]"),function(el){',
  'if(el.type==="hidden"||el.type==="checkbox")return;',
  'var found=new RegExp("(^|\\\\W)"+el.getAttribute("name")+"(\\\\W|$)").exec(text);',
  'if(found&&found.index<at){best=el;at=found.index;}});',
  'if(!best)return "";',
  'var id=best.getAttribute("id");',
  'var label=(id&&form.querySelector(\'label[for="\'+id+\'"]\'))||best.closest("label");',
  'var name=(label?label.textContent:best.getAttribute("name")).replace(/[*＊]/g,"").trim();',
  'var lang=(document.documentElement.getAttribute("lang")||"en").toLowerCase();',
  // a refused quantity is not too long for the buyer: it is not a number
  'var zhHant=/^zh-(tw|hk|mo|hant)/.test(lang),zh=lang.indexOf("zh")===0,ar=lang.indexOf("ar")===0;',
  'var hint=best.getAttribute("name")==="quantity"?(zhHant?"請在「{f}」中填寫數字，例如 500。":zh?"请在“{f}”中填写数字，例如 500。":ar?"يرجى كتابة رقم في «{f}»، مثل 500.":"Please enter a number for “{f}”, for example 500."):zhHant?"請縮短或修改「{f}」後重新送出。":zh?"请缩短或修改“{f}”后重新提交。":ar?"يرجى تقصير أو تصحيح «{f}» ثم الإرسال مرة أخرى.":"Please shorten or correct “{f}” and send again.";',
  'best.setAttribute("aria-invalid","true");',
  'if(best.focus)best.focus();',
  'if(best.addEventListener)best.addEventListener("input",function(){best.removeAttribute("aria-invalid");},{once:true});',
  'return hint.replace("{f}",function(){return name;});}',
].join('')
