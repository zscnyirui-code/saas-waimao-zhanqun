// The words around a certificate on the public certificates page, in every site language (B2-09 wording rule).
import type { SiteLocale } from '@platform/core'

const w = (holder: string, madeBy: string, models: string, selfDeclared: string) => ({ holder, madeBy, models, selfDeclared })

export const CERTIFICATE_WORDS: Record<SiteLocale, ReturnType<typeof w>> = {
  en: w('Holder', 'Manufactured by certified partner', 'Models', 'Self-declaration'),
  'zh-CN': w('持证人', '由持证工厂生产', '适用型号', '自我声明'),
  'zh-TW': w('持證人', '由持證工廠生產', '適用型號', '自我聲明'),
  es: w('Titular', 'Fabricado por un socio certificado', 'Modelos', 'Autodeclaración'),
  de: w('Inhaber', 'Hergestellt von einem zertifizierten Partner', 'Modelle', 'Eigenerklärung'),
  fr: w('Titulaire', 'Fabriqué par un partenaire certifié', 'Modèles', 'Autodéclaration'),
  pt: w('Titular', 'Fabricado por parceiro certificado', 'Modelos', 'Autodeclaração'),
  ar: w('حامل الشهادة', 'من تصنيع شريك حاصل على الشهادة', 'الطرازات', 'إقرار ذاتي'),
  ru: w('Держатель', 'Произведено сертифицированным партнёром', 'Модели', 'Самодекларация'),
  ja: w('認証保有者', '認証取得工場で製造', '対象型番', '自己宣言'),
  vi: w('Đơn vị được cấp', 'Sản xuất bởi đối tác được chứng nhận', 'Mẫu', 'Tự công bố'),
  id: w('Pemegang', 'Diproduksi oleh mitra bersertifikat', 'Model', 'Deklarasi mandiri'),
  ms: w('Pemegang', 'Dikilangkan oleh rakan kongsi bertauliah', 'Model', 'Pengisytiharan sendiri'),
  th: w('ผู้ถือใบรับรอง', 'ผลิตโดยพันธมิตรที่ได้รับการรับรอง', 'รุ่น', 'การรับรองตนเอง'),
  ko: w('인증 보유자', '인증받은 협력사에서 제조', '적용 모델', '자기 적합성 선언'),
}

/** The line under a certificate's name on the public page: standard, models and whose certificate it is. */
export function certificateScopeLine(
  words: ReturnType<typeof w>,
  cert: {
    readonly standard?: string | null
    readonly applicableModels?: readonly string[] | null
    readonly holderName: string
    readonly holderIsSelf?: boolean
    readonly claimScope?: string | null
  },
): string {
  const holder = cert.holderName.trim()
  const partner = cert.claimScope === 'MADE_BY_HOLDER' || (cert.holderIsSelf === false && cert.claimScope !== 'AS_HOLDER')
  return [
    cert.standard?.trim(),
    cert.applicableModels?.length ? `${words.models}: ${cert.applicableModels.join(', ')}` : '',
    holder ? (partner ? `${words.madeBy} (${holder})` : `${words.holder}: ${holder}`) : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/** A scheme code as a title: "OWN_BSCI" reads BSCI, without the prefixes that only mark whose code it is. */
export const schemeTitle = (code: string): string => code.replace(/^(?:(?:OWN|CERT|X)_)+/, '').replaceAll('_', ' ')
