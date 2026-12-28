// The words of the public unsubscribe page, in the languages our mails to buyers are written in (the receipt's set).

export const UNSUBSCRIBE_LANGUAGES = ['en', 'zh-CN', 'zh-TW', 'es', 'fr', 'de', 'pt', 'ru', 'ar', 'ja'] as const
export type UnsubscribeLanguage = (typeof UNSUBSCRIBE_LANGUAGES)[number]

export const isUnsubscribeLanguage = (value: unknown): value is UnsubscribeLanguage => (UNSUBSCRIBE_LANGUAGES as readonly unknown[]).includes(value)

/** a language tag as one of ours */
function ours(tag: string): UnsubscribeLanguage | undefined {
  if (/^zh\b/i.test(tag)) return /^zh[-_](tw|hk|mo|hant)/i.test(tag) ? 'zh-TW' : 'zh-CN'
  const code = tag.split(/[-_]/)[0]?.toLowerCase()
  return isUnsubscribeLanguage(code) ? code : undefined
}

/** The browser's first choice among ours, else English */
export function browserLanguage(acceptLanguage: string | null): UnsubscribeLanguage {
  const wanted = (acceptLanguage ?? '')
    .split(',')
    .map((part) => {
      const [tag = '', ...params] = part.trim().split(';')
      const q = params.map((p) => /^\s*q=([\d.]+)/.exec(p)?.[1]).find(Boolean)
      return { language: ours(tag), q: q === undefined ? 1 : Number(q) }
    })
    .filter((w) => w.language && w.q > 0)
    .sort((a, b) => b.q - a.q)
  return wanted[0]?.language ?? 'en'
}

interface PageWords {
  readonly title: string
  readonly badge: string
  readonly heading: string
  /** {email} is the buyer's own address */
  readonly detail: string
}

interface LanguageWords {
  readonly done: PageWords
  readonly already: PageWords
  readonly invalid: PageWords
}

const words = (
  done: readonly [string, string, string, string],
  already: readonly [string, string],
  invalid: readonly [string, string, string, string],
): LanguageWords => {
  const page = ([title, badge, heading, detail]: readonly [string, string, string, string]) => ({ title, badge, heading, detail })
  return { done: page(done), already: page([done[0], done[1], already[0], already[1]]), invalid: page(invalid) }
}

