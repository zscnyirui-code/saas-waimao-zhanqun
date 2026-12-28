// H1-14 双向 PII 脱敏与还原：在个人信息入模前替换为唯一占位符，出模后无损还原。

import type { RedactedPayloadResult, RedactedTextResult, RedactionMap } from './types.ts'

export type PiiKind = 'email' | 'phone' | 'wechat' | 'person_name'

const KIND_TAG: Record<PiiKind, string> = {
  email: 'EMAIL',
  phone: 'PHONE',
  wechat: 'WECHAT',
  person_name: 'PERSON',
}

const EXISTING_PLACEHOLDER_RE = /\[\[PII_(?:EMAIL|PHONE|WECHAT|PERSON)_\d+\]\]/g
const FULL_PLACEHOLDER_RE = /^\[\[PII_(?:EMAIL|PHONE|WECHAT|PERSON)_\d+\]\]$/
// Latin letters only, so an address written right against Chinese text does not take that text with it
const MAIL_CHAR = '\\p{Script=Latin}\\p{M}0-9'
// "a@b.com" or "a @ b.com". Marks behind the address go with it
const EMAIL_RE = new RegExp(
  `(?<![${MAIL_CHAR}._%+-])[${MAIL_CHAR}._%+-]+(?:@|[ \\t]@[ \\t])[${MAIL_CHAR}-]+(?:\\.[${MAIL_CHAR}-]+)*\\.\\p{Script=Latin}{2,}\\p{M}*(?![${MAIL_CHAR}-])(?![${MAIL_CHAR}._%+-]{0,64}@)`,
  'gu',
)
// The plain form in any surroundings, for what the wider one leaves
const PLAIN_EMAIL_RE = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9-])/g
// WeChat may stand on the line above its account; the other labels take a value from their own line only.
// "Line" alone is left out, it is an ordinary word
const ACCOUNT_LABEL_RE =
  /(?:(?:wechat|微信号?)(?:\s*(?:id|number|no\.?))?\s*[:：]\s*|(?<![A-Za-z])(?:weixin|vx|qq|zalo|telegram|skype|line(?=[ \t]*id))(?:[ \t]*id)?[ \t]*[:：][ \t]*)(?:@|live:)?/gi
