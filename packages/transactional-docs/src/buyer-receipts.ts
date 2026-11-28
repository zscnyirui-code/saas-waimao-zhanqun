// D1 覆盖全部 15 种买家站点语言（SITE_LOCALES）的询盘自动受理回执模板（阿拉伯语自动设置 dir="rtl"，绝不承诺未确认事实与价格）。

import type { SiteLocale } from '@platform/core'
import { isRtl } from '@platform/core'
import { escapeHtml, sanitizeHeaderLine } from './sanitize.ts'
import type { RenderedTransactionalMail } from './types.ts'

interface LocalizedBuyerReceiptCopy {
  readonly subjectPrefix: string
  readonly heading: string
  readonly greeting: (buyer: string) => string
  readonly body: (seller: string, refId: string) => string
  readonly referenceLabel: string
  readonly disclaimer: string
  readonly signOff: (seller: string) => string
}

const BUYER_RECEIPT_COPY: Readonly<Record<SiteLocale, LocalizedBuyerReceiptCopy>> = {
  en: {
    subjectPrefix: 'Inquiry Received',
    heading: 'We Have Received Your Inquiry',
    greeting: (buyer) => `Dear ${buyer},`,
    body: (seller, refId) =>
      `Thank you for contacting ${seller}. Your inquiry (Reference: ${refId}) has been logged and assigned to our export sales team for review.`,
    referenceLabel: 'Inquiry Reference ID',
    disclaimer:
      'Please note: This is an automated acknowledgement of receipt only and does not constitute a binding price quotation, inventory reservation, or delivery schedule confirmation.',
    signOff: (seller) => `Best regards, ${seller}`,
  },
  'zh-CN': {
    subjectPrefix: '询盘受理回执',
    heading: '我们已收到您的询盘',
    greeting: (buyer) => `尊敬的 ${buyer}：`,
    body: (seller, refId) => `感谢您联系 ${seller}。您的询盘（受理编号：${refId}）已成功登记，我们的外贸业务团队将尽快核实并回复您。`,
    referenceLabel: '询盘参考编号',
    disclaimer: '重要提示：本邮件仅为系统自动受理回执，不构成对产品价格、库存或交货期的正式承诺；具体商业条款以业务人员审核后发送的正式报价单为准。',
    signOff: (seller) => `此致，${seller}`,
  },
  'zh-TW': {
    subjectPrefix: '詢盤受理回執',
    heading: '我們已收到您的詢盤',
    greeting: (buyer) => `親愛的 ${buyer} 您好：`,
    body: (seller, refId) => `感謝您聯繫 ${seller}。您的詢盤（參考編號：${refId}）已成功受理，我們的業務團隊將盡快審核並與您聯繫。`,
    referenceLabel: '詢盤參考編號',
    disclaimer: '重要說明：本信件僅為系統自動受理通知，並不構成任何價格報價、庫存保留或交期之承諾；最終交易條件以正式核准之報價單為準。',
    signOff: (seller) => `順頌商祺，${seller}`,
  },
  es: {
    subjectPrefix: 'Consulta recibida',
    heading: 'Hemos recibido su consulta comercial',
    greeting: (buyer) => `Estimado/a ${buyer}:`,
    body: (seller, refId) =>
      `Gracias por contactar con ${seller}. Hemos registrado su solicitud (Referencia: ${refId}) y nuestro equipo comercial la revisará a la brevedad.`,
    referenceLabel: 'Número de referencia',
    disclaimer:
      'Aviso importante: Este mensaje es únicamente un acuse de recibo automático y no constituye una oferta vinculante de precios, disponibilidad ni plazos de entrega.',
    signOff: (seller) => `Atentamente, ${seller}`,
  },
  de: {
    subjectPrefix: 'Anfrage eingegangen',
    heading: 'Eingangsbestätigung Ihrer Anfrage',
    greeting: (buyer) => `Guten Tag ${buyer},`,
    body: (seller, refId) =>
      `vielen Dank für Ihre Kontaktaufnahme mit ${seller}. Ihre Anfrage (Referenznummer: ${refId}) ist bei uns eingegangen und wird von unserem Vertriebsteam geprüft.`,
    referenceLabel: 'Anfragereferenz',
    disclaimer:
      'Hinweis: Dies ist eine automatische Eingangsbestätigung und stellt kein verbindliches Preisangebot sowie keine Zusage zu Lieferzeiten oder Spezifikationen dar.',
    signOff: (seller) => `Mit freundlichen Grüßen, ${seller}`,
  },
  fr: {
    subjectPrefix: 'Demande bien reçue',
    heading: 'Accusé de réception de votre demande',
    greeting: (buyer) => `Bonjour ${buyer},`,
    body: (seller, refId) =>
      `Merci d’avoir contacté ${seller}. Votre demande (Référence : ${refId}) a bien été enregistrée et transmise à notre équipe commerciale.`,
    referenceLabel: 'Référence de la demande',
    disclaimer:
      'Remarque : Cet e-mail est un accusé de réception automatique et ne constitue ni un devis ferme, ni un engagement sur les prix ou les délais de livraison.',
    signOff: (seller) => `Cordialement, ${seller}`,
  },
  pt: {
    subjectPrefix: 'Solicitação recebida',
    heading: 'Recebemos a sua solicitação de cotação',
    greeting: (buyer) => `Prezado(a) ${buyer},`,
    body: (seller, refId) =>
      `Obrigado por entrar em contato com ${seller}. Sua consulta (Referência: ${refId}) foi registrada e será analisada pela nossa equipe comercial.`,
    referenceLabel: 'Código de referência',
    disclaimer:
      'Aviso: Esta é apenas uma confirmação automática de recebimento e não representa proposta vinculante de preços, estoque ou prazo de entrega.',
    signOff: (seller) => `Atenciosamente, ${seller}`,
  },
  ar: {
    subjectPrefix: 'تم استلام استفساركم',
    heading: 'تأكيد استلام طلب الاستفسار التجاري',
    greeting: (buyer) => `عزيزي/عزيزتي ${buyer}،`,
    body: (seller, refId) =>
      `شكراً لتواصلكم مع ${seller}. لقد تم تسجيل استفساركم بنجاح تحت الرقم المرجعي (${refId}) وسيقوم فريق المبيعات بمراجعته والرد عليكم قريباً.`,
    referenceLabel: 'الرقم المرجعي للاستفسار',
    disclaimer:
      'ملاحظة هامة: هذه الرسالة مجرد إشعار استلام تلقائي ولا تُعد عرض أسعار ملزماً أو تأكيداً لمواعيد التسليم أو المواصفات غير المؤكدة.',
    signOff: (seller) => `مع خالص التحية، ${seller}`,
  },
  ru: {
    subjectPrefix: 'Запрос получен',
    heading: 'Подтверждение получения вашего запроса',
    greeting: (buyer) => `Здравствуйте, ${buyer}!`,
    body: (seller, refId) =>
      `Благодарим вас за обращение в ${seller}. Ваш запрос (Номер обращения: ${refId}) зарегистрирован и передан специалистам отдела продаж.`,
    referenceLabel: 'Номер запроса',
    disclaimer:
      'Примечание: Данное письмо является автоматическим уведомлением о получении и не является коммерческим предложением или подтверждением цен и сроков поставки.',
    signOff: (seller) => `С уважением, ${seller}`,
  },
  ja: {
    subjectPrefix: 'お問い合わせ受付のお知らせ',
    heading: 'お問い合わせを受け付けました',
    greeting: (buyer) => `${buyer} 様`,
    body: (seller, refId) =>
      `この度は ${seller} へお問い合わせいただき誠にありがとうございます。受付番号「${refId}」にて承りました。担当者より内容を確認の上、改めてご連絡いたします。`,
    referenceLabel: 'お問い合わせ受付番号',
    disclaimer:
      'ご注意：本メールはシステムによる自動受信確認であり、価格・在庫・納期を確定または保証する正式見積書ではありません。',
    signOff: (seller) => `敬具 ${seller}`,
  },
  vi: {
    subjectPrefix: 'Đã tiếp nhận yêu cầu báo giá',
    heading: 'Xác nhận đã nhận yêu cầu của quý khách',
    greeting: (buyer) => `Kính gửi ${buyer},`,
    body: (seller, refId) =>
      `Cảm ơn quý khách đã liên hệ với ${seller}. Yêu cầu của quý khách (Mã tham chiếu: ${refId}) đã được ghi nhận và chuyển đến bộ phận kinh doanh xuất khẩu.`,
    referenceLabel: 'Mã tham chiếu yêu cầu',
    disclaimer:
      'Lưu ý: Đây là email xác nhận tự động, không phải báo giá chính thức và chưa cam kết về đơn giá hay thời gian giao hàng.',
    signOff: (seller) => `Trân trọng, ${seller}`,
  },
  id: {
    subjectPrefix: 'Permintaan Anda telah diterima',
    heading: 'Konfirmasi Penerimaan Permintaan Penawaran',
    greeting: (buyer) => `Yth. ${buyer},`,
    body: (seller, refId) =>
      `Terima kasih telah menghubungi ${seller}. Permintaan Anda (Referensi: ${refId}) telah kami terima dan sedang ditinjau oleh tim penjualan kami.`,
    referenceLabel: 'Nomor Referensi Permintaan',
    disclaimer:
      'Catatan: Email ini merupakan tanda terima otomatis dan bukan penawaran harga mengikat ataupun konfirmasi jadwal pengiriman.',
    signOff: (seller) => `Hormat kami, ${seller}`,
  },
  ms: {
    subjectPrefix: 'Pertanyaan diterima',
    heading: 'Pengesahan Penerimaan Pertanyaan Anda',
    greeting: (buyer) => `Yang Dihormati ${buyer},`,
    body: (seller, refId) =>
      `Terima kasih kerana menghubungi ${seller}. Pertanyaan anda (Rujukan: ${refId}) telah direkodkan dan akan disemak oleh pasukan jualan kami.`,
    referenceLabel: 'ID Rujukan Pertanyaan',
    disclaimer:
      'Perhatian: E-mel ini hanyalah pengesahan penerimaan automatik dan bukan sebut harga rasmi atau jaminan harga serta tempoh penghantaran.',
    signOff: (seller) => `Yang benar, ${seller}`,
  },
  th: {
    subjectPrefix: 'ได้รับคำสั่งสอบถามของคุณแล้ว',
    heading: 'ยืนยันการรับข้อมูลการติดต่อสอบถาม',
    greeting: (buyer) => `เรียน คุณ ${buyer}`,
    body: (seller, refId) =>
      `ขอขอบคุณที่ติดต่อ ${seller} เราได้รับรายการสอบถามของคุณแล้ว (รหัสอ้างอิง: ${refId}) และทีมฝ่ายขายกำลังตรวจสอบรายละเอียดเพื่อติดต่อกลับ`,
    referenceLabel: 'รหัสอ้างอิงการสอบถาม',
    disclaimer:
      'หมายเหตุ: อีเมลฉบับนี้เป็นการแจ้งรับเรื่องอัตโนมัติเท่านั้น ไม่ถือเป็นใบเสนอราคาที่มีผลผูกพันหรือการยืนยันราคาและกำหนดการส่งมอบ',
    signOff: (seller) => `ขอแสดงความนับถือ ${seller}`,
  },
  ko: {
    subjectPrefix: '문의 접수 완료 안내',
    heading: '귀하의 문의가 정상적으로 접수되었습니다',
    greeting: (buyer) => `${buyer} 님께,`,
    body: (seller, refId) =>
      `${seller}에 문의해 주셔서 감사합니다. 귀하의 문의(접수 번호: ${refId})가 정상 등록되었으며 담당 영업팀에서 검토 후 회신드리겠습니다.`,
    referenceLabel: '문의 참조 번호',
    disclaimer:
      '안내 말씀: 본 메일은 자동 발송된 접수 확인서이며, 확정된 가격 견적이나 납기 및 재고 보증을 의미하지 않습니다.',
    signOff: (seller) => `감사합니다. ${seller} 드림`,
  },
}