export const UNSUBSCRIBE_WORDS: Readonly<Record<UnsubscribeLanguage, LanguageWords>> = {
  en: words(
    [
      'Unsubscribed Successfully',
      '1-Click Unsubscribe Confirmed',
      'You have been unsubscribed',
      "Address {email} has been immediately added to this merchant's permanent do-not-send suppression list.",
    ],
    ['You are already unsubscribed', "Address {email} is already on this merchant's do-not-send list. Nothing more is needed."],
    [
      'Invalid Unsubscribe Link',
      'Verification Failed',
      'Invalid or expired unsubscribe link',
      'This unsubscribe token could not be verified. No changes were made.',
    ],
  ),
  'zh-CN': words(
    ['退订成功', '一键退订已确认', '您已退订', '邮箱 {email} 已加入该商家的永久停发名单。'],
    ['您此前已经退订', '邮箱 {email} 已在该商家的停发名单中，无需再做任何操作。'],
    ['退订链接无效', '验证失败', '退订链接无效或已过期', '无法验证此退订链接，未做任何更改。'],
  ),
  'zh-TW': words(
    ['取消訂閱成功', '一鍵取消訂閱已確認', '您已取消訂閱', '信箱 {email} 已加入該商家的永久停發名單。'],
    ['您先前已經取消訂閱', '信箱 {email} 已在該商家的停發名單中，無需再做任何操作。'],
    ['取消訂閱連結無效', '驗證失敗', '取消訂閱連結無效或已過期', '無法驗證此取消訂閱連結，未做任何變更。'],
  ),
  es: words(
    [
      'Baja realizada',
      'Baja con un clic confirmada',
      'Se ha dado de baja',
      'La dirección {email} se ha añadido a la lista permanente de no envío de este comercio.',
    ],
    ['Ya estaba dado de baja', 'La dirección {email} ya figura en la lista de no envío de este comercio. No tiene que hacer nada más.'],
    [
      'Enlace de baja no válido',
      'Error de verificación',
      'Enlace de baja no válido o caducado',
      'No se ha podido verificar este enlace de baja. No se ha cambiado nada.',
    ],
  ),
  fr: words(
    [
      'Désabonnement réussi',
      'Désabonnement en un clic confirmé',
      'Vous êtes désabonné',
      'L’adresse {email} a été ajoutée à la liste d’exclusion permanente de ce marchand.',
    ],
    ['Vous étiez déjà désabonné', 'L’adresse {email} figure déjà sur la liste d’exclusion de ce marchand. Aucune autre action n’est nécessaire.'],
    [
      'Lien de désabonnement non valide',
      'Échec de la vérification',
      'Lien de désabonnement non valide ou expiré',
      'Ce lien de désabonnement n’a pas pu être vérifié. Rien n’a été modifié.',
    ],
  ),
  de: words(
    [
      'Abmeldung erfolgreich',
      'Abmeldung mit einem Klick bestätigt',
      'Sie wurden abgemeldet',
      'Die Adresse {email} wurde in die dauerhafte Sperrliste dieses Händlers aufgenommen.',
    ],
    ['Sie sind bereits abgemeldet', 'Die Adresse {email} steht bereits auf der Sperrliste dieses Händlers. Sie müssen nichts weiter tun.'],
    [
      'Ungültiger Abmeldelink',
      'Prüfung fehlgeschlagen',
      'Ungültiger oder abgelaufener Abmeldelink',
      'Dieser Abmeldelink konnte nicht geprüft werden. Es wurde nichts geändert.',
    ],
  ),
  pt: words(
    [
      'Subscrição cancelada',
      'Cancelamento com um clique confirmado',
      'A sua subscrição foi cancelada',
      'O endereço {email} foi adicionado à lista permanente de não envio deste comerciante.',
    ],
    ['A subscrição já estava cancelada', 'O endereço {email} já consta da lista de não envio deste comerciante. Não precisa de fazer mais nada.'],
    [
      'Ligação de cancelamento inválida',
      'Falha na verificação',
      'Ligação de cancelamento inválida ou expirada',
      'Não foi possível verificar esta ligação. Nada foi alterado.',
    ],
  ),
  ru: words(
    ['Подписка отменена', 'Отписка в один клик подтверждена', 'Вы отписаны', 'Адрес {email} добавлен в постоянный стоп-лист этого продавца.'],
    ['Вы уже отписаны', 'Адрес {email} уже находится в стоп-листе этого продавца. Больше ничего делать не нужно.'],
    [
      'Недействительная ссылка отписки',
      'Проверка не пройдена',
      'Ссылка отписки недействительна или устарела',
      'Не удалось проверить эту ссылку. Ничего не изменено.',
    ],
  ),
  ar: words(
    ['تم إلغاء الاشتراك', 'تم تأكيد إلغاء الاشتراك بنقرة واحدة', 'تم إلغاء اشتراكك', 'أُضيف العنوان {email} إلى قائمة عدم الإرسال الدائمة لدى هذا التاجر.'],
    ['اشتراكك ملغى بالفعل', 'العنوان {email} موجود بالفعل في قائمة عدم الإرسال لدى هذا التاجر. لا يلزم أي إجراء آخر.'],
    ['رابط إلغاء اشتراك غير صالح', 'فشل التحقق', 'رابط إلغاء الاشتراك غير صالح أو منتهي الصلاحية', 'تعذّر التحقق من هذا الرابط. لم يتم إجراء أي تغيير.'],
  ),
  ja: words(
    ['配信停止が完了しました', 'ワンクリック配信停止を確認しました', '配信を停止しました', '{email} を、この事業者の配信停止リストに恒久的に登録しました。'],
    ['すでに配信停止されています', '{email} は、この事業者の配信停止リストにすでに登録されています。これ以上の操作は不要です。'],
    [
      '無効な配信停止リンク',
      '確認できませんでした',
      '配信停止リンクが無効か、期限が切れています',
      'この配信停止リンクは確認できませんでした。何も変更されていません。',
    ],
  ),
}