const ACCOUNT_RE = /(?:\+\d{1,3}[ \t-])?[A-Za-z0-9_-][A-Za-z0-9._+-]{2,}/y
// Digits and everything that may stand between them on one line: a number, or several in a row
const DIGIT_RUN = '[+＋(]?[ \\t]?\\p{Nd}[\\p{Nd} \\t\\u00a0\\u202f()./+＋\\u2010-\\u2014-]*\\p{Nd}'
const DIGIT_RUN_RE = new RegExp(DIGIT_RUN, 'yu')
// The label of the next field behind an empty one is not its value
const FIELD_LABEL_RE =
  /(?:tel(?:ephone|efon|[eé]fono)?|phone|mobile|cell|fax|whatsapp|wechat|weixin|vx|qq|zalo|telegram|skype|line(?= id)|e-?mail|contact|contacto|kontakt|attn|(?:(?:full|first|last|buyer|customer|person)[ \t]+)?name|nama|nombre|vorname|nachname|company|country|address|website|联系人|聯絡人|收货人|收件人|姓名|电话|手机|邮箱|微信号?|公司|地址)(?:[ \t]+(?:id|name|person|number|no\.?))?(?:[ \t]*[:：]|\.?[ \t]+[+(]?\d)/iy
// Spaces (also non-breaking), dots, hyphens, dashes and the slash (with or without spaces) between the parts of a number
const PHONE_SEP = '(?:[ \\t\\u00a0\\u202f]/[ \\t\\u00a0\\u202f]|[ \\t\\u00a0\\u202f./\\u2010-\\u2014-])'
// "+60", "+ 60", "(+60) 12" or "0060 "; without a plus it must not start inside a part number or a figure.
// \p{Nd} also covers Arabic-Indic digits
const INTL_PREFIX =
  '(?:\\([+＋][ \\u00a0]?(?!0)\\p{Nd}{1,4}\\)[ \\u00a0]?\\p{Nd}{1,12}|(?<![+＋])[+＋][ \\u00a0]?(?!0)\\p{Nd}{1,15}|(?<![.,/-])00[1-9]\\d{0,3}(?=[ \\u00a0-]))'
const INTL_PHONE_RE = new RegExp(`(?<![A-Za-z0-9_])${INTL_PREFIX}(?:(?:${PHONE_SEP}\\(?|\\()\\p{Nd}{1,12}(?:\\)\\p{Nd}{0,12})?){0,6}(?![A-Za-z0-9_-])`, 'gu')
// One run of digits behind "0" or "00", as local and international numbers are typed without separators
const SOLID_PHONE_RE = /(?<![A-Za-z0-9_.,/-])0(?:0[1-9]\d{8,12}|[1-9]\d{8,10})(?![A-Za-z0-9_-]|[.,]\d)/g
const CN_MOBILE_RE = /(?<![A-Za-z0-9_.-])(?:86[ \t-]?)?1[3-9]\d(?:[ \t-]?\d{4}){2}(?![A-Za-z0-9_-]|\.[A-Za-z0-9])/g
const LOCAL_PHONE_RE = /(?<![A-Za-z0-9_.-])(?:\(0\d{1,3}\)[ \t-]?|0\d{1,3}[ \t-])\d{3,4}[ \t-]?\d{4,7}(?![A-Za-z0-9_.-])/g
// "/ 6765 4321" or "- 6765 4321" behind a number already replaced: further numbers
const NEXT_PHONE_RE = new RegExp(`(\\[\\[PII_PHONE_\\d+\\]\\][ \\t]{0,2}[/\\u2010-\\u2014-]{1,2}[ \\t]{0,2})(${DIGIT_RUN})`, 'gu')
// "HS code 0901210000, 0902100000": a code label with nothing but codes between it and the figure
const CODE_BEFORE_RE =
  /(?:(?<![a-z])(?:hs|hts|ean|gtin|upc|isbn|sku|oem?|ref(?:erence)?|cert(?:ificate)?|registration|invoice|tracking|part|item|art(?:icle)?|model|serial|order|po|lot|batch|barcode|code)(?![a-z])[ \t.-]*(?:(?:codes?|numbers?|nos?|nr)(?![a-z]))?|编码|注册号|证书号|运单号|条码|条形码|编号|货号|型号|料号|件号|单号)[ \t.:：#-]*(?:\d[\d.-]*[ \t]*[,，、/;；][ \t]*)*$/i
const CODE_KEY_RE = /(?:^|_)(?:hs|hts|ean|gtin|upc|isbn|sku|oem?|mpn|barcode|code|model)(?:_(?:code|number|no|id))?s?$/
const PHONE_LABEL =
  '(?:(?:tel(?:ephone)?|phone|mobile|cell|whatsapp|fax)(?:\\s*(?:number|no\\.?))?|t[eé]\\p{M}?l[eé]\\p{M}?(?:phone|fono)?|tele(?:fone|foon|pon)|telefon(?:nummer)?|handy|m[oó]\\p{M}?vil|celular|điện thoại|телефон|тел\\.?|电话|電話|手机(?:号|号码)?|手機|联系电话|座机|전화(?:번호)?|هاتف|الهاتف|جوال)'
// "Tel." needs no colon. Behind such a label the whole run of digits goes, also when it holds two numbers
const LABELED_PHONE_RE = new RegExp(`(${PHONE_LABEL}\\s*[:：]\\s*|(?<!\\p{L})(?:t[eé]l|тел)\\.[ \\t]*(?:[:：][ \\t]*)?)(${DIGIT_RUN})`, 'giu')
// No `\s*` may follow another directly in these: on long runs of spaces that takes quadratic time
const WA_LINK_RE = /((?:wa\.me\/|whatsapp\.com\/send\/?\?phone=))(\d{7,15})(?!\d)/gi
const BARE_WHATSAPP_RE = new RegExp(`(whatsapp\\s*(?:(?:number|no\\.?)\\s*)?(?:[:：]\\s*)?(?:(?:改成|改为|换成|to)\\s*)?)(${DIGIT_RUN})`, 'giu')
// A unit behind three groups of figures makes them a range or a list of values, not a number to call
const UNIT = '(?:pcs|pieces|sets?|units?|pairs|rolls|K|V|W|A|Hz|lm|lumens?|CCT|watts?|hours|rpm|yards|mAh|mm|cm|m|kg|g|个|件|套|只|米|支)'
const US_PHONE_RE = new RegExp(
  `(?<![A-Za-z0-9_.-])(?:\\([2-9]\\d{2}\\)[ \\t-]?[2-9]\\d{2}-\\d{4}|[2-9]\\d{2}-[2-9]\\d{2}-\\d{4}|[2-9]\\d{2} [2-9]\\d{2} \\d{4}(?![ \\t]?${UNIT}(?![A-Za-z])))(?![A-Za-z0-9_-]|\\.\\d)`,
  'g',
)
/** "300 600 1200", "600 400 1800", "595 595 1000": round figures are a list of sizes or quantities */
function isValueList(candidate: string): boolean {
  const [a, b, c] = candidate.split(' ').map(Number)
  if (a === undefined || b === undefined || c === undefined || c < 1000) return false
  return (a % 10 === 0 && b % 10 === 0 && c % 10 === 0) || (a % 5 === 0 && b % 5 === 0 && c % 100 === 0)
}
// Cell sizes: "156/182/210 mm"; two of them only with their unit
const CELL_SIZES_RE = /^\d{2,3}(?:\.\d+)?(?:[ \t]?\/[ \t]?\d{2,3}(?:\.\d+)?){2,}$|^\d{2,3}(?:\.\d+)?[ \t]?\/[ \t]?\d{2,3}(?:\.\d+)?(?=mm$)/
// "Phone: 5000 / 10000 pcs casing": round quantities of a phone product, told apart by the unit behind them
const ROUND_QUANTITIES_RE = /^[1-9]\d*00(?:[ \t]*\/[ \t]*[1-9]\d*00)+$/
const PIECES_AFTER_RE = /^[ \t]?(?:pcs|pieces|sets|units)(?![A-Za-z])/i
// "Cell: 21700 / 5000 mAh": a battery cell and its capacity
const CELL_CAPACITY_RE = /^[1-4]\d{3}0[ \t]*\/[ \t]*\d{3,5}$/
const MAH_AFTER_RE = /^[ \t]?mAh(?![A-Za-z])/
// "Drawing 0123456789 rev 2": a drawing number needs both its label and its revision
const DRAWING_BEFORE_RE = /(?<![a-z])(?:drawing|dwg)(?:[ \t]*(?:no\.?|number))?[ \t.:#]*$/i
const REVISION_AFTER_RE = /^[ \t,]*rev(?:ision)?(?![a-z])/i
// Chip sizes: "0402 0603 0805" is a list of them, not a landline with an area code
const CHIP_SIZES = new Set(['0201', '0402', '0603', '0805', '1008', '1206', '1210', '1806', '1812', '2010', '2220', '2512'])
// Without a colon only a value holding a digit or "_" is taken, so "WeChat ID support" stays as it is
const BARE_WECHAT_RE =
  /((?:wechat(?:\s+id(?:\s+is)?|\s+is)|微信号?(?:\s*是)?)\s*(?:(?:改成|改为|换成|to)\s*)?)((?=[A-Za-z0-9_-]*[\d_])[A-Za-z][A-Za-z0-9_-]{5,19})(?![A-Za-z0-9_-])/gi

// Latin letters with or without accents, precomposed or written with combining marks
const LETTER = '[\\p{Script=Latin}\\p{M}]'
const NAME_CHAR = "[\\p{Script=Latin}\\p{M}.'’-]"
const CAPITAL = '(?=\\p{Lu})\\p{Script=Latin}'

// A Chinese name standing by itself: a surname and one or two characters, or a surname and a title
const SURNAME =
  '(?:欧阳|司马|上官|诸葛|[王李张張刘劉陈陳杨楊黄黃赵趙吴吳周徐孙孫马馬朱胡郭何高林罗羅郑鄭梁谢謝宋唐许許韩韓冯馮邓鄧曹彭曾肖田董袁潘于蒋蔣蔡余杜叶葉程苏蘇魏吕呂丁任沈姚卢盧姜崔钟鐘谭譚陆陸汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤])'
const TITLE_NAME = `(?!方式|方法|高压|黄铜|白色|金属|石材|金色)${SURNAME}[\\u4e00-\\u9fff]{0,2}(?:先生|女士|小姐|经理|總|总|主管|老师|工)(?![\\u4e00-\\u9fff])`
const ZH_PERSON = `(?:${TITLE_NAME}|(?!方式|方法|高压|黄铜|白色|金属|石材|金色)${SURNAME}[\\u4e00-\\u9fff]{1,2}(?![\\u4e00-\\u9fff]))`
// Chinese labels that are also read without a colon, before a space
const SPACED_ZH_LABEL = '(?:联系人|聯絡人|收货人)'
// The label ignores case, the name after it does not: otherwise any lower-case sentence reads as a name.
// "Name" alone counts only where a field begins, so "Model name:" stays out
const PERSON_LABEL_RE = new RegExp(
  `(?:(?<![\\p{Script=Latin}\\p{M}0-9_])(?:contact(?:\\s+(?:person|name))?|person\\s+name|full\\s+name|buyer\\s+name|customer\\s+name|first\\s+name|last\\s+name|name(?<=(?:^|[\\n;；|])[ \\t]{0,8}name)(?=\\s*[:：][ \\t]*(?:Mr|Mrs|Ms|Miss|Mdm|Dr|Herr|Frau)(?![\\p{Script=Latin}]))|attn|ansprechpartner|kontakt|vorname|nachname|nama|${'người\\s+liên\\s+hệ'.normalize('NFC')}|${'người\\s+liên\\s+hệ'.normalize('NFD')}|contacto|nombre|الاسم|جهة\\s+الاتصال)|(?:联系人(?:姓名)?|聯絡人|收货人|买家姓名|客户姓名|姓名|收件人|发件人))(?:\\s*[:：]\\s*|(?<=${SPACED_ZH_LABEL})[ \\t]+(?=${ZH_PERSON}))`,
  'giu',
)
const CHANGE_ZH = '改成|改为|换成|换为|变成'
// Lower-case words that follow or replace a name in a sentence without being part of one
const NOT_NAME = `(?:our|the|us|your|a|this|that|we|you|to|into|with|and|or|for|at|on|in|of|by|via|from|if|is|as|about|regarding|re|today|tomorrow|tonight|now|please|pls|directly|before|after|instead|when|who)(?!${LETTER})`
const CJK_NAME = `(?:[\\u4e00-\\u9fff]{2,6}?(?=${CHANGE_ZH}|[^\\u4e00-\\u9fff]|$)|[\\u4e00-\\u9fff]{2,6})(?:·[\\u4e00-\\u9fff]{2,6})?`
// The label of the next field is not part of the name
const NEXT_LABEL = '(?!(?:Nachname|Vorname|First|Last|Email|E-mail|Tel|Telefon|Phone|Mobile|Company|Country)(?:[ \\t]+[Nn]ame)?[ \\t]*[:：])'
const ARABIC = '[\\p{Script=Arabic}\\p{M}]'
const ARABIC_NAME = `(?=\\p{Script=Arabic})${ARABIC}+(?:[ \\t]+(?=\\p{Script=Arabic})${ARABIC}+){0,3}`
const CAPITAL_NAME = `${CAPITAL}${NAME_CHAR}*(?:[ \\t]+${NEXT_LABEL}(?:${CAPITAL}${NAME_CHAR}*|bin|binti|al|van|der|de|da|von|la)(?!${LETTER})){0,3}`
const LOWER_NAME = `(?!${NOT_NAME})(?=\\p{Ll})\\p{Script=Latin}${NAME_CHAR}*(?:[ \\t]+(?!${NOT_NAME})\\p{Script=Latin}${NAME_CHAR}*){0,3}`
const NAME_RE = new RegExp(`${CJK_NAME}|${ARABIC_NAME}|${CAPITAL_NAME}|${LOWER_NAME}`, 'yu')
const LEAD_RE = new RegExp(`(?:${NOT_NAME}|my)[ \\t]+(?:[\\p{Ll}\\p{M}]+[ \\t]+){0,3}(?=\\p{Lu})`, 'yu')
const NAME_CHANGE_RE = new RegExp(`\\s*(?:${CHANGE_ZH})\\s*|[ \\t]+(?:to|into|with|and|or|und|oder|dan)[ \\t]+|[ \\t]*&[ \\t]*`, 'y')
// "Ann, Bob", "Ann / Bob", "张三、李四": further names in a list; a word before a colon is the next label, not a name
const LIST_SEP_RE = /[ \t]*[,，、/][ \t]*(?:(?:and|or|und|oder|dan)[ \t]+|&[ \t]*)?/y
// A listed Chinese name stands by itself and is not the start of a request or of the next field
// Behind "，" any clause may follow, there only a title tells a person
const LISTED_ZH_NAME = `(?:(?<=、[ \\t]*)${ZH_PERSON}|${TITLE_NAME})(?![ \\t]*[:：])`
const LISTED_NAME_RE = new RegExp(`(?:${CAPITAL_NAME}(?!${NAME_CHAR}|[ \\t]*[:：])|${LISTED_ZH_NAME}|${ARABIC_NAME})`, 'yu')
// "Silver alloy": one capitalised word that runs on into ordinary lower-case words
const MATERIAL_RE = /^(?:Silver|Gold|Copper|Brass|Bronze|Nickel|Tin|Zinc|Tungsten|Palladium|Platinum|Steel|Stainless|Carbon|Phosphor|Beryllium)$/

const NON_VALUE_RE = /^(?:n\/a|na|none|null|nil|undefined|unknown|tbd|-+)$/i
const ISO_DATE_RE = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/

interface RedactionSession {
  readonly existingPlaceholders: Set<string>
  readonly counters: Record<PiiKind, number>
  readonly valueToPlaceholder: Map<string, string>
  readonly placeholderToOriginal: Map<string, string>
  readonly detectedKinds: Set<PiiKind>
}

function createSession(): RedactionSession {
  return {
    existingPlaceholders: new Set<string>(),
    counters: { email: 0, phone: 0, wechat: 0, person_name: 0 },
    valueToPlaceholder: new Map<string, string>(),
    placeholderToOriginal: new Map<string, string>(),
    detectedKinds: new Set<PiiKind>(),
  }
}

function collectExistingPlaceholders(value: unknown, out: Set<string>): void {
  if (typeof value === 'string') {
    EXISTING_PLACEHOLDER_RE.lastIndex = 0
    for (const match of value.matchAll(EXISTING_PLACEHOLDER_RE)) {
      out.add(match[0])
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectExistingPlaceholders(item, out)
    return
  }
  if (isPlainObject(value)) {
    for (const entry of Object.values(value)) collectExistingPlaceholders(entry, out)
  }
}

function allocatePlaceholder(session: RedactionSession, kind: PiiKind, original: string): string {
  const dedupeKey = `${kind}\u0000${original}`
  const existing = session.valueToPlaceholder.get(dedupeKey)
  if (existing !== undefined) return existing

  let candidate = ''
  do {
    session.counters[kind] += 1
    candidate = `[[PII_${KIND_TAG[kind]}_${session.counters[kind]}]]`
  } while (session.existingPlaceholders.has(candidate) || session.placeholderToOriginal.has(candidate))

  session.valueToPlaceholder.set(dedupeKey, candidate)
  session.placeholderToOriginal.set(candidate, original)
  session.detectedKinds.add(kind)
  return candidate
}

function toRedactionMap(session: RedactionSession): RedactionMap {
  return {
    placeholderToOriginal: session.placeholderToOriginal,
    count: session.placeholderToOriginal.size,
    detectedKinds: Array.from(session.detectedKinds),
  }
}

function isValidPhoneDigits(candidate: string): boolean {
  if (ISO_DATE_RE.test(candidate.trim())) return false
  const digits = candidate.replace(/\P{Nd}/gu, '')
  // Without a plus, a leading "00" needs a whole international number behind it
  if (candidate.startsWith('00') && digits.length < 11) return false
  return digits.length >= 7 && digits.length <= 15
}

function matchAt(re: RegExp, text: string, index: number): string | undefined {
  re.lastIndex = index
  return re.exec(text)?.[0]
}

/** 联系人标签后的姓名换成占位符；“把联系人：张三改成李四”里的新旧姓名各用一个，指令本身保持可读 */
function redactLabeledNames(text: string, session: RedactionSession): string {
  let out = ''
  let done = 0
  for (const label of text.matchAll(PERSON_LABEL_RE)) {
    let start = label.index + label[0].length
    if (start < done || matchAt(FIELD_LABEL_RE, text, start) !== undefined) continue
    start += matchAt(LEAD_RE, text, start)?.length ?? 0
    let name = matchAt(NAME_RE, text, start)
    if (name === undefined || NON_VALUE_RE.test(name)) continue
    let end = start + name.length
    // "Name: LED Panel 60x60" names a product: figures follow it
    if (/^name/i.test(label[0]) && /^[ \t-]*\d/.test(text.slice(end, end + 9))) continue
    for (let sep = matchAt(LIST_SEP_RE, text, end); sep !== undefined; sep = matchAt(LIST_SEP_RE, text, end)) {
      const listed = matchAt(LISTED_NAME_RE, text, end + sep.length)
      if (listed === undefined || NON_VALUE_RE.test(listed)) break
      // "Contact: Copper / Brass"
      if (sep.includes('/') && MATERIAL_RE.test(name) && MATERIAL_RE.test(listed)) break
      out += text.slice(done, start) + allocatePlaceholder(session, 'person_name', name)
      done = end
      start = end + sep.length
      name = listed
      end = start + name.length
    }
    const change = matchAt(NAME_CHANGE_RE, text, end)
    let next = change === undefined ? undefined : matchAt(NAME_RE, text, end + change.length)
    // After an English "to" lower-case words are a new name only if the old one was lower case too, or nothing follows
    if (next !== undefined && /^\p{Ll}/u.test(next) && /^[ \t]*[a-z&]/.test(change ?? '') && !/^\p{Ll}/u.test(name)) {
      if (!/^[ \t]*(?:[^\p{Script=Latin} \t]|$)/u.test(text.slice(end + (change ?? '').length + next.length))) next = undefined
    }
    if (next === undefined && /^[ck]onta[ck]t\s*[:：]/i.test(label[0]) && MATERIAL_RE.test(name) && /^[ \t]+\p{Ll}/u.test(text.slice(end, end + 9))) continue
    out += text.slice(done, start) + allocatePlaceholder(session, 'person_name', name)
    done = end
    if (next !== undefined) {
      out += change + allocatePlaceholder(session, 'person_name', next)
      done = end + (change ?? '').length + next.length
    }
  }
  return out + text.slice(done)
}

const digitCount = (text: string) => text.replace(/\P{Nd}/gu, '').length
/** Behind a label every run with the digits of a whole number is contact data, however many numbers it holds */
const isPhoneRun = (run: string) => digitCount(run) >= 7 && !ISO_DATE_RE.test(run.trim())

/** One placeholder for each number of "612 345 678 / 612 345 679"; a part too short to be a number stays with the one before it */
function maskPhoneRun(run: string, session: RedactionSession): string {
  const parts = run.split(/((?<![ \t])[ \t]+[/\u2010-\u2014-]{1,2}[ \t]+|\/(?=[+＋]))/)
  let left = digitCount(run)
  let out = ''
  let number = ''
  let digits = 0
  for (const [i, part] of parts.entries()) {
    // Odd entries are the joints
    if (i % 2 === 1 && digits >= 7 && left >= 7) {
      out += allocatePlaceholder(session, 'phone', number) + part
      number = ''
      digits = 0
      continue
    }
    const count = digitCount(part)
    number += part
    digits += count
    left -= count
  }
  return out + allocatePlaceholder(session, 'phone', number)
}

/** 带标签的聊天账号：连空格的号码整段替换；下一栏的标签不算账号 */
function redactLabeledAccounts(text: string, session: RedactionSession): string {
  let out = ''
  let done = 0
  for (const label of text.matchAll(ACCOUNT_LABEL_RE)) {
    const start = label.index + label[0].length
    if (start < done || matchAt(FIELD_LABEL_RE, text, start) !== undefined) continue
    let value = matchAt(ACCOUNT_RE, text, start) ?? ''
    for (const joint of value.matchAll(/[.-](?=[A-Za-z])/g)) {
      if (matchAt(FIELD_LABEL_RE, text, start + joint.index + 1) === undefined) continue
      value = value.slice(0, joint.index)
      break
    }
    const run = matchAt(DIGIT_RUN_RE, text, start) ?? ''
    if (run.length > value.length && isPhoneRun(run)) value = run
    // "VX: 200 pump": short figures are no account
    if (value === '' || NON_VALUE_RE.test(value) || (/^\d{1,4}$/.test(value) && !/^(?:wechat|微信)/i.test(label[0]))) continue
    out += text.slice(done, start) + allocatePlaceholder(session, 'wechat', value)
    done = start + value.length
  }
  return out + text.slice(done)
}

/** "+49 (0) 30 / 901820" is one number, "+65 6234 5678 / 6765 4321" are two: then the first, the rest is left to the next rules */
function maskIntlPhone(candidate: string, session: RedactionSession): string {
  for (const joint of candidate.matchAll(/[ \t\u00a0\u202f]\//g)) {
    const first = candidate.slice(0, joint.index)
    if (isValidPhoneDigits(first)) return allocatePlaceholder(session, 'phone', first) + candidate.slice(joint.index)
  }
  return isValidPhoneDigits(candidate) ? allocatePlaceholder(session, 'phone', candidate) : candidate
}

/** 对单段文本按固定安全顺序脱敏：邮箱 -> 微信标签 -> 电话 -> 联系人姓名标签 */
function redactStringContent(text: string, session: RedactionSession, codeField = false): string {
  if (text.length === 0) return text

  let current = text

  // 1. 邮箱地址
  for (const re of [EMAIL_RE, PLAIN_EMAIL_RE]) {
    // "3 @ shop.example" is a price: the spaced form needs a letter in front
    current = current.replace(re, (email) => (/^[^@\p{L}]* @|^[^@\p{L}]*\t@/u.test(email) ? email : allocatePlaceholder(session, 'email', email)))
  }

  // 2. 带标签的聊天账号（保留标签前缀，避免手机号规则抢先切分纯数字账号）
  current = redactLabeledAccounts(current, session)
  current = current.replace(BARE_WECHAT_RE, (_full, prefix: string, value: string) => `${prefix}${allocatePlaceholder(session, 'wechat', value)}`)

  // 3. 国际电话、国内手机号、区号座机及带电话标签的号码（严格避免误伤产品型号如 VALVE-304）
  // 带标签的先处理，整段号码不会被后面的规则切开
  current = current.replace(LABELED_PHONE_RE, (full, prefix: string, value: string, at: number, whole: string) => {
    if (!isPhoneRun(value)) return full
    const after = whole.slice(at + full.length, at + full.length + 8)
    if (ROUND_QUANTITIES_RE.test(value) && PIECES_AFTER_RE.test(after)) return full
    // "Cell: 18650-3000" is a battery cell and "Cell: 156/182/210 mm" a size, not a telephone
    if (/^cell/i.test(prefix)) {
      const unit = /^[ \t]?mm(?![A-Za-z])/.test(whole.slice(at + full.length, at + full.length + 4)) ? 'mm' : ''
      if (CELL_CAPACITY_RE.test(value) && MAH_AFTER_RE.test(after)) return full
      if (/^[1-4]\d{3}0-\d{4}$/.test(value) || CELL_SIZES_RE.test(value) || CELL_SIZES_RE.test(value + unit)) return full
    }
    return `${prefix}${maskPhoneRun(value, session)}`
  })
  current = current.replace(BARE_WHATSAPP_RE, (full, prefix: string, value: string) => (isPhoneRun(value) ? `${prefix}${maskPhoneRun(value, session)}` : full))
  current = current.replace(INTL_PHONE_RE, (phone) => maskIntlPhone(phone, session))
  current = current.replace(CN_MOBILE_RE, (phone) => allocatePlaceholder(session, 'phone', phone))
  current = current.replace(LOCAL_PHONE_RE, (phone) =>
    isValidPhoneDigits(phone) && !phone.split(/[ \t]/).every((part) => CHIP_SIZES.has(part)) ? allocatePlaceholder(session, 'phone', phone) : phone,
  )
  current = current.replace(SOLID_PHONE_RE, (phone, at: number, whole: string) => {
    const before = whole.slice(Math.max(0, at - 80), at)
    if (CODE_BEFORE_RE.test(before) || (codeField && phone === whole.trim())) return phone
    if (DRAWING_BEFORE_RE.test(before) && REVISION_AFTER_RE.test(whole.slice(at + phone.length, at + phone.length + 12))) return phone
    return allocatePlaceholder(session, 'phone', phone)
  })

  // wa.me 链接与北美号码
  current = current.replace(WA_LINK_RE, (_full, prefix: string, value: string) => `${prefix}${maskPhoneRun(value, session)}`)
  current = current.replace(US_PHONE_RE, (phone) => (isValueList(phone) ? phone : allocatePlaceholder(session, 'phone', phone)))
  current = current.replace(NEXT_PHONE_RE, (full, prefix: string, value: string) => (isPhoneRun(value) ? `${prefix}${maskPhoneRun(value, session)}` : full))

  // 4. 中英文联系人姓名标签（保留标签前缀）
  return redactLabeledNames(current, session)
}

function splitKeyParts(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.toLowerCase())
}

function classifySensitiveKey(key: string): PiiKind | null {
  const parts = splitKeyParts(key)
  if (parts.length === 0) return null
  const joined = parts.join('_')
  const last = parts[parts.length - 1] ?? ''

  if (last === 'email' || last === 'emails' || joined.endsWith('email_address') || joined.endsWith('email_addresses')) {
    return 'email'
  }
  if (
    last === 'phone' ||
    last === 'phones' ||
    last === 'mobile' ||
    last === 'tel' ||
    last === 'telephone' ||
    last === 'whatsapp' ||
    last === 'fax' ||
    joined.endsWith('phone_number') ||
    joined.endsWith('phone_numbers')
  ) {
    return 'phone'
  }
  if (last === 'wechat' || last === 'wx' || joined.endsWith('wechat_id') || joined.endsWith('wx_id')) {
    return 'wechat'
  }
  if (
    joined === 'contact' ||
    joined === 'contacts' ||
    joined.endsWith('contact_name') ||
    joined.endsWith('person_name') ||
    joined.endsWith('full_name') ||
    joined.endsWith('buyer_name') ||
    joined.endsWith('customer_name') ||
    joined.endsWith('contact_person') ||
    joined === 'first_name' ||
    joined === 'last_name'
  ) {
    return 'person_name'
  }
  return null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function redactNode(value: unknown, parentKey: string | undefined, session: RedactionSession): unknown {
  if (typeof value === 'string') {
    const kind = parentKey === undefined ? null : classifySensitiveKey(parentKey)
    if (kind !== null && value.trim() !== '' && !NON_VALUE_RE.test(value.trim())) {
      // Nothing of such a value stays readable: it goes as a whole unless placeholders already cover all of it
      const trial = redactStringContent(value, { ...createSession(), existingPlaceholders: session.existingPlaceholders })
      if (/[\p{L}\p{N}]/u.test(trial.replace(EXISTING_PLACEHOLDER_RE, ''))) return allocatePlaceholder(session, kind, value)
    }
    const codeField = parentKey !== undefined && CODE_KEY_RE.test(splitKeyParts(parentKey).join('_'))
    const textRedacted = redactStringContent(value, session, codeField)
    if (textRedacted !== value) return textRedacted

    if (parentKey !== undefined) {
      const sensitiveKind = classifySensitiveKey(parentKey)
      const trimmed = value.trim()
      if (sensitiveKind !== null && trimmed.length > 0 && !NON_VALUE_RE.test(trimmed) && !FULL_PLACEHOLDER_RE.test(trimmed)) {
        return allocatePlaceholder(session, sensitiveKind, value)
      }
    }
    return value
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactNode(item, parentKey, session))
  }

  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactNode(v, k, session)
    }
    return out
  }

  return value
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildRestoreRegex(map: RedactionMap): RegExp | null {
  if (map.placeholderToOriginal.size === 0) return null
  const placeholders = Array.from(map.placeholderToOriginal.keys()).sort((a, b) => b.length - a.length)
  return new RegExp(placeholders.map(escapeRegExp).join('|'), 'g')
}

function restoreNode(value: unknown, restoreRe: RegExp, map: RedactionMap): unknown {
  if (typeof value === 'string') {
    return value.replace(restoreRe, (placeholder) => map.placeholderToOriginal.get(placeholder) ?? placeholder)
  }
  if (Array.isArray(value)) {
    return value.map((item) => restoreNode(item, restoreRe, map))
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = restoreNode(v, restoreRe, map)
    }
    return out
  }
  return value
}

/** H1-14 文本双向脱敏：提取邮箱、电话、微信号与联系人姓名并替换为占位符 */
export function redactPiiText(text: string): RedactedTextResult {
  const session = createSession()
  collectExistingPlaceholders(text, session.existingPlaceholders)
  const sanitized = redactStringContent(text, session)
  return {
    text: sanitized,
    map: toRedactionMap(session),
  }
}

/** H1-14 载荷递归脱敏：保留所有非字符串字段（数字、布尔、null）与结构，处理文本与敏感键 */
export function redactPiiPayload<T>(payload: T): RedactedPayloadResult<T> {
  const session = createSession()
  collectExistingPlaceholders(payload, session.existingPlaceholders)
  const sanitized = redactNode(payload, undefined, session) as T
  return {
    sanitized,
    map: toRedactionMap(session),
  }
}

/** H1-14 出模文本还原：单遍扫描将占位符精确还原为原始值 */
export function restorePiiText(text: string, map: RedactionMap): string {
  const restoreRe = buildRestoreRegex(map)
  if (restoreRe === null) return text
  return text.replace(restoreRe, (placeholder) => map.placeholderToOriginal.get(placeholder) ?? placeholder)
}

/** H1-14 出模载荷还原：递归还原结构化 JSON 或嵌套载荷中的全部占位符 */
export function restorePiiPayload<T>(payload: T, map: RedactionMap): T {
  const restoreRe = buildRestoreRegex(map)
  if (restoreRe === null) return payload
  return restoreNode(payload, restoreRe, map) as T
}