export function renderBuyerInquiryReceiptMail(input: {
  readonly locale: SiteLocale
  readonly sellerDisplayName: string
  readonly buyerName: string
  readonly inquiryReferenceId: string
}): RenderedTransactionalMail {
  const copy = BUYER_RECEIPT_COPY[input.locale]
  const rtl = isRtl(input.locale)
  const dirAttr = rtl ? ' dir="rtl"' : ''
  const textAlignStyle = rtl ? 'text-align: right;' : 'text-align: left;'

  const safeSellerHtml = escapeHtml(input.sellerDisplayName)
  const safeBuyerHtml = escapeHtml(input.buyerName)
  const safeRefHtml = escapeHtml(input.inquiryReferenceId)

  const subject = sanitizeHeaderLine(`${copy.subjectPrefix} [${input.inquiryReferenceId}] — ${input.sellerDisplayName}`)

  const htmlBody = [
    `<div lang="${escapeHtml(input.locale)}"${dirAttr} style="font-family: system-ui, -apple-system, sans-serif; color: #111827; max-width: 640px; line-height: 1.6; ${textAlignStyle}">`,
    `  <h2>${escapeHtml(copy.heading)}</h2>`,
    `  <p>${copy.greeting(safeBuyerHtml)}</p>`,
    `  <p>${copy.body(`<strong>${safeSellerHtml}</strong>`, `<code>${safeRefHtml}</code>`)}</p>`,
    `  <p><strong>${escapeHtml(copy.referenceLabel)}:</strong> <code>${safeRefHtml}</code></p>`,
    `  <p style="font-size: 0.875rem; color: #4b5563;">${escapeHtml(copy.disclaimer)}</p>`,
    `  <p>${copy.signOff(safeSellerHtml)}</p>`,
    '</div>',
  ].join('\n')

  const textBody = [
    copy.heading,
    '',
    copy.greeting(input.buyerName),
    copy.body(input.sellerDisplayName, input.inquiryReferenceId),
    `${copy.referenceLabel}: ${input.inquiryReferenceId}`,
    '',
    copy.disclaimer,
    '',
    copy.signOff(input.sellerDisplayName),
  ].join('\n')

  return {
    subject,
    htmlBody,
    textBody,
  }
}
