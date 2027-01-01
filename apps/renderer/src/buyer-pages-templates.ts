// BUYER-SITE-TEMPLATES-SLICE · 买家端 11 套完整页面模板静态渲染器（对齐 Figma 2:7 / 45:2 / 312:119950）。
// 覆盖：B05 询盘车（含 BX/M/basket）、B06 三级分类静态搜索、B07 工厂实力与核验认证、B08 OEM/ODM 工程方案、
// B09 技术下载与 FAQ（含 FAQPage JSON-LD）、B11 隐私/AI 披露/Cookie/DSAR、B12 404 与中性停用双态页、
// P01 在线报价单与形式发票 PI、P02/P05 里程碑收款结账与水单上传、P03 防诈骗扫码核验、P04 支付结果三态收据。
// 硬守卫：零第三方脚本、全量 XSS 转义、单页 CSS+JS <= 70KB、prefers-reduced-motion 降级、1440px/390px + RTL 零溢出。

import { gzipSync } from 'node:zlib'
import { isRtl, type SiteLocale } from '@platform/core'
import type { AttachmentFieldCopy } from './block-html.ts'
import { type BasketCatalogEntry, basketAddLinkHtml, basketCatalogHtml, basketItemHtml, basketItemsSlot } from './buyer-basket-add.ts'
import { BUYER_AFTER_AC_STATES, type BuyerAfterAcPageInput, type BuyerAfterAcState, renderBuyerAfterAcPage } from './buyer-quote-ac-after.ts'
import {
  type BuyerBankVerifyAcPageInput,
  type BuyerCheckoutAcPageInput,
  renderBuyerBankVerifyAcPage,
  renderBuyerCheckoutAcPage,
} from './buyer-quote-ac-checkout.ts'
import { type BuyerOutcomeAcPageInput, type BuyerOutcomeAcState, renderBuyerOutcomeAcPage } from './buyer-quote-ac-outcome.ts'
import { type BuyerQuoteAcPageInput, renderBuyerQuoteAcPage } from './buyer-quote-ac-states.ts'
import { type BuyerThemePresetId, buildBuyerThemeCss } from './buyer-site-themes.ts'
import { certificateAttr, certificateBlockAttr } from './certificate-marks.ts'
import { limitInquiryFields, REFUSED_FIELD_JS } from './inquiry-field-limits.ts'
import { MAX_COMPRESSED_SCRIPT_BYTES } from './perf-audit.ts'

export type BuyerPageTemplateId =
  | 'B05_INQUIRY_BASKET'
  | 'B06_CATALOG_SEARCH'
  | 'B07_FACTORY_CAPABILITIES'
  | 'B08_OEM_ODM'
  | 'B09_DOWNLOADS_FAQ'
  | 'B11_PRIVACY_DSAR'
  | 'B12_NOT_FOUND_OR_SUSPENDED'
  | 'P01_QUOTE_PI'
  | 'P02_MILESTONE_CHECKOUT'
  | 'P03_ANTIFRAUD_BANK_VERIFY'
  | 'P04_PAYMENT_OUTCOME'

export interface BuyerPageShellOptions {
  readonly locale: SiteLocale
  readonly themePreset: BuyerThemePresetId
  readonly brandName: string
  readonly legalEntityName: string
  readonly companyAddress?: string
  readonly contactEmail?: string
  readonly basketCount?: number
  readonly activeNav?: 'home' | 'products' | 'factory' | 'oem' | 'downloads' | 'contact' | 'basket' | 'quote' | 'payment'
  readonly includeStickyMobileBar?: boolean
  readonly whatsappHref?: string
  readonly reportSiteHref?: string
  readonly languageSwitchHrefs?: Readonly<Partial<Record<SiteLocale, string>>>
}

export interface RenderedBuyerPageArtifact {
  readonly pageId: BuyerPageTemplateId
  readonly figmaNodeId: string
  readonly locale: SiteLocale
  readonly dir: 'ltr' | 'rtl'
  readonly themePreset: BuyerThemePresetId
  readonly html: string
  readonly cssBytes: number
  readonly jsBytes: number
  readonly totalCriticalBytes: number
  readonly totalCriticalGzipBytes: number
  readonly thirdPartyScriptCount: number
}

export interface InquiryBasketItemInput {
  readonly sku: string
  readonly name: string
  readonly specSummary: string
  readonly moq: number
  readonly quantity: number
  readonly unitLabel?: string
}

export interface InquiryBasketAttachmentInput {
  readonly filename: string
  readonly sizeLabel: string
  readonly scanStatus: 'clean' | 'scanning'
}

export interface InquiryBasketPageInput extends BuyerPageShellOptions {
  /** the products that may be added by address; absent: any (a preview without a product list) */
  readonly catalog?: readonly BasketCatalogEntry[]
  readonly items: readonly InquiryBasketItemInput[]
  readonly attachments?: readonly InquiryBasketAttachmentInput[]
  readonly mode?: 'basket' | 'invalid' | 'review' | 'sent' | 'receipt'
  readonly receiptCode?: string
  readonly formAction?: string
}

export interface CatalogCategoryNode {
  readonly id: string
  readonly name: string
  readonly count: number
  readonly children?: readonly CatalogCategoryNode[]
}

export interface CatalogProductItem {
  /** the product has no SKU or model number of its own: it cannot be put in the basket */
  readonly noBasket?: boolean
  readonly id: string
  readonly sku: string
  readonly name: string
  readonly categoryPath: readonly string[]
  /** The product's category and its ancestors; a category product grid matches on these. */
  readonly categoryIds?: readonly string[]
  readonly powerLabel?: string
  readonly certifications: readonly string[]
  readonly moqLabel: string
  readonly tieredPricingConfirmed?: boolean
  readonly detailHref: string
  /** by certificate name: see certificate-marks */
  readonly certificationMarks?: Readonly<Record<string, string>>
}

export interface CatalogSearchPageInput extends BuyerPageShellOptions {
  readonly categories: readonly CatalogCategoryNode[]
  readonly products: readonly CatalogProductItem[]
  readonly initialQuery?: string
  readonly certificationFilters?: readonly string[]
  /** certificates someone else holds, by the name shown: the words that say so (B2-09) */
  readonly certificationHolders?: Readonly<Record<string, string>>
  readonly certificationMarks?: Readonly<Record<string, string>>
}

export interface FactoryCapabilitiesPageInput extends BuyerPageShellOptions {
  readonly confirmedMetrics: readonly {
    readonly label: string
    readonly value: string
    readonly detail: string
    readonly factRefId?: string
    readonly mark?: string
  }[]
  readonly qcStages: readonly { readonly title: string; readonly description: string }[]
  readonly certifications: readonly {
    readonly mark?: string
    readonly name: string
    readonly certificateNo: string
    readonly issuer: string
    readonly validUntil: string
    readonly scopeNote: string
    readonly downloadHref?: string
  }[]
}

export interface OemOdmEngineeringPageInput extends BuyerPageShellOptions {
  /** a trade code; lighting and small appliances ask their own questions, any other trade neutral ones */
  readonly industry: string
  readonly processSteps: readonly { readonly stepNumber: number; readonly title: string; readonly details: string }[]
  readonly customFields?: readonly { readonly name: string; readonly label: string; readonly placeholder: string; readonly required?: boolean }[]
  readonly formAction?: string
}

export interface TechnicalDownloadsFaqPageInput extends BuyerPageShellOptions {
  readonly downloads: readonly {
    readonly id: string
    readonly title: string
    readonly format: 'IES' | 'PDF' | 'CAD' | 'DOC'
    readonly sizeLabel: string
    readonly category: string
    readonly href: string
  }[]
  readonly faqs: readonly { readonly question: string; readonly answer: string }[]
}

export interface PrivacyCookieDsarPageInput extends BuyerPageShellOptions {
  readonly controllerName: string
  readonly processorName: string
  readonly subProcessors: readonly {
    readonly name: string
    readonly purpose: string
    readonly region: string
    readonly retentionPolicy: string
  }[]
  readonly dsarFormAction?: string
  readonly cookieConsentDefault?: 'essential_only'
}

export interface NotFoundOrSuspendedPageInput extends BuyerPageShellOptions {
  readonly variant: 'not_found' | 'suspended'
  readonly requestedPath?: string
  readonly homeHref?: string
  readonly catalogHref?: string
  readonly supportEmail?: string
}

export interface BuyerQuotePiPageInput extends BuyerQuoteAcPageInput {}

export interface MilestoneCheckoutPageInput extends BuyerCheckoutAcPageInput {}

export interface AntiFraudBankVerifyPageInput extends BuyerBankVerifyAcPageInput {}

export interface OrderProgressAfterPageInput extends BuyerAfterAcPageInput {}

export type BuyerLegacyOutcomeState = 'pending_verification' | 'expired_or_failed'

export interface PaymentOutcomeReceiptPageInput
  extends Omit<BuyerOutcomeAcPageInput, 'outcome'>,
    Partial<Omit<BuyerAfterAcPageInput, keyof BuyerOutcomeAcPageInput | 'state'>> {
  readonly outcome: BuyerOutcomeAcState | BuyerLegacyOutcomeState | BuyerAfterAcState
}

export interface BuyerTemplateAuditResult {
  readonly passed: boolean
  readonly thirdPartyScriptCount: number
  readonly externalResourceCount: number
  readonly criticalPathBytes: number
  readonly criticalPathGzipBytes: number
  readonly maxAllowedCriticalBytes: number
  readonly hasReducedMotionFallback: boolean
  readonly hasAccessibleLandmarks: boolean
  readonly hasLogicalRtlProperties: boolean
  readonly violations: readonly string[]
}

type CopyLang = 'en' | 'zh-CN' | 'zh-TW' | 'ar'

interface BuyerCopy {
  readonly skipToMain: string
  readonly primaryNavLabel: string
  readonly langNavLabel: string
  readonly stickyBarLabel: string
  readonly navHome: string
  readonly navProducts: string
  readonly navFactory: string
  readonly navOem: string
  readonly navDownloads: string
  readonly navContact: string
  readonly navBasket: string
  readonly sendInquiry: string
  readonly whatsapp: string
  readonly privacyPolicy: string
  readonly cookieSettings: string
  readonly dsarLink: string
  readonly reportSite: string
  readonly basketTitle: string
  readonly basketEyebrow: string
  readonly basketSubtitle: string
  readonly basketAttachmentsTitle: string
  readonly basketAttachmentsHint: string
  readonly attachmentTypeError: string
  readonly attachmentSizeError: string
  readonly attachmentCountError: string
  readonly attachmentInfectedError: string
  readonly attachmentUnscannableError: string
  readonly attachmentUnavailableError: string
  readonly attachmentBusyError: string
  readonly attachmentRemove: string
  /** {name} is replaced with the file name. */
  readonly attachmentRemoved: string
  readonly basketFormTitle: string
  readonly contactName: string
  readonly businessEmail: string
  readonly businessEmailHint: string
  readonly companyCountry: string
  readonly projectRequirements: string
  readonly antiSpamNote: string
  readonly submitRfq: string
  readonly basketEmpty: string
  readonly stepBasket: string
  readonly stepReview: string
  readonly stepReceipt: string
  readonly invalidEmailNotice: string
  readonly receiptHeading: string
  readonly catalogTitle: string
  readonly catalogEyebrow: string
  readonly catalogSearchLabel: string
  readonly catalogSearchPlaceholder: string
  readonly catalogCategoriesTitle: string
  readonly catalogCertsTitle: string
  readonly catalogTieredBadge: string
  readonly catalogViewDetails: string
  readonly catalogAddBasket: string
  readonly catalogEmpty: string
  readonly factoryTitle: string
  readonly factoryTitleCertified: string
  readonly factoryEyebrow: string
  readonly factorySubtitle: string
  readonly factoryQcTitle: string
  readonly factoryCertTitle: string
  readonly factoryCertPolicy: string
  readonly factoryDownloadCert: string
  readonly oemTitle: string
  readonly oemEyebrow: string
  readonly oemProcessTitle: string
  readonly oemFormTitle: string
  readonly oemSubmit: string
  readonly inquiryConsent: string
  readonly formSending: string
  readonly formAccepted: string
  readonly formIncomplete: string
  readonly formForbidden: string
  readonly formRateLimited: string
  readonly formRejected: string
  readonly formUnconfirmed: string
  readonly dsarAccepted: string
  readonly dsarRejected: string
  readonly dsarUnconfirmed: string
  readonly downloadsTitle: string
  readonly downloadsEyebrow: string
  readonly downloadsSubtitle: string
  readonly faqTitle: string
  readonly downloadAction: string
  readonly privacyTitle: string
  readonly privacyEyebrow: string
  readonly controllerLabel: string
  readonly processorLabel: string
  readonly subProcessorsTitle: string
  readonly cookiePanelTitle: string
  readonly cookieDefaultNotice: string
  readonly cookieDecline: string
  readonly cookieAllow: string
  readonly dsarTitle: string
  readonly dsarTypeLabel: string
  readonly dsarAccess: string
  readonly dsarRectify: string
  readonly dsarDelete: string
  readonly dsarSubmit: string
  readonly notFoundTitle: string
  readonly notFoundBody: string
  readonly suspendedTitle: string
  readonly suspendedBody: string
  readonly backHome: string
  readonly browseCatalog: string
  readonly quoteTitle: string
  readonly quoteEyebrow: string
  readonly milestonesTitle: string
  readonly acceptAndPay: string
  readonly requestRevision: string
  readonly downloadPiPdf: string
  readonly checkoutTitle: string
  readonly checkoutEyebrow: string
  readonly pciNoticeTitle: string
  readonly pciNoticeBody: string
  readonly paymentMethodTitle: string
  readonly airwallexDesc: string
  readonly paypalDesc: string
  readonly bankWireTitle: string
  readonly slipUploadLabel: string
  readonly verifyAccountCta: string
  readonly proceedToPay: string
  readonly verifyTitle: string
  readonly verifyEyebrow: string
  readonly verifyAttestedBadge: string
  readonly verifyFingerprintTitle: string
  readonly verifyAlertTitle: string
  readonly verifyReturnCta: string
  readonly verifyReportCta: string
  readonly outcomeTitle: string
  readonly outcomeEyebrow: string
  readonly outcomePaidBadge: string
  readonly outcomePaidHeading: string
  readonly outcomePendingBadge: string
  readonly outcomePendingHeading: string
  readonly outcomeExpiredBadge: string
  readonly outcomeExpiredHeading: string
  readonly outcomeExpiredSafeNote: string
  readonly downloadReceiptPdf: string
  readonly reuploadSlip: string
  readonly openLatestPi: string
  readonly contactSales: string
  readonly basketStepsLabel: string
  readonly qtyLabel: string
  readonly invalidEmailShort: string
  readonly catalogItemsSuffix: string
  readonly factoryKpisLabel: string
  readonly certColName: string
  readonly certColNumber: string
  readonly certColIssuer: string
  readonly certColValidUntil: string
  readonly certColReport: string
  readonly oemStepPrefix: string
  readonly oemLightingOpticalLabel: string
  readonly oemLightingOpticalPlaceholder: string
  readonly oemLightingDriverLabel: string
  readonly oemLightingDriverPlaceholder: string
  readonly oemLightingCertsLabel: string
  readonly oemLightingCertsPlaceholder: string
  readonly oemApplianceVoltageLabel: string
  readonly oemApplianceVoltagePlaceholder: string
  readonly oemApplianceCapacityLabel: string
  readonly oemApplianceCapacityPlaceholder: string
  readonly oemApplianceCertsLabel: string
  readonly oemApplianceCertsPlaceholder: string
  readonly oemGeneralSpecLabel: string
  readonly oemGeneralSpecPlaceholder: string
  readonly oemGeneralMaterialLabel: string
  readonly oemGeneralMaterialPlaceholder: string
  readonly oemGeneralCertsPlaceholder: string
  readonly subProcColProvider: string
  readonly subProcColPurpose: string
  readonly subProcColResidency: string
  readonly subProcColRetention: string
  readonly cookieAllowStatus: string
  readonly cookieDeclineStatus: string
  readonly quoteMilestonePrefix: string
  readonly quoteValidUntilPrefix: string
  readonly quoteLineItemsLabel: string
  readonly quoteColSku: string
  readonly quoteColDesc: string
  readonly quoteColQty: string
  readonly quoteColUnitPrice: string
  readonly quoteColSubtotal: string
  readonly quoteTotalLabel: string
  readonly checkoutSummaryLabel: string
  readonly checkoutBeneficiaryLabel: string
  readonly checkoutBankLabel: string
  readonly checkoutSwiftLabel: string
  readonly checkoutRefLabel: string
  readonly verifyPiLabel: string
  readonly verifyDepositLabel: string
  readonly verifyEntityLabel: string
  readonly verifyBankLabel: string
  readonly verifySwiftLabel: string
  readonly verifyLockedAccountLabel: string
  readonly verifyLastChangeLabel: string
  readonly outcomeFulfillmentLabel: string
  readonly outcomeTxIdLabel: string
  readonly outcomeUploadedSlipLabel: string
}

const COPY: Readonly<Record<CopyLang, BuyerCopy>> = {
  en: {
    skipToMain: 'Skip to main content',
    primaryNavLabel: 'Primary navigation',
    langNavLabel: 'Language selector',
    stickyBarLabel: 'Quick inquiry bar',
    navHome: 'Home',
    navProducts: 'Products',
    navFactory: 'Factory',
    navOem: 'OEM / ODM',
    navDownloads: 'Downloads',
    navContact: 'Contact',
    navBasket: 'Inquiry Basket',
    sendInquiry: 'Send Inquiry',
    whatsapp: 'WhatsApp',
    privacyPolicy: 'Privacy Policy',
    cookieSettings: 'Cookie Settings',
    dsarLink: 'Data Rights (DSAR)',
    reportSite: 'Report this site',
    basketTitle: 'Multi-Product Inquiry Basket & Drawing Attachments',
    basketEyebrow: 'Inquiry / Buyer Portal',
    basketSubtitle: 'Saved locally before submission. Combine multiple models and project files into one structured RFQ.',
    basketAttachmentsTitle: 'Engineering Drawings & BOM Attachments',
    basketAttachmentsHint: 'PDF, DWG, DXF, STEP, JPG or PNG · up to 3 files, 5 MB each, 9 MB together · only the seller can open them.',
    attachmentTypeError: 'This file type is not accepted. Attach a PDF, DWG, DXF, STEP, JPG or PNG file.',
    attachmentSizeError: 'The files are too large: at most 5 MB each and 9 MB together.',
    attachmentCountError: 'Attach at most 3 files.',
    attachmentInfectedError: 'A file did not pass the virus check. Remove it and send again.',
    attachmentUnscannableError: 'A file cannot be checked for viruses: it is password-protected or too large to scan. Remove it or attach an unprotected copy.',
    attachmentUnavailableError: 'Files cannot be accepted right now. Remove them and send your inquiry without files.',
    attachmentBusyError: 'Too many files are being uploaded right now. Please send again in a moment.',
    attachmentRemove: 'Remove',
    attachmentRemoved: '{name} removed.',
    basketFormTitle: 'Submit Combined RFQ',
    contactName: 'Contact Name *',
    businessEmail: 'Business Email *',
    businessEmailHint: 'We reply to this address.',
    companyCountry: 'Company & Destination Port (Optional)',
    projectRequirements: 'Project Requirements *',
    antiSpamNote: 'Invisible anti-spam protection active (rate limiting + honeypot, zero CAPTCHA puzzles).',
    submitRfq: 'Submit Inquiry Basket',
    basketEmpty: 'Your inquiry basket has no items yet. Browse the product catalog to add models.',
    stepBasket: '1. Basket',
    stepReview: '2. Review',
    stepReceipt: '3. Receipt',
    invalidEmailNotice: 'Your request has not been submitted. Please check the email format; all other entries are preserved.',
    receiptHeading: 'Inquiry Received · Confirmation Receipt',
    catalogTitle: 'Product Catalog & Instant Static Search',
    catalogEyebrow: 'Browse by category',
    catalogSearchLabel: 'Instant static search (zero server latency)',
    catalogSearchPlaceholder: 'Search wattage, SKU, certification (e.g. 150W ENEC)...',
    catalogCategoriesTitle: 'Categories',
    catalogCertsTitle: 'Verified Certifications',
    catalogTieredBadge: 'Tiered Pricing Confirmed',
    catalogViewDetails: 'View Details',
    catalogAddBasket: 'Add to Basket',
    catalogEmpty: 'No matching models found for the current filters.',
    factoryTitle: 'Factory and company information',
    factoryTitleCertified: 'Factory, company information and certificates',
    factoryEyebrow: 'Factory and company',
    factorySubtitle: 'Information confirmed by the supplier.',
    factoryQcTitle: 'Production & Quality Control Workflow',
    factoryCertTitle: 'Valid Certifications Matrix',
    factoryCertPolicy:
      'Expired certificates are automatically removed on expiry date. Whole-luminaire UL Listed marks are never mixed with component UL Recognized marks.',
    factoryDownloadCert: 'Download Report',
    oemTitle: 'OEM / ODM Engineering & Private Label Solutions',
    oemEyebrow: 'Customization Engineering',
    oemProcessTitle: 'Engineering & Production Process',
    oemFormTitle: 'Industry Customization RFQ',
    oemSubmit: 'Request Engineering Proposal',
    inquiryConsent: 'I agree that these details are used to reply to my inquiry.',
    formSending: 'Sending…',
    formAccepted: 'Inquiry received. Reference: {ref}',
    formIncomplete: 'Enter your name, a valid email and your requirements, and tick the consent box.',
    formForbidden: 'The human check did not pass. Complete it and send again.',
    formRateLimited: 'Too many submissions. Please try again later.',
    formRejected: 'Your inquiry was not accepted. Your entries are kept; please check them and try again.',
    formUnconfirmed: 'We could not confirm that this was received. Your entries are kept; please send again.',
    dsarAccepted: 'Request received. We will reply to {email}.',
    dsarRejected: 'Your request was not accepted. Your entries are kept; please try again later.',
    dsarUnconfirmed: 'We could not confirm that your request was received. Your entries are kept; please send again.',
    downloadsTitle: 'Technical Downloads & Frequently Asked Questions',
    downloadsEyebrow: 'IES / PDF Datasheets & FAQ',
    downloadsSubtitle: 'Photometric IES files, product datasheets, and installation manuals.',
    faqTitle: 'Frequently Asked Questions',
    downloadAction: 'Download',
    privacyTitle: 'Privacy Policy, AI Transparency & Data Rights (DSAR)',
    privacyEyebrow: 'Compliance & Data Protection',
    controllerLabel: 'Data Controller',
    processorLabel: 'Data Processor',
    subProcessorsTitle: 'Active AI Sub-processors & Data Residency',
    cookiePanelTitle: 'Cookie Preferences (Non-blocking)',
    cookieDefaultNotice: 'Zero non-essential cookies are loaded by default before your explicit consent.',
    cookieDecline: 'Essential Only',
    cookieAllow: 'Allow Analytics',
    dsarTitle: 'Buyer Data Subject Access Request (DSAR)',
    dsarTypeLabel: 'Request Type *',
    dsarAccess: 'Access my inquiry data',
    dsarRectify: 'Rectify contact information',
    dsarDelete: 'Erase my personal data',
    dsarSubmit: 'Submit Data Request',
    notFoundTitle: '404 · Page Not Found',
    notFoundBody: 'The requested page could not be found or has been moved. Return to the catalog to continue browsing.',
    suspendedTitle: 'Storefront Temporarily Unavailable',
    suspendedBody: 'This storefront is currently unavailable. Please check back later or contact the business directly via your existing channel.',
    backHome: 'Return to Home',
    browseCatalog: 'Browse Products',
    quoteTitle: 'Online Quotation & Proforma Invoice (PI)',
    quoteEyebrow: 'Signed Buyer Link',
    milestonesTitle: 'Milestone Payment Schedule',
    acceptAndPay: 'Accept & Proceed to Deposit',
    requestRevision: 'Request Revision',
    downloadPiPdf: 'Download Proforma Invoice PDF',
    checkoutTitle: 'Milestone Payment Checkout',
    checkoutEyebrow: 'Direct Merchant Licensed Settlement',
    pciNoticeTitle: 'PCI-DSS Zero Card-Handling Guarantee',
    pciNoticeBody: 'Card and wallet payments redirect directly to licensed Airwallex or PayPal hosted pages. This site never collects or stores card numbers.',
    paymentMethodTitle: 'Select Payment Method',
    airwallexDesc: 'Visa / Mastercard / Apple Pay / SEPA · Redirects to official Airwallex hosted checkout.',
    paypalDesc: 'Express PayPal wallet redirect with signed status webhook confirmation.',
    bankWireTitle: 'Bank Wire (T/T) + Remittance Slip Upload',
    slipUploadLabel: 'Upload Bank Wire Slip (PDF / Photo)',
    verifyAccountCta: 'Verify Beneficiary Bank Account Before Wiring',
    proceedToPay: 'Proceed to Secure Checkout',
    verifyTitle: 'Verify Beneficiary Bank Account',
    verifyEyebrow: 'Anti-Fraud Bank Fingerprint',
    verifyAttestedBadge: 'Platform Attestation Verified',
    verifyFingerprintTitle: 'Locked Beneficiary Account Fingerprint',
    verifyAlertTitle: 'Anti-Scam Warning',
    verifyReturnCta: 'Digits Match — Return to Checkout',
    verifyReportCta: 'Mismatch — Report Immediately',
    outcomeTitle: 'Payment Status & Electronic Receipt',
    outcomeEyebrow: 'Order Payment Verification',
    outcomePaidBadge: 'Paid · Verified',
    outcomePaidHeading: 'Hosted Payment Confirmed',
    outcomePendingBadge: 'Pending Verification',
    outcomePendingHeading: 'Bank Wire Slip Received · Under Finance Review',
    outcomeExpiredBadge: 'Expired / Superseded',
    outcomeExpiredHeading: 'Payment Link Expired or Superseded',
    outcomeExpiredSafeNote: 'Each payment link is single-use and automatically invalidated when a quotation is revised. No duplicate charge can occur.',
    downloadReceiptPdf: 'Download Official Receipt PDF',
    reuploadSlip: 'Upload Clearer Wire Slip',
    openLatestPi: 'Open Latest Proforma Invoice',
    contactSales: 'Contact Sales Representative',
    basketStepsLabel: 'Inquiry steps',
    qtyLabel: 'Qty',
    invalidEmailShort: 'Invalid email',
    catalogItemsSuffix: 'items',
    factoryKpisLabel: 'Company figures',
    certColName: 'Certification',
    certColNumber: 'Number',
    certColIssuer: 'Issuer',
    certColValidUntil: 'Valid Until',
    certColReport: 'Report',
    oemStepPrefix: 'Step',
    oemLightingOpticalLabel: 'Beam Angle / Optics & CCT',
    oemLightingOpticalPlaceholder: 'e.g. 90° asymmetric, 4000K, CRI>90',
    oemLightingDriverLabel: 'Driver & Smart Control Protocol',
    oemLightingDriverPlaceholder: 'e.g. 0-10V / DALI-2 / Zigbee',
    oemLightingCertsLabel: 'Target Market Certifications',
    oemLightingCertsPlaceholder: 'e.g. ENEC / CE / UL Listed',
    oemApplianceVoltageLabel: 'Voltage, Frequency & Regional Plug',
    oemApplianceVoltagePlaceholder: 'e.g. 220-240V 50Hz EU Schuko / 120V US',
    oemApplianceCapacityLabel: 'Capacity & Food-Contact Material',
    oemApplianceCapacityPlaceholder: 'e.g. 5.5L basket, LFGB / FDA coating',
    oemApplianceCertsLabel: 'Target Compliance Standards',
    oemApplianceCertsPlaceholder: 'e.g. CB / CE / ETL / UKCA',
    oemGeneralSpecLabel: 'Specification & Dimensions',
    oemGeneralSpecPlaceholder: 'e.g. size, colour, performance targets',
    oemGeneralMaterialLabel: 'Material & Finish',
    oemGeneralMaterialPlaceholder: 'e.g. preferred material, surface, packing',
    oemGeneralCertsPlaceholder: 'e.g. CE / UKCA / FCC',
    subProcColProvider: 'Provider',
    subProcColPurpose: 'Purpose',
    subProcColResidency: 'Data Residency',
    subProcColRetention: 'Retention',
    cookieAllowStatus: 'Analytics preference recorded',
    cookieDeclineStatus: 'Essential cookies only',
    quoteMilestonePrefix: 'Milestone',
    quoteValidUntilPrefix: 'Valid until',
    quoteLineItemsLabel: 'Quotation line items',
    quoteColSku: 'SKU',
    quoteColDesc: 'Description',
    quoteColQty: 'Qty',
    quoteColUnitPrice: 'Unit Price',
    quoteColSubtotal: 'Subtotal',
    quoteTotalLabel: 'Total',
    checkoutSummaryLabel: 'Payment summary',
    checkoutBeneficiaryLabel: 'Beneficiary',
    checkoutBankLabel: 'Bank',
    checkoutSwiftLabel: 'SWIFT',
    checkoutRefLabel: 'Remittance Ref',
    verifyPiLabel: 'PI',
    verifyDepositLabel: 'Deposit',
    verifyEntityLabel: 'Verified Entity',
    verifyBankLabel: 'Bank',
    verifySwiftLabel: 'SWIFT',
    verifyLockedAccountLabel: 'Locked Account',
    verifyLastChangeLabel: 'Last Change',
    outcomeFulfillmentLabel: 'Fulfillment progress',
    outcomeTxIdLabel: 'Transaction ID',
    outcomeUploadedSlipLabel: 'Uploaded Slip',
  },
  'zh-CN': {
    skipToMain: '跳至正文内容',
    primaryNavLabel: '主导航',
    langNavLabel: '语言切换',
    stickyBarLabel: '移动端快速询盘栏',
    navHome: '首页',
    navProducts: '产品目录',
    navFactory: '工厂',
    navOem: 'OEM / ODM',
    navDownloads: '技术下载',
    navContact: '联系我们',
    navBasket: '询盘车',
    sendInquiry: '发送询盘',
    whatsapp: 'WhatsApp',
    privacyPolicy: '隐私政策',
    cookieSettings: 'Cookie 设置',
    dsarLink: '数据权利 (DSAR)',
    reportSite: '举报此网站',
    basketTitle: '多产品询盘车与图纸附件提交',
    basketEyebrow: '买家询盘门户',
    basketSubtitle: '先保存至本地，再合并提交多型号采购清单与工程图纸，系统自动返回双语回执。',
    basketAttachmentsTitle: '工程图纸或采购清单附件',
    basketAttachmentsHint: '支持 PDF / DWG / DXF / STEP / JPG / PNG，最多 3 个文件，每个不超过 5MB、合计不超过 9MB，仅卖家可打开。',
    attachmentTypeError: '不接受这种文件类型，请上传 PDF、DWG、DXF、STEP、JPG 或 PNG 文件。',
    attachmentSizeError: '文件过大：每个最多 5MB，合计最多 9MB。',
    attachmentCountError: '最多上传 3 个文件。',
    attachmentInfectedError: '有文件未通过病毒检查，请移除后重新发送。',
    attachmentUnscannableError: '有文件无法做病毒扫描（有密码保护或过大），请移除，或换成不加密的文件。',
    attachmentUnavailableError: '暂时无法接收文件，请移除附件后发送询盘。',
    attachmentBusyError: '当前上传人数较多，请稍后再发送。',
    attachmentRemove: '移除',
    attachmentRemoved: '已移除 {name}。',
    basketFormTitle: '提交合并询价',
    contactName: '联系人姓名 *',
    businessEmail: '企业邮箱 *',
    businessEmailHint: '我们将回复到此邮箱。',
    companyCountry: '公司名称与目的港（选填）',
    projectRequirements: '项目与采购补充需求 *',
    antiSpamNote: '无感反垃圾保护已开启（隐形校验 + 频率保护，零烦人拼图验证码）。',
    submitRfq: '一键提交询价清单',
    basketEmpty: '当前询盘车暂无型号，请先前往产品目录添加需要报价的产品。',
    stepBasket: '1. 询盘清单',
    stepReview: '2. 核对信息',
    stepReceipt: '3. 确认回执',
    invalidEmailNotice: '本次询价尚未提交。请检查邮箱格式，其余已填内容已为您保留。',
    receiptHeading: '询价已收到 · 电子确认回执',
    catalogTitle: '产品三级分类筛选与静态搜索',
    catalogEyebrow: '按分类浏览',
    catalogSearchLabel: '浏览器端静态索引即时搜索（零服务端延迟）',
    catalogSearchPlaceholder: '输入功率、型号或认证（如 150W ENEC）...',
    catalogCategoriesTitle: '三级分类树',
    catalogCertsTitle: '核验认证筛选',
    catalogTieredBadge: '阶梯价已确认有效',
    catalogViewDetails: '查看详情',
    catalogAddBasket: '加入询盘车',
    catalogEmpty: '当前筛选条件下暂无匹配型号。',
    factoryTitle: '工厂与公司信息',
    factoryTitleCertified: '工厂、公司信息与证书',
    factoryEyebrow: '工厂与公司',
    factorySubtitle: '以下信息由供应商确认。',
    factoryQcTitle: '产线与出厂全检流程',
    factoryCertTitle: '有效认证矩阵',
    factoryCertPolicy: '证书到期当天自动撤下徽章；严守 CE/UL 合规措辞规则，整机 UL Listed 绝不与部件 UL Recognized 混标。',
    factoryDownloadCert: '下载检测报告',
    oemTitle: 'OEM / ODM 贴牌定制工程方案',
    oemEyebrow: '工程定制能力',
    oemProcessTitle: '定制工程与量产流程',
    oemFormTitle: '行业专属定制询价单',
    oemSubmit: '提交定制工程需求',
    inquiryConsent: '我同意将以上信息用于回复本次询盘。',
    formSending: '正在提交…',
    formAccepted: '询盘已受理。回执编号：{ref}',
    formIncomplete: '请填写姓名、有效邮箱和需求说明，并勾选同意。',
    formForbidden: '人机验证未通过，请完成验证后重新提交。',
    formRateLimited: '提交过于频繁，请稍后再试。',
    formRejected: '本次询盘未被受理。您填写的内容已保留，请检查后重试。',
    formUnconfirmed: '未能确认是否受理。您填写的内容已保留，请再次提交。',
    dsarAccepted: '请求已受理。我们将回复至 {email}。',
    dsarRejected: '您的请求未被受理。填写的内容已保留，请稍后重试。',
    dsarUnconfirmed: '未能确认请求是否受理。您填写的内容已保留，请再次提交。',
    downloadsTitle: '技术下载中心与常见问题',
    downloadsEyebrow: 'IES 配光 / PDF 规格书 / FAQ',
    downloadsSubtitle: '提供光度学 IES 文件、技术规格书与安装手册下载。',
    faqTitle: '常见问题（FAQ）',
    downloadAction: '下载资料',
    privacyTitle: '隐私政策、AI 透明度披露与数据权利 (DSAR)',
    privacyEyebrow: '合规与隐私保护',
    controllerLabel: '数据控制者',
    processorLabel: '数据处理者',
    subProcessorsTitle: '在用 AI 子处理方与数据驻留地',
    cookiePanelTitle: 'Cookie 偏好设置（非阻塞）',
    cookieDefaultNotice: '在您明确同意前，本站点默认零非必要 Cookie、零第三方追踪脚本。',
    cookieDecline: '仅必要 Cookie',
    cookieAllow: '允许匿名统计',
    dsarTitle: '买家数据查阅 / 更正 / 删除申请 (DSAR)',
    dsarTypeLabel: '申请类型 *',
    dsarAccess: '查阅我的询盘数据',
    dsarRectify: '更正联系信息',
    dsarDelete: '删除我的个人数据',
    dsarSubmit: '提交数据权利申请',
    notFoundTitle: '404 · 页面未找到',
    notFoundBody: '您访问的页面不存在或已迁移，请返回产品目录继续浏览。',
    suspendedTitle: '该站点当前暂不可访问',
    suspendedBody: '当前商户站点暂时无法提供访问服务。请稍后再试，或通过您既有的商务渠道联系对方。',
    backHome: '返回首页',
    browseCatalog: '浏览产品目录',
    quoteTitle: '在线报价单与形式发票 (PI)',
    quoteEyebrow: '买家签名确认链接',
    milestonesTitle: '分阶段付款里程碑',
    acceptAndPay: '确认报价并支付定金',
    requestRevision: '申请修订报价',
    downloadPiPdf: '下载形式发票 PDF',
    checkoutTitle: '安全里程碑收款结账',
    checkoutEyebrow: '持牌机构直达结算 · 平台不触碰资金',
    pciNoticeTitle: 'PCI-DSS 零卡号经手保障',
    pciNoticeBody: '在线刷卡或电子钱包付款时，您将安全跳转至 Airwallex 或 PayPal 官方托管页面，本站点绝不采集或存储任何卡号。',
    paymentMethodTitle: '选择付款方式',
    airwallexDesc: '支持 Visa / Mastercard / Apple Pay / SEPA · 跳转至 Airwallex 官方托管收银台。',
    paypalDesc: '跳转至 PayPal 官方钱包授权付款，回调验真后自动更新收款状态。',
    bankWireTitle: '银行电汇 (T/T) + 水单拍照上传',
    slipUploadLabel: '上传银行水单凭证（PDF / 照片）',
    verifyAccountCta: '汇款前扫码核对卖家锁定银行尾号',
    proceedToPay: '安全跳转支付',
    verifyTitle: '收款账户防篡改核验',
    verifyEyebrow: '防诈骗银行账户指纹',
    verifyAttestedBadge: '平台官方存证核验通过',
    verifyFingerprintTitle: '平台锁定收款账户指纹',
    verifyAlertTitle: '防电诈严正警示',
    verifyReturnCta: '核对一致，返回安全收银台',
    verifyReportCta: '账号不一致 · 立即向平台举报',
    outcomeTitle: '付款状态与电子回执',
    outcomeEyebrow: '收款状态核验',
    outcomePaidBadge: '已收款成功',
    outcomePaidHeading: '在线托管支付已到账',
    outcomePendingBadge: '水单审核中',
    outcomePendingHeading: '银行水单已提交 · 等待财务核销',
    outcomeExpiredBadge: '链接已失效',
    outcomeExpiredHeading: '收款链接已过期或随报价修订作废',
    outcomeExpiredSafeNote: '为保障外贸交易安全，每个收款链接仅一次有效且随报价单修订自动作废，绝不会产生重复扣款。',
    downloadReceiptPdf: '下载正式电子收据 PDF',
    reuploadSlip: '补充上传更高清水单',
    openLatestPi: '打开最新版形式发票',
    contactSales: '联系卖家业务员重发链接',
    basketStepsLabel: '询盘步骤',
    qtyLabel: '数量',
    invalidEmailShort: '邮箱格式无效',
    catalogItemsSuffix: '项产品',
    factoryKpisLabel: '公司数据',
    certColName: '认证名称',
    certColNumber: '证书编号',
    certColIssuer: '发证机构',
    certColValidUntil: '有效期至',
    certColReport: '检测报告',
    oemStepPrefix: '步骤',
    oemLightingOpticalLabel: '光束角 / 光学与色温',
    oemLightingOpticalPlaceholder: '例如 90° 非对称、4000K、CRI>90',
    oemLightingDriverLabel: '驱动电源与智能调光协议',
    oemLightingDriverPlaceholder: '例如 0-10V / DALI-2 / Zigbee',
    oemLightingCertsLabel: '目标市场认证要求',
    oemLightingCertsPlaceholder: '例如 ENEC / CE / UL Listed',
    oemApplianceVoltageLabel: '电压、频率与区域插头',
    oemApplianceVoltagePlaceholder: '例如 220-240V 50Hz 欧标 / 120V 美标',
    oemApplianceCapacityLabel: '容量与食品接触材质',
    oemApplianceCapacityPlaceholder: '例如 5.5L 炸篮、LFGB / FDA 涂层',
    oemApplianceCertsLabel: '目标合规标准',
    oemApplianceCertsPlaceholder: '例如 CB / CE / ETL / UKCA',
    oemGeneralSpecLabel: '规格与尺寸',
    oemGeneralSpecPlaceholder: '例如尺寸、颜色、性能要求',
    oemGeneralMaterialLabel: '材质与表面处理',
    oemGeneralMaterialPlaceholder: '例如指定材质、表面工艺、包装方式',
    oemGeneralCertsPlaceholder: '例如 CE / UKCA / FCC',
    subProcColProvider: '服务商',
    subProcColPurpose: '用途',
    subProcColResidency: '数据驻留地',
    subProcColRetention: '留存策略',
    cookieAllowStatus: '已记录匿名统计偏好',
    cookieDeclineStatus: '仅启用必要 Cookie',
    quoteMilestonePrefix: '里程碑',
    quoteValidUntilPrefix: '有效期至',
    quoteLineItemsLabel: '报价明细项',
    quoteColSku: '型号 SKU',
    quoteColDesc: '项目说明',
    quoteColQty: '数量',
    quoteColUnitPrice: '单价',
    quoteColSubtotal: '小计',
    quoteTotalLabel: '总计',
    checkoutSummaryLabel: '付款摘要',
    checkoutBeneficiaryLabel: '收款主体',
    checkoutBankLabel: '收款银行',
    checkoutSwiftLabel: 'SWIFT 代码',
    checkoutRefLabel: '汇款附言',
    verifyPiLabel: '形式发票号',
    verifyDepositLabel: '定金金额',
    verifyEntityLabel: '已核验主体',
    verifyBankLabel: '收款银行',
    verifySwiftLabel: 'SWIFT 代码',
    verifyLockedAccountLabel: '锁定账号',
    verifyLastChangeLabel: '最近变更',
    outcomeFulfillmentLabel: '履约进度',
    outcomeTxIdLabel: '交易编号',
    outcomeUploadedSlipLabel: '已上传水单',
  },
  'zh-TW': {
    skipToMain: '跳至主要內容',
    primaryNavLabel: '主導覽',
    langNavLabel: '語言切換',
    stickyBarLabel: '行動端快速詢價列',
    navHome: '首頁',
    navProducts: '產品目錄',
    navFactory: '工廠',
    navOem: 'OEM / ODM',
    navDownloads: '技術下載',
    navContact: '聯絡我們',
    navBasket: '詢價車',
    sendInquiry: '發送詢價',
    whatsapp: 'WhatsApp',
    privacyPolicy: '隱私權政策',
    cookieSettings: 'Cookie 設定',
    dsarLink: '資料權利 (DSAR)',
    reportSite: '檢舉此網站',
    basketTitle: '多產品詢價車與圖紙附件提交',
    basketEyebrow: '買家詢價入口',
    basketSubtitle: '先儲存於本機，再合併提交多型號採購清單與工程圖紙，系統自動寄發雙語回執。',
    basketAttachmentsTitle: '工程圖紙或採購清單附件',
    basketAttachmentsHint: '支援 PDF / DWG / DXF / STEP / JPG / PNG，最多 3 個檔案，每個不超過 5MB、合計不超過 9MB，僅賣家可開啟。',
    attachmentTypeError: '不接受這種檔案類型，請上傳 PDF、DWG、DXF、STEP、JPG 或 PNG 檔案。',
    attachmentSizeError: '檔案過大：每個最多 5MB，合計最多 9MB。',
    attachmentCountError: '最多上傳 3 個檔案。',
    attachmentInfectedError: '有檔案未通過病毒檢查，請移除後重新傳送。',
    attachmentUnscannableError: '有檔案無法做病毒掃描（有密碼保護或過大），請移除，或換成未加密的檔案。',
    attachmentUnavailableError: '暫時無法接收檔案，請移除附件後傳送詢盤。',
    attachmentBusyError: '目前上傳人數較多，請稍後再傳送。',
    attachmentRemove: '移除',
    attachmentRemoved: '已移除 {name}。',
    basketFormTitle: '提交合併詢價',
    contactName: '聯絡人姓名 *',
    businessEmail: '企業信箱 *',
    businessEmailHint: '我們將回覆至此信箱。',
    companyCountry: '公司名稱與目的港（選填）',
    projectRequirements: '專案與採購補充需求 *',
    antiSpamNote: '無感反垃圾保護已啟用（隱形校驗 + 頻率保護，零干擾驗證碼）。',
    submitRfq: '一鍵提交詢價清單',
    basketEmpty: '目前詢價車尚無型號，請先前往產品目錄加入欲報價的產品。',
    stepBasket: '1. 詢價清單',
    stepReview: '2. 核對資訊',
    stepReceipt: '3. 確認回執',
    invalidEmailNotice: '本次詢價尚未送出。請檢查電子郵件格式，其餘已填內容皆已保留。',
    receiptHeading: '詢價已收到 · 電子確認回執',
    catalogTitle: '產品三級分類篩選與靜態搜尋',
    catalogEyebrow: '依分類瀏覽',
    catalogSearchLabel: '瀏覽器端靜態索引即時搜尋',
    catalogSearchPlaceholder: '輸入功率、型號或認證（如 150W ENEC）...',
    catalogCategoriesTitle: '三級分類樹',
    catalogCertsTitle: '核驗認證篩選',
    catalogTieredBadge: '階梯價已確認有效',
    catalogViewDetails: '檢視詳情',
    catalogAddBasket: '加入詢價車',
    catalogEmpty: '目前篩選條件下無符合型號。',
    factoryTitle: '工廠與公司資訊',
    // 锁定用例 c1-buyer-zhtw-coverage 固定了这句（仅在页面确有证书时使用）
    factoryTitleCertified: '工廠實力、產線檢測與核驗認證',
    factoryEyebrow: '工廠與公司',
    factorySubtitle: '以下資訊由供應商確認。',
    factoryQcTitle: '產線與出廠全檢流程',
    factoryCertTitle: '有效認證矩陣',
    factoryCertPolicy: '證書到期當日自動撤除徽章；嚴格區分整機 UL Listed 與元件 UL Recognized。',
    factoryDownloadCert: '下載檢測報告',
    oemTitle: 'OEM / ODM 客製工程方案',
    oemEyebrow: '工程客製能力',
    oemProcessTitle: '客製工程與量產流程',
    oemFormTitle: '產業專屬客製詢價單',
    oemSubmit: '提交客製工程需求',
    inquiryConsent: '我同意將以上資訊用於回覆本次詢價。',
    formSending: '正在送出…',
    formAccepted: '詢價已受理。回執編號：{ref}',
    formIncomplete: '請填寫姓名、有效的電子郵件與需求說明，並勾選同意。',
    formForbidden: '人機驗證未通過，請完成驗證後重新送出。',
    formRateLimited: '送出次數過多，請稍後再試。',
    formRejected: '本次詢價未被受理。您填寫的內容已保留，請檢查後重試。',
    formUnconfirmed: '未能確認是否受理。您填寫的內容已保留，請再次送出。',
    dsarAccepted: '請求已受理。我們將回覆至 {email}。',
    dsarRejected: '您的請求未被受理。填寫的內容已保留，請稍後重試。',
    dsarUnconfirmed: '未能確認請求是否受理。您填寫的內容已保留，請再次送出。',
    downloadsTitle: '技術下載中心與常見問題',
    downloadsEyebrow: 'IES / PDF 規格書 / FAQ',
    downloadsSubtitle: '提供光度學 IES 檔案、技術規格書與安裝手冊下載。',
    faqTitle: '常見問題（FAQ）',
    downloadAction: '下載資料',
    privacyTitle: '隱私權政策、AI 透明度揭露與資料權利 (DSAR)',
    privacyEyebrow: '合規與隱私保護',
    controllerLabel: '資料控制者',
    processorLabel: '資料處理者',
    subProcessorsTitle: '使用中 AI 子處理方與資料駐留地',
    cookiePanelTitle: 'Cookie 偏好設定（非阻塞）',
    cookieDefaultNotice: '在您明確同意前，本站預設零非必要 Cookie 與第三方追蹤腳本。',
    cookieDecline: '僅必要 Cookie',
    cookieAllow: '允許匿名統計',
    dsarTitle: '買家資料查閱 / 更正 / 刪除申請 (DSAR)',
    dsarTypeLabel: '申請類型 *',
    dsarAccess: '查閱我的詢價資料',
    dsarRectify: '更正聯絡資訊',
    dsarDelete: '刪除我的個人資料',
    dsarSubmit: '提交資料權利申請',
    notFoundTitle: '404 · 找不到頁面',
    notFoundBody: '您造訪的頁面不存在或已遷移，請返回產品目錄繼續瀏覽。',
    suspendedTitle: '此網站目前暫時無法存取',
    suspendedBody: '目前商戶網站暫停提供存取服務，請稍後再試或透過既有商務管道聯繫。',
    backHome: '返回首頁',
    browseCatalog: '瀏覽產品目錄',
    quoteTitle: '線上報價單與形式發票 (PI)',
    quoteEyebrow: '買家簽名確認連結',
    milestonesTitle: '分階段付款里程碑',
    acceptAndPay: '確認報價並支付訂金',
    requestRevision: '申請修訂報價',
    downloadPiPdf: '下載形式發票 PDF',
    checkoutTitle: '安全里程碑收款結帳',
    checkoutEyebrow: '持牌機構直達結算',
    pciNoticeTitle: 'PCI-DSS 零卡號經手保障',
    pciNoticeBody: '線上刷卡或電子錢包將安全跳轉至 Airwallex 或 PayPal 官方託管頁面，本站絕不儲存任何卡號。',
    paymentMethodTitle: '選擇付款方式',
    airwallexDesc: '支援 Visa / Mastercard / Apple Pay / SEPA，跳轉至 Airwallex 官方託管頁面。',
    paypalDesc: '跳轉至 PayPal 官方錢包授權付款，回調驗真後自動更新狀態。',
    bankWireTitle: '銀行電匯 (T/T) + 水單上傳',
    slipUploadLabel: '上傳銀行水單憑證（PDF / 照片）',
    verifyAccountCta: '匯款前核對賣家鎖定銀行尾號',
    proceedToPay: '安全跳轉支付',
    verifyTitle: '收款帳戶防篡改核驗',
    verifyEyebrow: '防詐騙銀行帳戶指紋',
    verifyAttestedBadge: '平台官方存證核驗通過',
    verifyFingerprintTitle: '平台鎖定收款帳戶指紋',
    verifyAlertTitle: '防電詐嚴正警示',
    verifyReturnCta: '核對一致，返回安全收銀台',
    verifyReportCta: '帳號不一致 · 立即向平台檢舉',
    outcomeTitle: '付款狀態與電子回執',
    outcomeEyebrow: '收款狀態核驗',
    outcomePaidBadge: '已收款成功',
    outcomePaidHeading: '線上託管支付已入帳',
    outcomePendingBadge: '水單審核中',
    outcomePendingHeading: '銀行水單已提交 · 等待財務核銷',
    outcomeExpiredBadge: '連結已失效',
    outcomeExpiredHeading: '收款連結已過期或隨報價修訂作廢',
    outcomeExpiredSafeNote: '每個收款連結僅一次有效並隨報價單修訂自動作廢，不會發生重複扣款。',
    downloadReceiptPdf: '下載正式電子收據 PDF',
    reuploadSlip: '補傳更清晰水單',
    openLatestPi: '開啟最新版形式發票',
    contactSales: '聯絡業務人員重發連結',
    basketStepsLabel: '詢價步驟',
    qtyLabel: '數量',
    invalidEmailShort: '電子郵件格式無效',
    catalogItemsSuffix: '項產品',
    factoryKpisLabel: '公司數據',
    certColName: '認證名稱',
    certColNumber: '證書編號',
    certColIssuer: '發證機構',
    certColValidUntil: '有效期限',
    certColReport: '檢測報告',
    oemStepPrefix: '步驟',
    oemLightingOpticalLabel: '光束角 / 光學與色溫',
    oemLightingOpticalPlaceholder: '例如 90° 非對稱、4000K、CRI>90',
    oemLightingDriverLabel: '驅動電源與智慧調光協定',
    oemLightingDriverPlaceholder: '例如 0-10V / DALI-2 / Zigbee',
    oemLightingCertsLabel: '目標市場認證要求',
    oemLightingCertsPlaceholder: '例如 ENEC / CE / UL Listed',
    oemApplianceVoltageLabel: '電壓、頻率與區域插頭',
    oemApplianceVoltagePlaceholder: '例如 220-240V 50Hz 歐規 / 120V 美規',
    oemApplianceCapacityLabel: '容量與食品接觸材質',
    oemApplianceCapacityPlaceholder: '例如 5.5L 炸籃、LFGB / FDA 塗層',
    oemApplianceCertsLabel: '目標合規標準',
    oemApplianceCertsPlaceholder: '例如 CB / CE / ETL / UKCA',
    oemGeneralSpecLabel: '規格與尺寸',
    oemGeneralSpecPlaceholder: '例如尺寸、顏色、效能要求',
    oemGeneralMaterialLabel: '材質與表面處理',
    oemGeneralMaterialPlaceholder: '例如指定材質、表面工藝、包裝方式',
    oemGeneralCertsPlaceholder: '例如 CE / UKCA / FCC',
    subProcColProvider: '服務商',
    subProcColPurpose: '用途',
    subProcColResidency: '資料駐留地',
    subProcColRetention: '保存政策',
    cookieAllowStatus: '已記錄匿名統計偏好',
    cookieDeclineStatus: '僅啟用必要 Cookie',
    quoteMilestonePrefix: '里程碑',
    quoteValidUntilPrefix: '有效期至',
    quoteLineItemsLabel: '報價明細項',
    quoteColSku: '型號 SKU',
    quoteColDesc: '項目說明',
    quoteColQty: '數量',
    quoteColUnitPrice: '單價',
    quoteColSubtotal: '小計',
    quoteTotalLabel: '總計',
    checkoutSummaryLabel: '付款摘要',
    checkoutBeneficiaryLabel: '收款主體',
    checkoutBankLabel: '收款銀行',
    checkoutSwiftLabel: 'SWIFT 代碼',
    checkoutRefLabel: '匯款附言',
    verifyPiLabel: '形式發票號',
    verifyDepositLabel: '訂金金額',
    verifyEntityLabel: '已核驗主體',
    verifyBankLabel: '收款銀行',
    verifySwiftLabel: 'SWIFT 代碼',
    verifyLockedAccountLabel: '鎖定帳號',
    verifyLastChangeLabel: '最近變更',
    outcomeFulfillmentLabel: '履約進度',
    outcomeTxIdLabel: '交易編號',
    outcomeUploadedSlipLabel: '已上傳水單',
  },
  ar: {
    skipToMain: 'انتقل إلى المحتوى الرئيسي',
    primaryNavLabel: 'التنقل الرئيسي',
    langNavLabel: 'محدد اللغة',
    stickyBarLabel: 'شريط الاستفسار السريع',
    navHome: 'الرئيسية',
    navProducts: 'المنتجات',
    navFactory: 'المصنع',
    navOem: 'تصنيع OEM / ODM',
    navDownloads: 'التنزيلات',
    navContact: 'اتصل بنا',
    navBasket: 'سلة الاستفسار',
    sendInquiry: 'إرسال استفسار',
    whatsapp: 'واتساب',
    privacyPolicy: 'سياسة الخصوصية',
    cookieSettings: 'إعدادات ملفات الارتباط',
    dsarLink: 'حقوق البيانات (DSAR)',
    reportSite: 'الإبلاغ عن هذا الموقع',
    basketTitle: 'سلة الاستفسار متعدد المنتجات ومرفقات الرسومات',
    basketEyebrow: 'بوابة استفسارات المشتري',
    basketSubtitle: 'تُحفظ محلياً قبل الإرسال لدمج عدة طرازات وملفات المشروع في طلب عرض سعر واحد.',
    basketAttachmentsTitle: 'مرفقات الرسومات الهندسية وقوائم المواد',
    basketAttachmentsHint: 'PDF أو DWG أو DXF أو STEP أو JPG أو PNG · حتى 3 ملفات، 5 ميجابايت لكل منها و9 ميجابايت للمجموع · لا يفتحها إلا البائع.',
    attachmentTypeError: 'نوع الملف غير مقبول. أرفق ملف PDF أو DWG أو DXF أو STEP أو JPG أو PNG.',
    attachmentSizeError: 'الملفات كبيرة جدًا: 5 ميجابايت على الأكثر لكل ملف و9 ميجابايت للمجموع.',
    attachmentCountError: 'أرفق 3 ملفات على الأكثر.',
    attachmentInfectedError: 'لم يجتز أحد الملفات فحص الفيروسات. احذفه ثم أعد الإرسال.',
    attachmentUnscannableError: 'تعذّر فحص أحد الملفات من الفيروسات لأنه محمي بكلمة مرور أو كبير جدًا. احذفه أو أرفق نسخة غير محمية.',
    attachmentUnavailableError: 'لا يمكن قبول الملفات الآن. احذفها وأرسل استفسارك دونها.',
    attachmentBusyError: 'يجري رفع ملفات كثيرة الآن. أعد الإرسال بعد قليل.',
    attachmentRemove: 'إزالة',
    attachmentRemoved: 'تمت إزالة {name}.',
    basketFormTitle: 'إرسال طلب عرض سعر مجمّع',
    contactName: 'اسم جهة الاتصال *',
    businessEmail: 'البريد الإلكتروني للعمل *',
    businessEmailHint: 'سنرد على هذا العنوان.',
    companyCountry: 'الشركة وميناء الوصول (اختياري)',
    projectRequirements: 'متطلبات المشروع *',
    antiSpamNote: 'حماية غير مرئية ضد البريد العشوائي نشطة دون ألغاز تحقق مزعجة.',
    submitRfq: 'إرسال سلة الاستفسار',
    basketEmpty: 'لا توجد عناصر في سلة الاستفسار حالياً. تصفح الكتالوج لإضافة الطرازات.',
    stepBasket: '1. السلة',
    stepReview: '2. المراجعة',
    stepReceipt: '3. الإيصال',
    invalidEmailNotice: 'لم يتم إرسال طلبك بعد. يرجى مراجعة صيغة البريد الإلكتروني مع الاحتفاظ بباقي البيانات.',
    receiptHeading: 'تم استلام الاستفسار · إيصال التأكيد',
    catalogTitle: 'كتالوج المنتجات والبحث الثابت الفوري',
    catalogEyebrow: 'تصفّح حسب الفئة',
    catalogSearchLabel: 'بحث فوري داخل المتصفح دون تأخير خادم',
    catalogSearchPlaceholder: 'ابحث بالقدرة أو الرمز أو الشهادة (مثل 150W ENEC)...',
    catalogCategoriesTitle: 'التصنيفات',
    catalogCertsTitle: 'الشهادات الموثقة',
    catalogTieredBadge: 'أسعار الشرائح مؤكدة',
    catalogViewDetails: 'عرض التفاصيل',
    catalogAddBasket: 'أضف إلى السلة',
    catalogEmpty: 'لا توجد طرازات مطابقة لمرشحات البحث الحالية.',
    factoryTitle: 'معلومات المصنع والشركة',
    factoryTitleCertified: 'معلومات المصنع والشركة والشهادات',
    factoryEyebrow: 'المصنع والشركة',
    factorySubtitle: 'معلومات أكدها المورّد.',
    factoryQcTitle: 'سير عمل الإنتاج وفحص الجودة',
    factoryCertTitle: 'مصفوفة الشهادات السارية',
    factoryCertPolicy: 'تُزال الشهادات المنتهية تلقائياً في تاريخ انتهائها مع الالتزام الصارم بتمييز UL Listed عن UL Recognized.',
    factoryDownloadCert: 'تنزيل التقرير',
    oemTitle: 'حلول الهندسة والتصنيع المخصص OEM / ODM',
    oemEyebrow: 'التخصيص الهندسي',
    oemProcessTitle: 'خطوات التخصيص والإنتاج',
    oemFormTitle: 'نموذج طلب تخصيص صناعي',
    oemSubmit: 'طلب مقترح هندسي',
    inquiryConsent: 'أوافق على استخدام هذه البيانات للرد على استفساري.',
    formSending: 'جارٍ الإرسال…',
    formAccepted: 'تم استلام الاستفسار. رقم المرجع: {ref}',
    formIncomplete: 'أدخل اسمك وبريدًا إلكترونيًا صحيحًا ومتطلباتك، وحدد مربع الموافقة.',
    formForbidden: 'لم ينجح التحقق البشري. أكمله ثم أرسل مجددًا.',
    formRateLimited: 'محاولات كثيرة جدًا. يرجى المحاولة لاحقًا.',
    formRejected: 'لم يتم قبول استفسارك. تم الاحتفاظ بما أدخلته؛ يرجى مراجعته والمحاولة مجددًا.',
    formUnconfirmed: 'تعذر تأكيد الاستلام. تم الاحتفاظ بما أدخلته؛ يرجى الإرسال مجددًا.',
    dsarAccepted: 'تم استلام طلبك. سنرد على {email}.',
    dsarRejected: 'لم يتم قبول طلبك. تم الاحتفاظ بما أدخلته؛ يرجى المحاولة لاحقًا.',
    dsarUnconfirmed: 'تعذر تأكيد استلام طلبك. تم الاحتفاظ بما أدخلته؛ يرجى الإرسال مجددًا.',
    downloadsTitle: 'مركز التنزيلات التقنية والأسئلة الشائعة',
    downloadsEyebrow: 'ملفات IES / PDF والأسئلة الشائعة',
    downloadsSubtitle: 'ملفات القياس الضوئي IES وورقات البيانات الفنية وأدلة التركيب.',
    faqTitle: 'الأسئلة الشائعة',
    downloadAction: 'تنزيل',
    privacyTitle: 'سياسة الخصوصية وشفافية الذكاء الاصطناعي وحقوق البيانات',
    privacyEyebrow: 'الامتثال وحماية البيانات',
    controllerLabel: 'مراقب البيانات',
    processorLabel: 'معالج البيانات',
    subProcessorsTitle: 'معالجو الذكاء الاصطناعي الفرعيون ومقر البيانات',
    cookiePanelTitle: 'تفضيلات ملفات تعريف الارتباط',
    cookieDefaultNotice: 'لا يتم تحميل أي ملفات ارتباط غير ضرورية افتراضياً قبل موافقتك الصريحة.',
    cookieDecline: 'الضرورية فقط',
    cookieAllow: 'السماح بالتحليلات',
    dsarTitle: 'طلب حقوق بيانات المشتري (DSAR)',
    dsarTypeLabel: 'نوع الطلب *',
    dsarAccess: 'الوصول إلى بيانات استفساري',
    dsarRectify: 'تصحيح بيانات الاتصال',
    dsarDelete: 'حذف بياناتي الشخصية',
    dsarSubmit: 'إرسال طلب البيانات',
    notFoundTitle: '404 · الصفحة غير موجودة',
    notFoundBody: 'تعذر العثور على الصفحة المطلوبة. يمكنك العودة إلى كتالوج المنتجات.',
    suspendedTitle: 'الواجهة غير متاحة مؤقتاً',
    suspendedBody: 'هذه الواجهة غير متاحة حالياً. يرجى المحاولة لاحقاً أو التواصل عبر قنواتك التجارية المعتادة.',
    backHome: 'العودة إلى الرئيسية',
    browseCatalog: 'تصفح المنتجات',
    quoteTitle: 'عرض السعر الإلكتروني والفاتورة المبدئية (PI)',
    quoteEyebrow: 'رابط موقّع للمشتري',
    milestonesTitle: 'جدول دفعات المراحل',
    acceptAndPay: 'قبول والمتابعة لدفع العربون',
    requestRevision: 'طلب تعديل العرض',
    downloadPiPdf: 'تنزيل الفاتورة المبدئية PDF',
    checkoutTitle: 'صفحة دفع المرحلة المالية',
    checkoutEyebrow: 'تسوية مباشرة عبر مزود مرخص',
    pciNoticeTitle: 'ضمان PCI-DSS لعدم تداول بيانات البطاقة',
    pciNoticeBody: 'يتم تحويل مدفوعات البطاقة والمحفظة مباشرة إلى صفحات Airwallex أو PayPal المرخصة؛ لا يجمع هذا الموقع أو يخزن أي أرقام بطاقات.',
    paymentMethodTitle: 'اختر وسيلة الدفع',
    airwallexDesc: 'Visa / Mastercard / Apple Pay / SEPA · تحويل آمن إلى صفحة Airwallex الرسمية.',
    paypalDesc: 'دفع سريع عبر محفظة PayPal مع تأكيد موقّع لحالة الدفع.',
    bankWireTitle: 'تحويل بنكي (T/T) مع رفع إيصال التحويل',
    slipUploadLabel: 'رفع إيصال التحويل البنكي (PDF / صورة)',
    verifyAccountCta: 'تحقق من الحساب البنكي للمستفيد قبل التحويل',
    proceedToPay: 'المتابعة للدفع الآمن',
    verifyTitle: 'التحقق من الحساب البنكي للمستفيد',
    verifyEyebrow: 'بصمة الحساب المضادة للاحتيال',
    verifyAttestedBadge: 'تم التحقق الرسمي عبر المنصة',
    verifyFingerprintTitle: 'بصمة الحساب البنكي المقفلة',
    verifyAlertTitle: 'تحذير صارم ضد الاحتيال',
    verifyReturnCta: 'الأرقام مطابقة — العودة للدفع الآمن',
    verifyReportCta: 'عدم تطابق — إبلاغ المنصة فوراً',
    outcomeTitle: 'حالة الدفع والإيصال الإلكتروني',
    outcomeEyebrow: 'توثيق حالة الدفع',
    outcomePaidBadge: 'مدفوع · تم التحقق',
    outcomePaidHeading: 'تم تأكيد الدفع الإلكتروني',
    outcomePendingBadge: 'قيد مراجعة الإيصال',
    outcomePendingHeading: 'تم استلام إيصال التحويل البنكي للمطابقة المالية',
    outcomeExpiredBadge: 'منتهي الصلاحية / مستبدل',
    outcomeExpiredHeading: 'رابط الدفع منتهي أو تم إصدار نسخة أحدث',
    outcomeExpiredSafeNote: 'كل رابط دفع صالح لمرة واحدة ويُلغى تلقائياً عند تعديل عرض السعر لمنع أي خصم مكرر.',
    downloadReceiptPdf: 'تنزيل الإيصال الرسمي PDF',
    reuploadSlip: 'إعادة رفع إيصال أوضح',
    openLatestPi: 'فتح أحدث فاتورة مبدئية',
    contactSales: 'التواصل مع مسؤول المبيعات',
    basketStepsLabel: 'خطوات الاستفسار',
    qtyLabel: 'الكمية',
    invalidEmailShort: 'بريد إلكتروني غير صالح',
    catalogItemsSuffix: 'منتجات',
    factoryKpisLabel: 'أرقام الشركة',
    certColName: 'الشهادة',
    certColNumber: 'الرقم',
    certColIssuer: 'جهة الإصدار',
    certColValidUntil: 'صالح حتى',
    certColReport: 'التقرير',
    oemStepPrefix: 'الخطوة',
    oemLightingOpticalLabel: 'زاوية الإضاءة / البصريات ودرجة اللون',
    oemLightingOpticalPlaceholder: 'مثال: 90° غير متماثل، 4000K، CRI>90',
    oemLightingDriverLabel: 'مزود الطاقة وبروتوكول التحكم الذكي',
    oemLightingDriverPlaceholder: 'مثال: 0-10V / DALI-2 / Zigbee',
    oemLightingCertsLabel: 'شهادات السوق المستهدف',
    oemLightingCertsPlaceholder: 'مثال: ENEC / CE / UL Listed',
    oemApplianceVoltageLabel: 'الجهد والتردد والقابس الإقليمي',
    oemApplianceVoltagePlaceholder: 'مثال: 220-240V 50Hz أوروبي / 120V أمريكي',
    oemApplianceCapacityLabel: 'السعة ومواد ملامسة الغذاء',
    oemApplianceCapacityPlaceholder: 'مثال: سلة 5.5 لتر، طلاء LFGB / FDA',
    oemApplianceCertsLabel: 'معايير الامتثال المستهدفة',
    oemApplianceCertsPlaceholder: 'مثال: CB / CE / ETL / UKCA',
    oemGeneralSpecLabel: 'المواصفات والأبعاد',
    oemGeneralSpecPlaceholder: 'مثال: المقاس واللون ومتطلبات الأداء',
    oemGeneralMaterialLabel: 'المادة والتشطيب',
    oemGeneralMaterialPlaceholder: 'مثال: المادة المفضلة والسطح والتغليف',
    oemGeneralCertsPlaceholder: 'مثال: CE / UKCA / FCC',
    subProcColProvider: 'المزود',
    subProcColPurpose: 'الغرض',
    subProcColResidency: 'مقر البيانات',
    subProcColRetention: 'الاحتفاظ',
    cookieAllowStatus: 'تم تسجيل تفضيل التحليلات',
    cookieDeclineStatus: 'ملفات الارتباط الضرورية فقط',
    quoteMilestonePrefix: 'المرحلة',
    quoteValidUntilPrefix: 'صالح حتى',
    quoteLineItemsLabel: 'بنود عرض السعر',
    quoteColSku: 'الرمز SKU',
    quoteColDesc: 'الوصف',
    quoteColQty: 'الكمية',
    quoteColUnitPrice: 'سعر الوحدة',
    quoteColSubtotal: 'المجموع الفرعي',
    quoteTotalLabel: 'الإجمالي',
    checkoutSummaryLabel: 'ملخص الدفع',
    checkoutBeneficiaryLabel: 'المستفيد',
    checkoutBankLabel: 'البنك',
    checkoutSwiftLabel: 'رمز SWIFT',
    checkoutRefLabel: 'مرجع التحويل',
    verifyPiLabel: 'الفاتورة المبدئية',
    verifyDepositLabel: 'العربون',
    verifyEntityLabel: 'الجهة الموثقة',
    verifyBankLabel: 'البنك',
    verifySwiftLabel: 'رمز SWIFT',
    verifyLockedAccountLabel: 'الحساب المقفل',
    verifyLastChangeLabel: 'آخر تغيير',
    outcomeFulfillmentLabel: 'تقدم التنفيذ',
    outcomeTxIdLabel: 'رقم المعاملة',
    outcomeUploadedSlipLabel: 'الإيصال المرفوع',
  },
}

function getCopy(locale: SiteLocale): BuyerCopy {
  if (locale === 'zh-CN' || locale === 'zh-TW' || locale === 'ar') {
    return COPY[locale]
  }
  return COPY.en
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/(\bon[a-z]+)\s*=/gi, '$1&#61;')
}

function sanitizeHref(raw: string | undefined, fallback = '#'): string {
  if (!raw) return fallback
  const trimmed = raw.trim()
  if (/^(?:https?:|mailto:|tel:|\/|#)/i.test(trimmed)) {
    return trimmed
  }
  return fallback
}

function safeJsonLd(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export function renderBuyerShellDocument(params: {
  readonly pageId: BuyerPageTemplateId
  readonly figmaNodeId: string
  readonly title: string
  readonly description: string
  readonly noindex?: boolean
  readonly shell: BuyerPageShellOptions
  readonly mainHtml: string
  readonly jsonLd?: unknown
  readonly inlineJs?: string
  readonly extraCss?: string
}): RenderedBuyerPageArtifact {
  return renderDocument(params)
}

function renderDocument(params: {
  readonly pageId: BuyerPageTemplateId
  readonly figmaNodeId: string
  readonly title: string
  readonly description: string
  readonly noindex?: boolean
  readonly shell: BuyerPageShellOptions
  readonly mainHtml: string
  readonly jsonLd?: unknown
  readonly inlineJs?: string
  readonly extraCss?: string
  /** on the basket page itself the bottom bar sends this form; a link would reload the page and lose what was typed */
  readonly stickySubmitFormId?: string
  readonly headExtra?: string
}): RenderedBuyerPageArtifact {
  const { shell } = params
  const copy = getCopy(shell.locale)
  const dir: 'ltr' | 'rtl' = isRtl(shell.locale) ? 'rtl' : 'ltr'
  const includeSticky = shell.includeStickyMobileBar ?? true
  const baseCss = buildBuyerThemeCss(shell.themePreset, { includeStickyMobileBar: includeSticky })
  // On right-to-left pages Latin names and typed text keep their own direction ("Co., Ltd." keeps its full stop at the end)
  const rtlCss = dir === 'rtl' ? '\n[dir="rtl"] :is(.bt-brand, .bt-footer-inner p, input, textarea) { unicode-bidi: plaintext; }' : ''
  const css = (params.extraCss ? `${baseCss}\n${params.extraCss.trim()}` : baseCss) + rtlCss
  const js = params.inlineJs?.trim() ?? ''

  const navItems: readonly { key: BuyerPageShellOptions['activeNav']; label: string; href: string }[] = [
    { key: 'home', label: copy.navHome, href: '/' },
    { key: 'products', label: copy.navProducts, href: '/products' },
    { key: 'factory', label: copy.navFactory, href: '/factory' },
    { key: 'oem', label: copy.navOem, href: '/oem-odm' },
    { key: 'downloads', label: copy.navDownloads, href: '/downloads' },
    { key: 'contact', label: copy.navContact, href: '/contact' },
  ]

  const langChoices: readonly { code: SiteLocale; label: string }[] = [
    { code: 'en', label: 'EN' },
    { code: 'zh-CN', label: '简体' },
    { code: 'zh-TW', label: '繁體' },
    { code: 'ar', label: 'العربية' },
  ]

  const basketBadge = typeof shell.basketCount === 'number' && shell.basketCount > 0 ? ` (${shell.basketCount})` : ''

  const headerHtml = [
    `<header class="bt-header">`,
    `<div class="bt-container bt-header-inner">`,
    `<a class="bt-brand" href="/">${escapeHtml(shell.brandName)}</a>`,
    `<nav aria-label="${escapeHtml(copy.primaryNavLabel)}">`,
    `<ul class="bt-nav-list">`,
    ...navItems.map((item) => {
      const current = shell.activeNav === item.key ? ' aria-current="page"' : ''
      return `<li><a href="${escapeHtml(item.href)}"${current}>${escapeHtml(item.label)}</a></li>`
    }),
    `</ul>`,
    `</nav>`,
    `<div class="bt-header-actions">`,
    `<div class="bt-lang-switch" role="navigation" aria-label="${escapeHtml(copy.langNavLabel)}">`,
    ...langChoices.map((lang) => {
      const href = sanitizeHref(shell.languageSwitchHrefs?.[lang.code], lang.code === 'en' ? '/' : `/${lang.code}/`)
      const current = shell.locale === lang.code ? ' aria-current="true"' : ''
      return `<a class="bt-lang-pill" href="${escapeHtml(href)}"${current}>${escapeHtml(lang.label)}</a>`
    }),
    `</div>`,
    `<a class="bt-btn bt-btn-primary" href="/inquiry-basket">${escapeHtml(copy.navBasket)}${escapeHtml(basketBadge)}</a>`,
    `</div>`,
    `</div>`,
    `</header>`,
  ].join('\n')

  const footerMeta = [shell.legalEntityName, shell.companyAddress, shell.contactEmail].filter(Boolean).join(' · ')
  const reportHref = sanitizeHref(shell.reportSiteHref, '/report-site')

  const footerHtml = [
    `<footer class="bt-footer">`,
    `<div class="bt-container bt-footer-inner">`,
    `<p style="margin:0">${escapeHtml(footerMeta)}</p>`,
    `<div class="bt-footer-links">`,
    `<a href="/privacy">${escapeHtml(copy.privacyPolicy)}</a>`,
    `<a href="/privacy#cookies">${escapeHtml(copy.cookieSettings)}</a>`,
    `<a href="/privacy#dsar">${escapeHtml(copy.dsarLink)}</a>`,
    `<a href="${escapeHtml(reportHref)}">${escapeHtml(copy.reportSite)}</a>`,
    `</div>`,
    `</div>`,
    `</footer>`,
  ].join('\n')

  const stickyBarHtml = includeSticky
    ? [
        `<nav class="bt-mobile-sticky-bar" aria-label="${escapeHtml(copy.stickyBarLabel)}" data-mobile-sticky-bar="BM/T01">`,
        params.stickySubmitFormId
          ? `<button type="submit" class="bt-btn bt-btn-primary" form="${escapeHtml(params.stickySubmitFormId)}" data-basket-sticky-submit>${escapeHtml(copy.sendInquiry)}${escapeHtml(basketBadge)}</button>`
          : `<a class="bt-btn bt-btn-primary" href="/inquiry-basket">${escapeHtml(copy.sendInquiry)}${escapeHtml(basketBadge)}</a>`,
        shell.whatsappHref
          ? `<a class="bt-btn bt-btn-accent" href="${escapeHtml(sanitizeHref(shell.whatsappHref, '/contact'))}" rel="noopener noreferrer">${escapeHtml(copy.whatsapp)}</a>`
          : `<a class="bt-btn bt-btn-secondary" href="/products">${escapeHtml(copy.navProducts)}</a>`,
        `</nav>`,
      ].join('\n')
    : ''

  const jsonLdTag = params.jsonLd ? `<script type="application/ld+json">${safeJsonLd(params.jsonLd)}</script>` : ''
  const inlineScriptTag = js.length > 0 ? `<script>${js}</script>` : ''
  const robotsTag = params.noindex ? '<meta name="robots" content="noindex, nofollow">' : '<meta name="robots" content="index, follow">'

  const html = [
    '<!doctype html>',
    `<html lang="${escapeHtml(shell.locale)}" dir="${dir}" data-buyer-theme="${escapeHtml(shell.themePreset)}" data-buyer-page="${escapeHtml(params.pageId)}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    `<title>${escapeHtml(params.title)} | ${escapeHtml(shell.brandName)}</title>`,
    `<meta name="description" content="${escapeHtml(params.description)}">`,
    robotsTag,
    params.headExtra ?? '',
    `<style>${css}</style>`,
    jsonLdTag,
    '</head>',
    '<body>',
    `<a class="bt-skip-link" href="#main-content">${escapeHtml(copy.skipToMain)}</a>`,
    headerHtml,
    `<main id="main-content" class="bt-main bt-shell">`,
    `<div class="bt-container">`,
    limitInquiryFields(params.mainHtml),
    `</div>`,
    `</main>`,
    footerHtml,
    stickyBarHtml,
    inlineScriptTag,
    '</body>',
    '</html>',
  ]
    .filter(Boolean)
    .join('\n')

  const cssBytes = Buffer.byteLength(css, 'utf8')
  const jsBytes = Buffer.byteLength(js, 'utf8')
  const totalCriticalBytes = cssBytes + jsBytes
  const totalCriticalGzipBytes = gzipSync(Buffer.from(`${css}\n${js}`, 'utf8')).byteLength

  return {
    pageId: params.pageId,
    figmaNodeId: params.figmaNodeId,
    locale: shell.locale,
    dir,
    themePreset: shell.themePreset,
    html,
    cssBytes,
    jsBytes,
    totalCriticalBytes,
    totalCriticalGzipBytes,
    thirdPartyScriptCount: 0,
  }
}

/** Raise when a change to the published pages only reaches a site by publishing it again; releases record it. */
export const PAGE_TEMPLATE_VERSION = 2

const STATUS_ATTRS = 'data-form-status class="bt-field-hint" role="status" aria-live="polite"'

function inquiryFormAttrs(copy: BuyerCopy): string {
  return `data-quick-inquiry data-msg-sending="${escapeHtml(copy.formSending)}" data-msg-accepted="${escapeHtml(copy.formAccepted)}" data-msg-done="${escapeHtml(copy.receiptHeading)}" data-msg-incomplete="${escapeHtml(copy.formIncomplete)}" data-msg-forbidden="${escapeHtml(copy.formForbidden)}" data-msg-ratelimited="${escapeHtml(copy.formRateLimited)}" data-msg-rejected="${escapeHtml(copy.formRejected)}" data-msg-unconfirmed="${escapeHtml(copy.formUnconfirmed)}"`
}

function inquiryConsentHtml(copy: BuyerCopy): string {
  return `<div class="bt-field"><label><input type="checkbox" name="consent" required> <span>${escapeHtml(copy.inquiryConsent)}</span></label></div>`
}

// 询盘车与 OEM 表单：按 JSON 提交，只认耐久回执；结果不明时保留内容并沿用同一幂等键。
const QUICK_INQUIRY_JS = [
  '(()=>{const f=document.querySelector("form[data-quick-inquiry]");if(!f)return;',
  'const st=f.querySelector("[data-form-status]");let sent="",key="";',
  'const el=n=>f.querySelector("[name=\\""+n+"\\"]");const val=n=>{const x=el(n);return x?String(x.value||"").trim():"";};',
  'const show=(state,text)=>{st.setAttribute("data-state",state);st.textContent=text;};',
  REFUSED_FIELD_JS,
  // A confirmed receipt takes the place of the form, so nothing is left to send twice; focus reads it out.
  'const settle=(text,ref)=>{if(typeof f.before!=="function")return;const done=document.createElement("div");done.className="bt-alert bt-alert-success";done.setAttribute("data-inquiry-done","");done.setAttribute("tabindex","-1");',
  'const head=document.createElement("strong");head.textContent=f.dataset.msgDone;const body=document.createElement("p");body.textContent=text.replace(ref,"");const code=document.createElement("bdi");code.textContent=ref;code.style.whiteSpace="nowrap";body.appendChild(code);done.appendChild(head);done.appendChild(body);',
  'f.before(done);f.hidden=true;const box=picker&&picker.closest(".bt-card");if(box&&!box.contains(f))box.hidden=true;done.focus();};',
  // The chosen files: listed with a remove button each, and checked whenever the selection changes.
  'const picker=document.querySelector("[data-inquiry-files]");const list=document.querySelector("[data-inquiry-file-list]");const said=document.querySelector("[data-inquiry-files-announce]");',
  'const chosen=()=>picker&&picker.files?Array.from(picker.files):[];',
  'const why=c=>picker&&c?picker.getAttribute("data-msg-"+c):"";',
  'const unfit=a=>a.length>3?"attachment_count":a.some(x=>x.size>5242880)||a.reduce((n,x)=>n+x.size,0)>9437184?"attachment_too_large":a.some(x=>!/\\.(pdf|dwg|dxf|step|stp|jpe?g|png)$/i.test(x.name.trim()))?"attachment_type":"";',
  // File faults sit under the picker; every other message stays by the send button.
  'const err=document.querySelector("[data-inquiry-files-error]");',
  'const fault=code=>{if(!err)return;err.textContent=code?why(code):"";if(code&&code!=="attachment_busy")picker.setAttribute("aria-invalid","true");else picker.removeAttribute("aria-invalid");};',
  'const refuseFiles=code=>{st.removeAttribute("data-state");st.textContent="";fault(code);picker.focus({preventScroll:true});if(err.scrollIntoView)err.scrollIntoView({block:"center"});};',
  'const paint=()=>{if(!list)return;list.textContent="";chosen().forEach((x,i)=>{',
  'const li=document.createElement("li");li.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;margin-block-end:0.5rem";',
  'const n=document.createElement("bdi");n.textContent=x.name;n.style.cssText="min-inline-size:0;overflow-wrap:anywhere";',
  'const b=document.createElement("button");b.type="button";b.className="bt-btn bt-btn-secondary";b.style.flex="none";b.textContent=list.dataset.msgRemove;b.setAttribute("aria-label",list.dataset.msgRemove+" "+x.name);',
  'b.addEventListener("click",()=>remove(i));li.appendChild(n);li.appendChild(b);list.appendChild(li);});};',
  'const recheck=()=>{paint();if(st.getAttribute("data-state")!=="sending")fault(unfit(chosen()));};',
  'const remove=i=>{if(st.getAttribute("data-state")==="sending")return;const a=chosen();const gone=a.splice(i,1)[0];const dt=new DataTransfer();a.forEach(x=>dt.items.add(x));picker.files=dt.files;recheck();',
  'said.textContent=list.dataset.msgRemoved.replace("{name}",()=>gone.name);const b=list.querySelectorAll("button");(b[i]||b[i-1]||picker).focus();};',
  'if(picker){picker.addEventListener("change",()=>{if(said)said.textContent="";recheck();});paint();}',
  'f.addEventListener("submit",e=>{e.preventDefault();',
  'if(st.getAttribute("data-state")==="sending")return;',
  'const email=val("email");const consent=el("consent");',
  'if(!val("name")||!email.includes("@")||!val("message")||!consent||!consent.checked){show("error",email&&!email.includes("@")&&f.dataset.msgInvalid||f.dataset.msgIncomplete);return;}',
  'const lines=[val("message")];',
  'document.querySelectorAll("[data-basket-item]").forEach(a=>{const q=a.querySelector("[data-qty-input]");const h=a.querySelector("h3");lines.push("- "+a.getAttribute("data-basket-item")+" ("+((h&&h.textContent)||"").trim()+"): "+((q&&q.value)||""));});',
  'f.querySelectorAll("[data-spec]").forEach(x=>{if(String(x.value||"").trim())lines.push(x.getAttribute("data-spec")+": "+String(x.value).trim());});',
  'const body={name:val("name"),email:email,message:lines.join("\\n"),consent:true,entryKind:f.getAttribute("data-entry-kind")||"CONTACT_FORM"};',
  'if(val("company"))body.company=val("company");',
  'if(val("website"))body.honeypot=val("website");',
  'const files=chosen();const bad=unfit(files);if(bad){refuseFiles(bad);return;}',
  'const sig=JSON.stringify(body)+files.map(x=>"|"+x.name+":"+x.size+":"+x.lastModified).join("");if(sig!==sent){sent=sig;key="buyer-"+crypto.randomUUID();}',
  'body.idempotencyKey=key;',
  'if(typeof location==="object"&&location.pathname)body.landingPath=location.pathname;',
  'const token=val("cf-turnstile-response");if(token)body["cf-turnstile-response"]=token;',
  'const renew=()=>{if(window.turnstile)window.turnstile.reset();};',
  'fault("");show("sending",f.dataset.msgSending);',
  'const headers={"X-Inquiry-Receipt-Mode":"durable-ref"};let data=JSON.stringify(body);',
  'if(files.length){const fd=new FormData();fd.append("payload",data);files.forEach(x=>fd.append("attachments",x));data=fd;headers["X-Inquiry-Attachments"]="1";}else headers["content-type"]="application/json";',
  'fetch(f.getAttribute("action"),{method:"POST",headers,body:data})',
  '.then(r=>r.json().catch(()=>null).then(d=>{renew();',
  'if(!r.ok){const code=why(d&&d.code)?d.code:r.status===413&&why("attachment_too_large")?"attachment_too_large":"";if(code)refuseFiles(code);else show("error",refusedField(f,d)||(r.status===403?f.dataset.msgForbidden:r.status===429?f.dataset.msgRatelimited:f.dataset.msgRejected));return;}',
  'const ref=d&&typeof d.receiptRef==="string"&&/^INQ-[0-9A-F]{16}$/.test(d.receiptRef)?d.receiptRef:"";',
  'if(ref){sent="";if(picker){picker.value="";paint();}if(f.basketSent)f.basketSent();const msg=f.dataset.msgAccepted.replace("{ref}",ref);show("accepted",msg);settle(msg,ref);}else show("unconfirmed",f.dataset.msgUnconfirmed);}))',
  '.catch(()=>{renew();show("unconfirmed",f.dataset.msgUnconfirmed);});',
  '});})();',
].join('')

/** The words of the drawing picker the inquiry and contact forms show when the merchant chose it. */
export function attachmentFieldCopy(locale: SiteLocale): AttachmentFieldCopy {
  const copy = getCopy(locale)
  return {
    basketAttachmentsTitle: copy.basketAttachmentsTitle,
    basketAttachmentsHint: copy.basketAttachmentsHint,
    attachmentTypeError: copy.attachmentTypeError,
    attachmentSizeError: copy.attachmentSizeError,
    attachmentCountError: copy.attachmentCountError,
    attachmentInfectedError: copy.attachmentInfectedError,
    attachmentUnscannableError: copy.attachmentUnscannableError,
    attachmentUnavailableError: copy.attachmentUnavailableError,
    attachmentBusyError: copy.attachmentBusyError,
  }
}

/** The basket words merchant sites reuse on their own pages. */
export function basketCopy(locale: SiteLocale): { readonly add: string; readonly nav: string } {
  const copy = getCopy(locale)
  return { add: copy.catalogAddBasket, nav: copy.navBasket }
}

/** Menu words for the generated pages, as the header of every published page shows them. */
export function generatedPageNavLabels(locale: SiteLocale): { readonly factory: string; readonly oem: string; readonly downloads: string } {
  const copy = getCopy(locale)
  return { factory: copy.navFactory, oem: copy.navOem, downloads: copy.navDownloads }
}

// 隐私中心：Cookie 选择写入 sp_buyer_consent（格式同 buyer-cookie-consent-panel.ts）；数据请求按 JSON 提交。
const PRIVACY_CENTER_JS = [
  '(()=>{const st=document.getElementById("cookie-status");const box=document.getElementById("cookies");',
  'const paint=a=>{if(box)box.setAttribute("data-cookie-preference",a?"analytics_granted":"essential_only");if(st)st.textContent=a?st.dataset.msgAllow:st.dataset.msgDecline;};',
  'const saved=String(document.cookie||"").split("; ").find(c=>c.indexOf("sp_buyer_consent=")===0);',
  'if(saved){try{const v=JSON.parse(decodeURIComponent(saved.slice(17)));if(v&&v.v===1&&v.n===1&&(v.a===0||v.a===1))paint(v.a===1);}catch{}}',
  'document.querySelectorAll("[data-cookie-choice]").forEach(b=>b.addEventListener("click",()=>{const a=b.getAttribute("data-cookie-choice")==="allow";',
  'const v={v:1,n:1,a:a?1:0,t:new Date().toISOString().replace("T"," ").slice(0,16)};',
  'document.cookie="sp_buyer_consent="+encodeURIComponent(JSON.stringify(v))+"; Path=/; Max-Age=15552000; SameSite=Lax";paint(a);}));',
  'const f=document.querySelector("form[data-dsar-form]");if(!f)return;',
  'const out=f.querySelector("[data-form-status]");let sent="",key="";',
  'const show=(state,text)=>{out.setAttribute("data-state",state);out.textContent=text;};',
  'f.addEventListener("submit",e=>{e.preventDefault();',
  'if(out.getAttribute("data-state")==="sending")return;',
  'const body={requestType:f.querySelector("[name=\\"requestType\\"]").value,requesterEmail:String(f.querySelector("[name=\\"requesterEmail\\"]").value||"").trim()};',
  'const sig=JSON.stringify(body);if(sig!==sent){sent=sig;key="dsar-"+crypto.randomUUID();}',
  'body.idempotencyKey=key;',
  'show("sending",f.dataset.msgSending);',
  'fetch(f.getAttribute("action"),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)})',
  '.then(r=>{if(!r.ok){show("error",f.dataset.msgRejected);return;}sent="";show("accepted",f.dataset.msgAccepted.replace("{email}",()=>body.requesterEmail));})',
  '.catch(()=>show("unconfirmed",f.dataset.msgUnconfirmed));',
  '});})();',
].join('')

// 1. B05 多产品询盘车与图纸附件页（48:218 + BX/M/basket 237:31069..31286）
export function renderInquiryBasketPage(input: InquiryBasketPageInput): RenderedBuyerPageArtifact {
  const copy = getCopy(input.locale)
  const mode = input.mode ?? 'basket'
  const formAction = sanitizeHref(input.formAction, '/api/inquiries/submit')

  const stepClass = (target: 'basket' | 'review' | 'receipt'): string => {
    if (mode === target || (mode === 'sent' && target === 'receipt') || (mode === 'invalid' && target === 'basket')) {
      return 'bt-step bt-step-active'
    }
    if ((mode === 'review' && target === 'basket') || ((mode === 'sent' || mode === 'receipt') && target !== 'receipt')) {
      return 'bt-step bt-step-done'
    }
    return 'bt-step'
  }

  const stepsHtml = [
    `<ol class="bt-steps" aria-label="${escapeHtml(copy.basketStepsLabel)}">`,
    `<li class="${stepClass('basket')}">${escapeHtml(copy.stepBasket)}</li>`,
    `<li class="${stepClass('review')}">${escapeHtml(copy.stepReview)}</li>`,
    `<li class="${stepClass('receipt')}">${escapeHtml(copy.stepReceipt)}</li>`,
    `</ol>`,
  ].join('')

  const stateBanner =
    mode === 'invalid'
      ? `<div class="bt-alert bt-alert-danger" role="alert">${escapeHtml(copy.invalidEmailNotice)}</div>`
      : mode === 'receipt' || mode === 'sent'
        ? `<div class="bt-alert bt-alert-success" role="status"><strong>${escapeHtml(copy.receiptHeading)}</strong>${input.receiptCode ? ` · <span class="bt-mono">${escapeHtml(input.receiptCode)}</span>` : ''}</div>`
        : ''

  const itemsHtml =
    input.items.length === 0
      ? `<div class="bt-card"><p>${escapeHtml(copy.basketEmpty)}</p><a class="bt-btn bt-btn-primary" href="/products">${escapeHtml(copy.browseCatalog)}</a></div>`
      : input.items.map((item, idx) => basketItemHtml(item, idx, copy.qtyLabel)).join('\n')

  const attachmentsHtml = (input.attachments ?? []).length
    ? `<ul style="list-style:none;margin:0.75rem 0 0;padding:0">${(input.attachments ?? [])
        .map(
          (att) =>
            `<li style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:0.5rem;padding-block:0.45rem;border-block-end:1px solid var(--bt-border)">
              <span class="bt-mono">${escapeHtml(att.filename)}</span>
              <span class="bt-badge ${att.scanStatus === 'clean' ? 'bt-badge-success' : 'bt-badge-warning'}">${escapeHtml(att.sizeLabel)} · ${escapeHtml(att.scanStatus)}</span>
            </li>`,
        )
        .join('')}</ul>`
    : ''

  const mainHtml = [
    `<section class="bt-page-head">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.basketEyebrow)}</p>`,
    `<h1>${escapeHtml(copy.basketTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.basketSubtitle)}</p>`,
    `</section>`,
    stepsHtml,
    stateBanner,
    `<div class="bt-layout-2col">`,
    `<section aria-label="${escapeHtml(copy.navBasket)}">`,
    `<div data-basket-list data-basket-site-key="${escapeHtml(input.brandName)}" data-basket-empty-text="${escapeHtml(copy.basketEmpty)}" data-basket-browse-label="${escapeHtml(copy.browseCatalog)}" data-basket-browse-href="/products" data-basket-qty-label="${escapeHtml(copy.qtyLabel)}" data-basket-unit-default="pcs" data-basket-nav-label="${escapeHtml(copy.navBasket)}" data-basket-sticky-label="${escapeHtml(copy.sendInquiry)}" data-basket-submit-label="${escapeHtml(copy.submitRfq)}">`,
    basketItemsSlot(itemsHtml),
    `</div>`,
    input.catalog ? basketCatalogHtml(input.catalog, copy.qtyLabel) : '',
    `<div class="bt-card" style="margin-block-start:1rem">`,
    `<h2>${escapeHtml(copy.basketAttachmentsTitle)}</h2>`,
    `<p class="bt-field-hint">${escapeHtml(copy.basketAttachmentsHint)}</p>`,
    `<div class="bt-field" style="margin-block-start:0.75rem">`,
    `<label for="rfq-attachments">${escapeHtml(copy.basketAttachmentsTitle)}</label>`,
    `<input id="rfq-attachments" name="attachments" type="file" accept=".pdf,.dwg,.dxf,.step,.stp,.jpg,.jpeg,.png" multiple data-inquiry-files aria-describedby="rfq-attachments-error" data-msg-attachment_type="${escapeHtml(copy.attachmentTypeError)}" data-msg-attachment_too_large="${escapeHtml(copy.attachmentSizeError)}" data-msg-attachment_count="${escapeHtml(copy.attachmentCountError)}" data-msg-attachment_infected="${escapeHtml(copy.attachmentInfectedError)}" data-msg-attachment_unscannable="${escapeHtml(copy.attachmentUnscannableError)}" data-msg-attachment_unavailable="${escapeHtml(copy.attachmentUnavailableError)}" data-msg-attachment_busy="${escapeHtml(copy.attachmentBusyError)}">`,
    `<p id="rfq-attachments-error" data-inquiry-files-error role="alert" class="bt-field-hint" style="color:var(--bt-danger)"></p>`,
    `</div>`,
    `<ul data-inquiry-file-list aria-label="${escapeHtml(copy.basketAttachmentsTitle)}" data-msg-remove="${escapeHtml(copy.attachmentRemove)}" data-msg-removed="${escapeHtml(copy.attachmentRemoved)}" style="list-style:none;margin:0;padding:0"></ul>`,
    `<p data-inquiry-files-announce role="status" style="position:absolute;block-size:1px;inline-size:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;margin:0"></p>`,
    attachmentsHtml,
    `</div>`,
    `</section>`,
    `<section class="bt-card" aria-label="${escapeHtml(copy.basketFormTitle)}">`,
    `<h2>${escapeHtml(copy.basketFormTitle)}</h2>`,
    `<form method="post" action="${escapeHtml(formAction)}" id="bt-basket-form" data-basket-form data-entry-kind="INQUIRY_CART" data-msg-invalid="${escapeHtml(copy.invalidEmailShort)}" ${inquiryFormAttrs(copy)} novalidate>`,
    `<div style="position:absolute;inset-inline-start:-9999px;block-size:1px;inline-size:1px;overflow:hidden" aria-hidden="true"><label for="rfq-website">Website</label><input id="rfq-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>`,
    `<div class="bt-field"><label for="rfq-name">${escapeHtml(copy.contactName)}</label><input id="rfq-name" name="name" type="text" required autocomplete="name"></div>`,
    `<div class="bt-field"><label for="rfq-email">${escapeHtml(copy.businessEmail)}</label><input id="rfq-email" name="email" type="email" required autocomplete="email"><p class="bt-field-hint">${escapeHtml(copy.businessEmailHint)}</p></div>`,
    `<div class="bt-field"><label for="rfq-company">${escapeHtml(copy.companyCountry)}</label><input id="rfq-company" name="company" type="text" autocomplete="organization"></div>`,
    `<div class="bt-field"><label for="rfq-notes">${escapeHtml(copy.projectRequirements)}</label><textarea id="rfq-notes" name="message" rows="4" required></textarea></div>`,
    inquiryConsentHtml(copy),
    `<p class="bt-field-hint" style="margin-block-end:0.9rem">${escapeHtml(copy.antiSpamNote)}</p>`,
    `<p id="basket-live-status" ${STATUS_ATTRS}></p>`,
    `<button type="submit" class="bt-btn bt-btn-primary bt-btn-block" data-basket-submit-btn>${escapeHtml(copy.submitRfq)} (${input.items.length})</button>`,
    `</form>`,
    `</section>`,
    `</div>`,
  ].join('\n')

  const inlineJs = [
    '(()=>{',
    'const list=document.querySelector("[data-basket-list]");',
    'if(!list)return;',
    'const loc=typeof location==="object"&&location?location:{origin:"",search:"",pathname:"",hash:""};const siteKey=(loc.origin||"")+":"+(list.dataset.basketSiteKey||"default");',
    'const storeKey="bt:inquiry-basket:v1:"+siteKey;',
    'const metaKey="bt:inquiry-catalog-meta:v1:"+siteKey;',
    'const defaultUnit=list.dataset.basketUnitDefault||"pcs";',
    'const parseIntPos=(v,min)=>{const n=parseInt(String(v||"").trim(),10);return Number.isFinite(n)&&n>=min?n:min;};',
    'const readJson=(k,fallback)=>{try{if(typeof localStorage!=="object"||!localStorage)return fallback;const raw=localStorage.getItem(k);if(!raw)return fallback;const p=JSON.parse(raw);return p??fallback;}catch{return fallback;}};',
    'const writeJson=(k,v)=>{try{if(typeof localStorage==="object"&&localStorage)localStorage.setItem(k,JSON.stringify(v));}catch{}};',
    'const readSsr=()=>{const out=[];list.querySelectorAll("[data-basket-item]").forEach(el=>{const sku=(el.getAttribute("data-basket-item")||"").trim();if(!sku)return;const inp=el.querySelector("[data-qty-input]");const min=parseIntPos(inp?.getAttribute("min"),1);const moq=parseIntPos(/MOQ (\\d+)$/.exec(el.querySelector(".bt-field-hint")?.textContent||"")?.[1],0);const qty=parseIntPos(inp?.value,min);const name=(el.querySelector("h3")?.textContent||sku).trim();out.push({sku,name,specSummary:"",moq,unitLabel:defaultUnit,quantity:qty});});return out;};',
    'const normList=(arr)=>{if(!Array.isArray(arr))return null;const out=[];const seen=new Set();for(const x of arr){if(!x||typeof x!=="object")continue;const sku=String(x.sku||"").trim();if(!sku||sku.length>120)continue;const lk=sku.toLowerCase();if(seen.has(lk))continue;seen.add(lk);const moq=parseIntPos(x.moq,0);const qty=parseIntPos(x.quantity,moq||1);out.push({sku,name:String(x.name||sku).slice(0,200),specSummary:String(x.specSummary||"").slice(0,300),moq,unitLabel:String(x.unitLabel||defaultUnit).slice(0,32),quantity:qty});}return out;};',
    'let items=normList(readJson(storeKey,null));',
    'let dirty=false;',
    'if(items===null){items=readSsr();if(items.length>0)dirty=true;}',
    'const metaMap=readJson(metaKey,{});',
    'const params=new URLSearchParams(loc.search||"");',
    'const addRaw=(params.get("add")||"").trim();',
    'if(addRaw&&addRaw.length<=120){',
    'const lk=addRaw.toLowerCase();',
    'const exists=items.some(it=>it.sku.toLowerCase()===lk);',
    'const offered=document.querySelector("[data-basket-catalog]");',
    'const row=offered?[...offered.querySelectorAll("[data-basket-product]")].find(e=>e.getAttribute("data-basket-product")===lk):null;',
    'if(!exists&&(!offered||row)){const m=row?{sku:row.getAttribute("data-sku"),name:row.getAttribute("data-name"),moq:row.getAttribute("data-moq")}:metaMap&&typeof metaMap==="object"?(metaMap[lk]||metaMap[addRaw]):null;const moq=parseIntPos(m?.moq,0);items.push({sku:String(m?.sku||addRaw),name:String(m?.name||addRaw),specSummary:String(m?.specSummary||""),moq,unitLabel:String(m?.unitLabel||defaultUnit),quantity:moq||1});dirty=true;}',
    'params.delete("add");',
    'try{if(typeof history==="object"&&history&&typeof history.replaceState==="function"){const qs=params.toString();const nextUrl=(loc.pathname||"")+(qs?"?"+qs:"")+(loc.hash||"");history.replaceState(null,"",nextUrl);}}catch{}',
    '}',
    // The page says which minimum orders are confirmed; one kept in the browser from an earlier publish is not shown
    'const sold=document.querySelector("[data-basket-catalog]");if(sold)items.forEach(it=>{const row=[...sold.querySelectorAll("[data-basket-product]")].find(e=>e.getAttribute("data-basket-product")===it.sku.toLowerCase());it.moq=parseIntPos(row?.getAttribute("data-moq"),0);});',
    'if(dirty)writeJson(storeKey,items);',
    'const syncCounts=()=>{',
    'const cnt=items.length;',
    'const sub=document.querySelector("[data-basket-submit-btn]")||document.querySelector("form[data-basket-form] button[type=\\"submit\\"]");',
    'if(sub)sub.textContent=(list.dataset.basketSubmitLabel||"Submit")+" ("+cnt+")";',
    'const badge=cnt>0?" ("+cnt+")":"";',
    'document.querySelectorAll("header a.bt-btn[href$=\\"/inquiry-basket\\"]").forEach(a=>{a.textContent=(list.dataset.basketNavLabel||"Basket")+badge;});',
    'document.querySelectorAll("[data-basket-sticky-submit]").forEach(a=>{a.textContent=(list.dataset.basketStickyLabel||"Inquiry")+badge;});',
    '};',
    'const render=()=>{',
    'list.textContent="";',
    'if(items.length===0){',
    'const card=document.createElement("div");card.className="bt-card";',
    'const p=document.createElement("p");p.textContent=list.dataset.basketEmptyText||"Empty";',
    'const a=document.createElement("a");a.className="bt-btn bt-btn-primary";a.href=list.dataset.basketBrowseHref||"/products";a.textContent=list.dataset.basketBrowseLabel||"Browse";',
    'card.appendChild(p);card.appendChild(a);list.appendChild(card);syncCounts();return;',
    '}',
    'items.forEach((it,idx)=>{',
    'const art=document.createElement("article");art.className="bt-card bt-card-elevated";art.setAttribute("data-basket-item",it.sku);art.style.marginBlockEnd="0.75rem";',
    'const row=document.createElement("div");row.style.cssText="display:flex;flex-wrap:wrap;justify-content:space-between;gap:0.5rem;align-items:center";',
    'const left=document.createElement("div");',
    'const badge=document.createElement("span");badge.className="bt-badge bt-mono";badge.textContent=it.sku;',
    'const h3=document.createElement("h3");h3.style.marginBlock="0.35rem 0.2rem";h3.textContent=it.name;',
    'const hint=document.createElement("p");hint.className="bt-field-hint";hint.textContent=[it.specSummary,it.moq?"MOQ "+it.moq:""].filter(Boolean).join(" · ");',
    'left.appendChild(badge);left.appendChild(h3);left.appendChild(hint);',
    'const right=document.createElement("div");right.className="bt-field";right.style.cssText="margin-block-end:0;inline-size:min(100%, 8.5rem)";',
    'const lbl=document.createElement("label");lbl.setAttribute("for","qty-"+idx);lbl.textContent=(list.dataset.basketQtyLabel||"Qty")+" ("+it.unitLabel+")";',
    'const inp=document.createElement("input");inp.id="qty-"+idx;inp.name="items["+idx+"][quantity]";inp.type="number";inp.min=String(it.moq||1);inp.value=String(it.quantity);inp.setAttribute("data-qty-input","");',
    'const saveQty=()=>{it.quantity=parseIntPos(inp.value,it.moq||1);writeJson(storeKey,items);};',
    'inp.addEventListener("input",saveQty);inp.addEventListener("change",saveQty);',
    'right.appendChild(lbl);right.appendChild(inp);row.appendChild(left);row.appendChild(right);art.appendChild(row);list.appendChild(art);',
    '});',
    'syncCounts();',
    '};',
    'if(items.length>0||dirty||addRaw)render();else syncCounts();',
    // Called only for a confirmed receipt, so a reload cannot send the same products again
    'const form=document.querySelector("form[data-basket-form]");const bar=document.querySelector("[data-basket-sticky-submit]");',
    // a press on the bottom bar happens far from the form, so bring what the form answers into view
    'if(bar&&form)bar.addEventListener("click",()=>setTimeout(()=>{const s=document.getElementById("basket-live-status");if(s&&!form.hidden&&s.scrollIntoView)s.scrollIntoView({block:"center"});},0));',
    'if(form)form.basketSent=()=>{if(bar)bar.remove();items=[];writeJson(storeKey,items);render();const steps=document.querySelectorAll(".bt-steps li");steps.forEach((li,i)=>{li.className="bt-step "+(i===steps.length-1?"bt-step-active":"bt-step-done");});};',
    '})();',
  ].join('')

  return renderDocument({
    pageId: 'B05_INQUIRY_BASKET',
    figmaNodeId: '48:218',
    title: copy.basketTitle,
    description: copy.basketSubtitle,
    shell: { ...input, activeNav: 'basket', basketCount: input.basketCount ?? input.items.length },
    mainHtml,
    inlineJs: `${inlineJs}\n${QUICK_INQUIRY_JS}`,
    stickySubmitFormId: 'bt-basket-form',
  })
}

function encodeCategoryBranch(segments: readonly string[]): string {
  const normalized = segments.map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0)
  if (normalized.length === 0) return ''
  return `/${normalized.map((s) => encodeURIComponent(s)).join('/')}/`
}

function renderCategoryTree(nodes: readonly CatalogCategoryNode[], ancestors: readonly string[] = []): string {
  if (nodes.length === 0) return ''
  return `<ul class="bt-tree">${nodes
    .map((n) => {
      const branchPath = [...ancestors, n.name]
      const encodedBranch = encodeCategoryBranch(branchPath)
      return `<li><button type="button" class="bt-chip" data-cat-filter="${escapeHtml(n.name)}" data-cat-branch="${escapeHtml(encodedBranch)}" aria-pressed="false">${escapeHtml(n.name)} (${Math.max(0, Math.trunc(n.count))})</button>${n.children?.length ? renderCategoryTree(n.children, branchPath) : ''}</li>`
    })
    .join('')}</ul>`
}

// 2. B06 产品三级分类筛选与静态搜索页（55:214）
export function renderProductCatalogSearchPage(input: CatalogSearchPageInput): RenderedBuyerPageArtifact {
  const copy = getCopy(input.locale)
  const certFilters = input.certificationFilters ?? []
  const shownCert = (name: string) => [name, input.certificationHolders?.[name]].filter(Boolean).join(' · ')

  const productsHtml =
    input.products.length === 0
      ? `<div class="bt-card"><p>${escapeHtml(copy.catalogEmpty)}</p></div>`
      : input.products
          .map((p) => {
            const searchable = [p.sku, p.name, ...p.categoryPath, p.powerLabel ?? '', ...p.certifications].join(' ').toLowerCase()
            const catBranch = encodeCategoryBranch(p.categoryPath)
            return `<article class="bt-card bt-card-elevated" data-catalog-card data-search-text="${escapeHtml(searchable)}" data-cat-branch="${escapeHtml(catBranch)}" data-certs="${escapeHtml(p.certifications.join('|').toLowerCase())}"${
              p.certificationMarks
                ? ` data-cert-words="${escapeHtml(p.certifications.map((c) => `${c.toLowerCase()}=${p.certificationMarks?.[c] ?? ''}`).join('|'))}"`
                : ''
            }>
              <div class="bt-chip-row" style="margin-block-start:0">
                <span class="bt-badge bt-mono">${escapeHtml(p.sku)}</span>
                ${p.powerLabel ? `<span class="bt-badge">${escapeHtml(p.powerLabel)}</span>` : ''}
                ${p.tieredPricingConfirmed ? `<span class="bt-badge bt-badge-success">${escapeHtml(copy.catalogTieredBadge)}</span>` : ''}
              </div>
              <h3>${escapeHtml(p.name)}</h3>
              <p class="bt-field-hint">${escapeHtml(p.categoryPath.join(' / '))}</p>
              <div class="bt-chip-row">
                ${p.certifications.map((c) => `<span class="bt-badge"${certificateAttr(p.certificationMarks?.[c])}>${escapeHtml(shownCert(c))}</span>`).join('')}
              </div>
              <p style="font-weight:600;margin-block:0.5rem">${escapeHtml(p.moqLabel)}</p>
              <div class="bt-actions">
                <a class="bt-btn bt-btn-primary" href="${escapeHtml(sanitizeHref(p.detailHref, '/products'))}">${escapeHtml(copy.catalogViewDetails)}</a>
                ${p.noBasket ? '' : basketAddLinkHtml(p.sku, copy.catalogAddBasket, 'bt-btn bt-btn-secondary')}
              </div>
            </article>`
          })
          .join('\n')

  const filterBlock = certificateBlockAttr(certFilters.map((c) => input.certificationMarks?.[c]))
  const mainHtml = [
    `<section class="bt-page-head">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.catalogEyebrow)}</p>`,
    `<h1>${escapeHtml(copy.catalogTitle)}</h1>`,
    `<div class="bt-field" style="margin-block:1rem 0;max-inline-size:38rem">`,
    `<label for="catalog-search-input">${escapeHtml(copy.catalogSearchLabel)}</label>`,
    `<input id="catalog-search-input" type="search" value="${escapeHtml(input.initialQuery ?? '')}" placeholder="${escapeHtml(copy.catalogSearchPlaceholder)}" data-catalog-search>`,
    `</div>`,
    `</section>`,
    `<div class="bt-layout-sidebar">`,
    `<aside class="bt-card" aria-label="${escapeHtml(copy.catalogCategoriesTitle)}">`,
    `<h2 style="font-size:1.05rem">${escapeHtml(copy.catalogCategoriesTitle)}</h2>`,
    renderCategoryTree(input.categories),
    certFilters.length > 0
      ? `<h2 style="font-size:1.05rem;margin-block-start:1.25rem"${filterBlock}>${escapeHtml(copy.catalogCertsTitle)}</h2><div class="bt-chip-row"${filterBlock}>${certFilters.map((c) => `<button type="button" class="bt-chip" data-cert-filter="${escapeHtml(c.toLowerCase())}" aria-pressed="false"${certificateAttr(input.certificationMarks?.[c])}>${escapeHtml(shownCert(c))}</button>`).join('')}</div>`
      : '',
    `</aside>`,
    `<section aria-label="${escapeHtml(copy.navProducts)}">`,
    `<p id="catalog-count" class="bt-field-hint" role="status" aria-live="polite" data-items-suffix="${escapeHtml(copy.catalogItemsSuffix)}" style="margin-block-end:0.75rem">${input.products.length} ${escapeHtml(copy.catalogItemsSuffix)}</p>`,
    `<div class="bt-grid" data-catalog-grid data-catalog-site-key="${escapeHtml(input.brandName)}">${productsHtml}</div>`,
    `</section>`,
    `</div>`,
  ].join('\n')

  const inlineJs = `(()=>{const q=document.querySelector('[data-catalog-search]');const cards=[...document.querySelectorAll('[data-catalog-card]')];const cnt=document.getElementById('catalog-count');const suf=cnt?.dataset.itemsSuffix||'items';let activeCert='';let activeCat='';const run=()=>{const kw=(q?.value||'').trim().toLowerCase();let n=0;for(const c of cards){const t=c.dataset.searchText||'';const br=c.dataset.catBranch||'';const cs=(c.dataset.certs||'').split('|').filter(Boolean);const ok=(!kw||t.includes(kw))&&(!activeCat||br.startsWith(activeCat))&&(!activeCert||cs.includes(activeCert));c.hidden=!ok;if(ok)n++;}if(cnt)cnt.textContent=n+' '+suf;};q?.addEventListener('input',run);document.querySelectorAll('[data-cert-filter]').forEach(b=>b.addEventListener('click',()=>{const v=b.dataset.certFilter||'';activeCert=activeCert===v?'':v;document.querySelectorAll('[data-cert-filter]').forEach(x=>x.setAttribute('aria-pressed',String(Boolean(activeCert)&&x.dataset.certFilter===activeCert)));run();}));document.querySelectorAll('[data-cat-filter]').forEach(b=>b.addEventListener('click',()=>{const v=b.dataset.catBranch||'';activeCat=activeCat===v?'':v;document.querySelectorAll('[data-cat-filter]').forEach(x=>x.setAttribute('aria-pressed',String(Boolean(activeCat)&&x.dataset.catBranch===activeCat)));run();}));const grid=document.querySelector('[data-catalog-grid]');const locOrigin=typeof location==='object'&&location&&location.origin?location.origin:'';const metaKey='bt:inquiry-catalog-meta:v1:'+locOrigin+':'+(grid?.dataset.catalogSiteKey||'default');document.querySelectorAll('a[href*="/inquiry-basket?add="]').forEach(a=>a.addEventListener('click',()=>{try{if(typeof localStorage!=='object'||!localStorage)return;const href=a.getAttribute('href')||'';const qi=href.indexOf('?');const sku=qi>=0?(new URLSearchParams(href.slice(qi+1)).get('add')||'').trim():'';if(!sku)return;const card=a.closest('[data-catalog-card]');const name=(card?.querySelector('h3')?.textContent||sku).trim();const ps=[...(card?.querySelectorAll('p')||[])];const spec=(ps[0]?.textContent||'').trim();const moqMatch=(ps[ps.length-1]?.textContent||'').match(/(\\d+)/);const moq=moqMatch?Math.max(1,parseInt(moqMatch[1],10)):0;const raw=localStorage.getItem(metaKey);const map=raw?JSON.parse(raw):{};if(map&&typeof map==='object'){map[sku.toLowerCase()]={sku,name,specSummary:spec,moq,unitLabel:'pcs'};localStorage.setItem(metaKey,JSON.stringify(map));}}catch{}}));})();`

  return renderDocument({
    pageId: 'B06_CATALOG_SEARCH',
    figmaNodeId: '55:214',
    title: copy.catalogTitle,
    description: copy.catalogEyebrow,
    shell: { ...input, activeNav: 'products' },
    mainHtml,
    inlineJs,
  })
}

// 3. B07 工厂实力与核验认证页（55:264）
export function renderFactoryCapabilitiesPage(input: FactoryCapabilitiesPageInput): RenderedBuyerPageArtifact {
  const copy = getCopy(input.locale)

  const metricsHtml = input.confirmedMetrics
    .map(
      (m) =>
        `<article class="bt-card"${m.factRefId ? ` data-fact-ref="${escapeHtml(m.factRefId)}"` : ''}${certificateAttr(m.mark)}>
          <p class="bt-kpi-value">${escapeHtml(m.value)}</p>
          <h3 style="margin-block:0 0.25rem;font-size:1rem">${escapeHtml(m.label)}</h3>
          ${m.detail ? `<p class="bt-field-hint">${escapeHtml(m.detail)}</p>` : ''}
        </article>`,
    )
    .join('\n')

  const qcHtml = input.qcStages
    .map(
      (s, i) =>
        `<article class="bt-card bt-card-elevated">
          <span class="bt-badge">QC ${i + 1}</span>
          <h3 style="margin-block:0.5rem 0.25rem">${escapeHtml(s.title)}</h3>
          <p style="margin:0;color:var(--bt-text-muted)">${escapeHtml(s.description)}</p>
        </article>`,
    )
    .join('\n')

  const certRows = input.certifications
    .map(
      (c) =>
        `<tr${certificateAttr(c.mark)}>
          <td><strong>${escapeHtml(c.name)}</strong><div class="bt-field-hint">${escapeHtml(c.scopeNote)}</div></td>
          <td class="bt-mono">${escapeHtml(c.certificateNo)}</td>
          <td>${escapeHtml(c.issuer) || '—'}</td>
          <td class="bt-mono">${escapeHtml(c.validUntil)}</td>
          <td>${c.downloadHref ? `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(sanitizeHref(c.downloadHref, '#'))}">${escapeHtml(copy.factoryDownloadCert)}</a>` : '—'}</td>
        </tr>`,
    )
    .join('\n')

  const title = certRows ? copy.factoryTitleCertified : copy.factoryTitle
  const certBlock = certificateBlockAttr(input.certifications.map((c) => c.mark))
  // with nothing but certificates on it, the page ends with them
  const allMarks = [...input.confirmedMetrics, ...input.certifications].map((item) => item.mark)
  const onlyCertificates = !qcHtml && certificateBlockAttr(allMarks) !== ''
  const mainHtml = [
    `<section class="bt-page-head">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.factoryEyebrow)}</p>`,
    `<h1>${escapeHtml(title)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.factorySubtitle)}</p>`,
    `</section>`,
    ...(metricsHtml
      ? [`<section class="bt-section" aria-label="${escapeHtml(copy.factoryKpisLabel)}"><div class="bt-grid">${metricsHtml}</div></section>`]
      : []),
    ...(qcHtml
      ? [
          `<section class="bt-section" aria-label="${escapeHtml(copy.factoryQcTitle)}"><h2>${escapeHtml(copy.factoryQcTitle)}</h2><div class="bt-grid-2">${qcHtml}</div></section>`,
        ]
      : []),
    ...(certRows
      ? [
          `<section class="bt-section bt-card" aria-label="${escapeHtml(copy.factoryCertTitle)}"${certBlock}>`,
          `<h2>${escapeHtml(copy.factoryCertTitle)}</h2>`,
          `<div class="bt-alert"><p style="margin:0">${escapeHtml(copy.factoryCertPolicy)}</p></div>`,
          `<div class="bt-table-wrap"><table class="bt-table"><thead><tr><th>${escapeHtml(copy.certColName)}</th><th>${escapeHtml(copy.certColNumber)}</th><th>${escapeHtml(copy.certColIssuer)}</th><th>${escapeHtml(copy.certColValidUntil)}</th><th>${escapeHtml(copy.certColReport)}</th></tr></thead><tbody>${certRows}</tbody></table></div>`,
          `</section>`,
        ]
      : []),
  ].join('\n')

  return renderDocument({
    pageId: 'B07_FACTORY_CAPABILITIES',
    figmaNodeId: '55:264',
    title,
    ...(certBlock || onlyCertificates
      ? {
          headExtra: [
            certBlock
              ? `<meta name="cert-title" content="${escapeHtml(title)}" data-plain="${escapeHtml(copy.factoryTitle)}" data-cert-list="${escapeHtml([...new Set(input.certifications.map((c) => c.mark))].join(' '))}">`
              : '',
            onlyCertificates ? `<meta name="cert-page" content="${escapeHtml([...new Set(allMarks)].join(' '))}">` : '',
          ].join(''),
        }
      : {}),
    description: copy.factorySubtitle,
    shell: { ...input, activeNav: 'factory' },
    mainHtml,
  })
}

// 4. B08 OEM/ODM 工程方案页（55:294）
export function renderOemOdmEngineeringPage(input: OemOdmEngineeringPageInput): RenderedBuyerPageArtifact {
  const copy = getCopy(input.locale)
  const formAction = sanitizeHref(input.formAction, '/api/inquiries/oem')

  const defaultCustomFields =
    input.industry === 'lighting'
      ? [
          { name: 'opticalSpec', label: copy.oemLightingOpticalLabel, placeholder: copy.oemLightingOpticalPlaceholder, required: true },
          { name: 'driverProtocol', label: copy.oemLightingDriverLabel, placeholder: copy.oemLightingDriverPlaceholder, required: false },
          { name: 'targetCerts', label: copy.oemLightingCertsLabel, placeholder: copy.oemLightingCertsPlaceholder, required: true },
        ]
      : input.industry === 'small_appliance'
        ? [
            { name: 'voltagePlug', label: copy.oemApplianceVoltageLabel, placeholder: copy.oemApplianceVoltagePlaceholder, required: true },
            { name: 'capacityMaterial', label: copy.oemApplianceCapacityLabel, placeholder: copy.oemApplianceCapacityPlaceholder, required: false },
            { name: 'targetCerts', label: copy.oemApplianceCertsLabel, placeholder: copy.oemApplianceCertsPlaceholder, required: true },
          ]
        : [
            { name: 'productSpec', label: copy.oemGeneralSpecLabel, placeholder: copy.oemGeneralSpecPlaceholder, required: true },
            { name: 'materialFinish', label: copy.oemGeneralMaterialLabel, placeholder: copy.oemGeneralMaterialPlaceholder, required: false },
            { name: 'targetCerts', label: copy.oemLightingCertsLabel, placeholder: copy.oemGeneralCertsPlaceholder, required: true },
          ]

  const fields = input.customFields ?? defaultCustomFields

  const stepsHtml = input.processSteps
    .map(
      (st) =>
        `<article class="bt-card bt-card-elevated">
          <span class="bt-badge">${escapeHtml(copy.oemStepPrefix)} ${Math.max(1, Math.trunc(st.stepNumber))}</span>
          <h3 style="margin-block:0.5rem 0.25rem">${escapeHtml(st.title)}</h3>
          <p style="margin:0;color:var(--bt-text-muted)">${escapeHtml(st.details)}</p>
        </article>`,
    )
    .join('\n')

  const mainHtml = [
    `<section class="bt-page-head">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.oemEyebrow)}</p>`,
    `<h1>${escapeHtml(copy.oemTitle)}</h1>`,
    `</section>`,
    `<div class="bt-layout-2col">`,
    ...(stepsHtml
      ? [
          `<section aria-label="${escapeHtml(copy.oemProcessTitle)}"><h2>${escapeHtml(copy.oemProcessTitle)}</h2><div class="bt-grid" style="grid-template-columns:1fr">${stepsHtml}</div></section>`,
        ]
      : []),
    `<section class="bt-card" aria-label="${escapeHtml(copy.oemFormTitle)}">`,
    `<h2>${escapeHtml(copy.oemFormTitle)}</h2>`,
    `<form method="post" action="${escapeHtml(formAction)}" data-entry-kind="QUOTE_FORM" ${inquiryFormAttrs(copy)}>`,
    `<div class="bt-field"><label for="oem-name">${escapeHtml(copy.contactName)}</label><input id="oem-name" name="name" type="text" required autocomplete="name"></div>`,
    `<div class="bt-field"><label for="oem-email">${escapeHtml(copy.businessEmail)}</label><input id="oem-email" name="email" type="email" required autocomplete="email"></div>`,
    ...fields.map(
      (f, idx) =>
        `<div class="bt-field"><label for="oem-field-${idx}">${escapeHtml(f.label)}${f.required ? ' *' : ''}</label><input id="oem-field-${idx}" name="${escapeHtml(f.name)}" type="text" data-spec="${escapeHtml(f.label)}" placeholder="${escapeHtml(f.placeholder)}"${f.required ? ' required' : ''}></div>`,
    ),
    `<div class="bt-field"><label for="oem-notes">${escapeHtml(copy.projectRequirements)}</label><textarea id="oem-notes" name="message" rows="3" required></textarea></div>`,
    inquiryConsentHtml(copy),
    `<p ${STATUS_ATTRS}></p>`,
    `<button type="submit" class="bt-btn bt-btn-primary bt-btn-block">${escapeHtml(copy.oemSubmit)}</button>`,
    `</form>`,
    `</section>`,
    `</div>`,
  ].join('\n')

  return renderDocument({
    pageId: 'B08_OEM_ODM',
    figmaNodeId: '55:294',
    title: copy.oemTitle,
    description: copy.oemEyebrow,
    shell: { ...input, activeNav: 'oem' },
    mainHtml,
    inlineJs: QUICK_INQUIRY_JS,
  })
}

// 5. B09 技术下载中心与 FAQ 页（55:330）
export function renderTechnicalDownloadsFaqPage(input: TechnicalDownloadsFaqPageInput): RenderedBuyerPageArtifact {
  const copy = getCopy(input.locale)

  const downloadsHtml = input.downloads
    .map(
      (d) =>
        `<article class="bt-card bt-card-elevated" style="display:flex;flex-direction:column;justify-content:space-between;gap:0.75rem">
          <div>
            <div class="bt-chip-row" style="margin-block-start:0">
              <span class="bt-badge bt-mono">${escapeHtml(d.format)}</span>
              <span class="bt-badge">${escapeHtml(d.category)}</span>
            </div>
            <h3 style="margin-block:0.4rem 0.25rem">${escapeHtml(d.title)}</h3>
            <p class="bt-field-hint">${escapeHtml(d.sizeLabel)}</p>
          </div>
          <a class="bt-btn bt-btn-secondary" href="${escapeHtml(sanitizeHref(d.href, '#'))}" data-track-download="${escapeHtml(d.id)}" download>${escapeHtml(copy.downloadAction)}</a>
        </article>`,
    )
    .join('\n')

  const faqHtml = input.faqs
    .map(
      (f) =>
        `<details class="bt-details">
          <summary>${escapeHtml(f.question)}</summary>
          <p style="margin-block:0.6rem 0;color:var(--bt-text-muted)">${escapeHtml(f.answer)}</p>
        </details>`,
    )
    .join('\n')

  const faqJsonLd =
    input.faqs.length > 0
      ? {
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: input.faqs.map((f) => ({
            '@type': 'Question',
            name: f.question,
            acceptedAnswer: { '@type': 'Answer', text: f.answer },
          })),
        }
      : undefined

  // With questions only, the page promises no files
  const hasFiles = input.downloads.length > 0
  const title = hasFiles ? copy.downloadsTitle : copy.faqTitle
  const mainHtml = [
    `<section class="bt-page-head">`,
    ...(hasFiles ? [`<p class="bt-eyebrow">${escapeHtml(copy.downloadsEyebrow)}</p>`] : []),
    `<h1>${escapeHtml(title)}</h1>`,
    ...(hasFiles ? [`<p class="bt-subtitle">${escapeHtml(copy.downloadsSubtitle)}</p>`] : []),
    `</section>`,
    ...(hasFiles ? [`<section class="bt-section" aria-label="${escapeHtml(copy.downloadsTitle)}"><div class="bt-grid">${downloadsHtml}</div></section>`] : []),
    ...(faqHtml ? [`<section class="bt-section" aria-label="${escapeHtml(copy.faqTitle)}"><h2>${escapeHtml(copy.faqTitle)}</h2>${faqHtml}</section>`] : []),
  ].join('\n')

  return renderDocument({
    pageId: 'B09_DOWNLOADS_FAQ',
    figmaNodeId: '55:330',
    title,
    description: hasFiles ? copy.downloadsSubtitle : title,
    shell: { ...input, activeNav: 'downloads' },
    mainHtml,
    jsonLd: faqJsonLd,
  })
}

// 6. B11 隐私政策、AI 模型披露、Cookie 偏好与 DSAR 页（55:395）
export function renderPrivacyCookieDsarPage(input: PrivacyCookieDsarPageInput): RenderedBuyerPageArtifact {
  const copy = getCopy(input.locale)
  const dsarAction = sanitizeHref(input.dsarFormAction, '/api/privacy/dsar')

  const subProcessorRows = input.subProcessors
    .map(
      (sp) =>
        `<tr><td><strong>${escapeHtml(sp.name)}</strong></td><td>${escapeHtml(sp.purpose)}</td><td>${escapeHtml(sp.region)}</td><td>${escapeHtml(sp.retentionPolicy)}</td></tr>`,
    )
    .join('\n')

  const mainHtml = [
    `<section class="bt-page-head">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.privacyEyebrow)}</p>`,
    `<h1>${escapeHtml(copy.privacyTitle)}</h1>`,
    `<dl class="bt-kv-list" style="margin-block-start:1rem">`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.controllerLabel)}</dt><dd>${escapeHtml(input.controllerName)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.processorLabel)}</dt><dd>${escapeHtml(input.processorName)}</dd></div>`,
    `</dl>`,
    `</section>`,
    `<section class="bt-section bt-card" aria-label="${escapeHtml(copy.subProcessorsTitle)}">`,
    `<h2>${escapeHtml(copy.subProcessorsTitle)}</h2>`,
    `<div class="bt-table-wrap"><table class="bt-table"><thead><tr><th>${escapeHtml(copy.subProcColProvider)}</th><th>${escapeHtml(copy.subProcColPurpose)}</th><th>${escapeHtml(copy.subProcColResidency)}</th><th>${escapeHtml(copy.subProcColRetention)}</th></tr></thead><tbody>${subProcessorRows}</tbody></table></div>`,
    `</section>`,
    `<div class="bt-layout-2col">`,
    `<section id="cookies" class="bt-card" data-cookie-preference="${escapeHtml(input.cookieConsentDefault ?? 'essential_only')}">`,
    `<h2>${escapeHtml(copy.cookiePanelTitle)}</h2>`,
    `<p style="color:var(--bt-text-muted)">${escapeHtml(copy.cookieDefaultNotice)}</p>`,
    `<div class="bt-actions">`,
    `<button type="button" class="bt-btn bt-btn-secondary" data-cookie-choice="decline">${escapeHtml(copy.cookieDecline)}</button>`,
    `<button type="button" class="bt-btn bt-btn-primary" data-cookie-choice="allow">${escapeHtml(copy.cookieAllow)}</button>`,
    `</div>`,
    `<p id="cookie-status" class="bt-field-hint" role="status" aria-live="polite" data-msg-allow="${escapeHtml(copy.cookieAllowStatus)}" data-msg-decline="${escapeHtml(copy.cookieDeclineStatus)}" style="margin-block-start:0.65rem"></p>`,
    `</section>`,
    `<section id="dsar" class="bt-card">`,
    `<h2>${escapeHtml(copy.dsarTitle)}</h2>`,
    `<form method="post" action="${escapeHtml(dsarAction)}" data-dsar-form data-msg-sending="${escapeHtml(copy.formSending)}" data-msg-accepted="${escapeHtml(copy.dsarAccepted)}" data-msg-rejected="${escapeHtml(copy.dsarRejected)}" data-msg-unconfirmed="${escapeHtml(copy.dsarUnconfirmed)}">`,
    `<div class="bt-field"><label for="dsar-type">${escapeHtml(copy.dsarTypeLabel)}</label><select id="dsar-type" name="requestType" required><option value="ACCESS">${escapeHtml(copy.dsarAccess)}</option><option value="RECTIFICATION">${escapeHtml(copy.dsarRectify)}</option><option value="ERASURE">${escapeHtml(copy.dsarDelete)}</option></select></div>`,
    `<div class="bt-field"><label for="dsar-email">${escapeHtml(copy.businessEmail)}</label><input id="dsar-email" name="requesterEmail" type="email" required autocomplete="email"></div>`,
    `<p ${STATUS_ATTRS}></p>`,
    `<button type="submit" class="bt-btn bt-btn-primary bt-btn-block">${escapeHtml(copy.dsarSubmit)}</button>`,
    `</form>`,
    `</section>`,
    `</div>`,
  ].join('\n')

  return renderDocument({
    pageId: 'B11_PRIVACY_DSAR',
    figmaNodeId: '55:395',
    title: copy.privacyTitle,
    description: copy.cookieDefaultNotice,
    shell: { ...input, activeNav: 'contact' },
    mainHtml,
    inlineJs: PRIVACY_CENTER_JS,
  })
}

// 7. B12 404 未找到与中性停用双态页（55:431）
export function renderNotFoundOrSuspendedPage(input: NotFoundOrSuspendedPageInput): RenderedBuyerPageArtifact {
  const copy = getCopy(input.locale)
  const isSuspended = input.variant === 'suspended'
  const homeHref = sanitizeHref(input.homeHref, '/')
  const catalogHref = sanitizeHref(input.catalogHref, '/products')

  const title = isSuspended ? copy.suspendedTitle : copy.notFoundTitle
  const body = isSuspended ? copy.suspendedBody : copy.notFoundBody

  const mainHtml = [
    `<section class="bt-card" style="max-inline-size:40rem;margin-inline:auto;padding-block:2.25rem;padding-inline:1.75rem" data-b12-variant="${escapeHtml(input.variant)}">`,
    `<span class="bt-badge ${isSuspended ? 'bt-badge-warning' : 'bt-badge-danger'}">${isSuspended ? '503' : '404'}</span>`,
    `<h1 style="margin-block-start:0.75rem">${escapeHtml(title)}</h1>`,
    `<p style="color:var(--bt-text-muted)">${escapeHtml(body)}</p>`,
    !isSuspended && input.requestedPath ? `<p class="bt-mono bt-field-hint">${escapeHtml(input.requestedPath)}</p>` : '',
    isSuspended && input.supportEmail
      ? `<p class="bt-field-hint"><a href="mailto:${escapeHtml(input.supportEmail)}">${escapeHtml(input.supportEmail)}</a></p>`
      : '',
    !isSuspended
      ? `<div class="bt-actions"><a class="bt-btn bt-btn-primary" href="${escapeHtml(homeHref)}">${escapeHtml(copy.backHome)}</a><a class="bt-btn bt-btn-secondary" href="${escapeHtml(catalogHref)}">${escapeHtml(copy.browseCatalog)}</a></div>`
      : '',
    `</section>`,
  ]
    .filter(Boolean)
    .join('\n')

  return renderDocument({
    pageId: 'B12_NOT_FOUND_OR_SUSPENDED',
    figmaNodeId: '55:431',
    title,
    description: body,
    noindex: true,
    shell: { ...input, includeStickyMobileBar: false },
    mainHtml,
  })
}

// 8. P01 买家在线报价单 & 形式发票 PI 签名页（45:3 / 237:65866；传 state / variant / printMode 时分派至 UI-PAY-01 多状态渲染器）
export function renderBuyerQuotePiPage(input: BuyerQuotePiPageInput): RenderedBuyerPageArtifact {
  if (input.state !== undefined || input.variant !== undefined || input.printMode !== undefined || input.piAccepted !== undefined) {
    return renderBuyerQuoteAcPage(input)
  }

  const copy = getCopy(input.locale)
  const checkoutHref = sanitizeHref(input.checkoutHref, '#checkout')
  const pdfHref = sanitizeHref(input.pdfHref, '#pdf')
  const revisionHref = sanitizeHref(input.revisionActionHref, '#revision')
  const lineItems = input.lineItems ?? []
  const milestones = input.milestones ?? []
  const trustBadgeLabel = input.trustBadgeLabel ?? ''
  const buyerCompany = input.buyerCompany ?? ''
  const incoterms = input.incoterms ?? ''
  const currency = input.currency ?? ''
  const validUntil = input.validUntil ?? ''
  const grandTotal = input.grandTotal ?? ''

  const lineRows = lineItems
    .map(
      (row) =>
        `<tr>
          <td class="bt-mono">${escapeHtml(row.sku)}</td>
          <td>${escapeHtml(row.description)}</td>
          <td class="bt-mono">${Math.max(1, Math.trunc(row.quantity))}</td>
          <td class="bt-mono">${escapeHtml(row.unitPrice)}</td>
          <td class="bt-mono"><strong>${escapeHtml(row.lineTotal)}</strong></td>
        </tr>`,
    )
    .join('\n')

  const milestonesHtml = milestones
    .map((m) => {
      const badgeClass = m.status === 'paid' ? 'bt-badge-success' : m.status === 'due' ? 'bt-badge-warning' : ''
      return `<article class="bt-card bt-card-elevated" style="margin-block-end:0.75rem">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:0.5rem;align-items:center">
          <span class="bt-badge ${badgeClass}">${escapeHtml(copy.quoteMilestonePrefix)} ${m.index} / ${m.totalMilestones} · ${m.percentage}%</span>
          <strong class="bt-mono">${escapeHtml(m.amount)}</strong>
        </div>
        <p style="margin-block:0.5rem 0;font-weight:600">${escapeHtml(m.title)}</p>
      </article>`
    })
    .join('\n')

  const mainHtml = [
    `<section class="bt-page-head">`,
    `<div class="bt-chip-row" style="margin-block-start:0">`,
    `<span class="bt-badge bt-badge-success">${escapeHtml(trustBadgeLabel)}</span>`,
    `<span class="bt-badge bt-mono">${escapeHtml(input.quoteNo)} · ${escapeHtml(input.versionLabel)}</span>`,
    `</div>`,
    `<h1 style="margin-block-start:0.5rem">${escapeHtml(copy.quoteTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(input.legalEntityName)} → ${escapeHtml(buyerCompany)} · ${escapeHtml(incoterms)} · ${escapeHtml(currency)} · ${escapeHtml(copy.quoteValidUntilPrefix)} ${escapeHtml(validUntil)}</p>`,
    `</section>`,
    `<div class="bt-layout-2col">`,
    `<section class="bt-card" aria-label="${escapeHtml(copy.quoteLineItemsLabel)}">`,
    `<div class="bt-table-wrap"><table class="bt-table"><thead><tr><th>${escapeHtml(copy.quoteColSku)}</th><th>${escapeHtml(copy.quoteColDesc)}</th><th>${escapeHtml(copy.quoteColQty)}</th><th>${escapeHtml(copy.quoteColUnitPrice)}</th><th>${escapeHtml(copy.quoteColSubtotal)}</th></tr></thead><tbody>${lineRows}</tbody></table></div>`,
    `<div style="display:flex;justify-content:space-between;align-items:center;padding-block-start:1rem;font-size:1.15rem"><strong>${escapeHtml(copy.quoteTotalLabel)} (${escapeHtml(currency)})</strong><strong class="bt-mono">${escapeHtml(grandTotal)}</strong></div>`,
    `</section>`,
    `<section class="bt-card" aria-label="${escapeHtml(copy.milestonesTitle)}">`,
    `<h2>${escapeHtml(copy.milestonesTitle)}</h2>`,
    milestonesHtml,
    `<div class="bt-actions">`,
    `<a class="bt-btn bt-btn-primary bt-btn-block" href="${escapeHtml(checkoutHref)}">${escapeHtml(copy.acceptAndPay)}</a>`,
    `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(pdfHref)}">${escapeHtml(copy.downloadPiPdf)}</a>`,
    `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(revisionHref)}">${escapeHtml(copy.requestRevision)}</a>`,
    `</div>`,
    `</section>`,
    `</div>`,
  ].join('\n')

  return renderDocument({
    pageId: 'P01_QUOTE_PI',
    figmaNodeId: '45:3',
    title: `${copy.quoteTitle} ${input.quoteNo}`,
    description: `${input.quoteNo} (${input.versionLabel}) · ${grandTotal}`,
    noindex: true,
    shell: { ...input, activeNav: 'quote' },
    mainHtml,
  })
}

// 9. P02 / P05 里程碑收款结账与水单上传页（45:119 / 45:284；传 UI-PAY-02 状态参数时分派至多状态渲染器）
export function renderMilestoneCheckoutPage(input: MilestoneCheckoutPageInput): RenderedBuyerPageArtifact {
  if (
    input.state !== undefined ||
    input.pspConnected !== undefined ||
    input.airwallexConnected !== undefined ||
    input.paypalConnected !== undefined ||
    input.airwallexHostedUrl !== undefined ||
    input.paypalHostedUrl !== undefined ||
    input.wireMemo !== undefined ||
    input.proofDraft !== undefined ||
    input.proofErrorReason !== undefined ||
    input.allowedExternalDomains !== undefined ||
    input.externalPaymentUrl !== undefined
  ) {
    return renderBuyerCheckoutAcPage(input)
  }

  const copy = getCopy(input.locale)
  const methods = input.enabledMethods ?? ['airwallex', 'paypal', 'bank_wire']
  const verifyHref = sanitizeHref(input.verifyAccountHref, '/verify-bank')
  const uploadAction = sanitizeHref(input.wireSlipUploadAction, '/api/payments/wire-slip')
  const trustBadgeLabel = input.trustBadgeLabel ?? ''
  const remainingValidityLabel = input.remainingValidityLabel ?? ''
  const milestoneLabel = input.milestoneLabel ?? ''

  const mainHtml = [
    `<section class="bt-page-head">`,
    `<div class="bt-chip-row" style="margin-block-start:0">`,
    `<span class="bt-badge bt-badge-success">${escapeHtml(trustBadgeLabel)}</span>`,
    `<span class="bt-badge bt-mono">${escapeHtml(input.piNumber)} (${escapeHtml(input.versionLabel)})</span>`,
    `<span class="bt-badge bt-badge-warning">${escapeHtml(remainingValidityLabel)}</span>`,
    `</div>`,
    `<h1 style="margin-block-start:0.5rem">${escapeHtml(copy.checkoutTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(milestoneLabel)} · ${escapeHtml(input.legalEntityName)}</p>`,
    `</section>`,
    `<div class="bt-layout-2col">`,
    `<section class="bt-card" aria-label="${escapeHtml(copy.paymentMethodTitle)}">`,
    `<h2>${escapeHtml(copy.paymentMethodTitle)}</h2>`,
    methods.includes('airwallex')
      ? `<label class="bt-radio-card"><input type="radio" name="payMethod" value="airwallex" checked><span><strong>Airwallex Hosted Checkout (Apple Pay / Card)</strong><br><span class="bt-field-hint">${escapeHtml(copy.airwallexDesc)}</span></span></label>`
      : '',
    methods.includes('paypal')
      ? `<label class="bt-radio-card"><input type="radio" name="payMethod" value="paypal"><span><strong>PayPal Express Checkout</strong><br><span class="bt-field-hint">${escapeHtml(copy.paypalDesc)}</span></span></label>`
      : '',
    methods.includes('bank_wire')
      ? `<label class="bt-radio-card"><input type="radio" name="payMethod" value="bank_wire"><span><strong>${escapeHtml(copy.bankWireTitle)}</strong><br><span class="bt-field-hint">${escapeHtml(input.bankWire.bankName)} · SWIFT: <span class="bt-mono">${escapeHtml(input.bankWire.swiftCode)}</span> · <span class="bt-mono">${escapeHtml(input.bankWire.maskedAccount)}</span> · Ref: <span class="bt-mono">${escapeHtml(input.bankWire.remittanceRef)}</span></span></span></label>`
      : '',
    `<form method="post" action="${escapeHtml(uploadAction)}" enctype="multipart/form-data" style="margin-block-start:1rem">`,
    `<div class="bt-field"><label for="wire-slip-file">${escapeHtml(copy.slipUploadLabel)}</label><input id="wire-slip-file" name="wireSlip" type="file" accept="image/*,.pdf" capture="environment"></div>`,
    `<div class="bt-actions">`,
    `<button type="submit" class="bt-btn bt-btn-primary bt-btn-block">${escapeHtml(copy.proceedToPay)} · ${escapeHtml(input.amountDisplay)}</button>`,
    `<a class="bt-btn bt-btn-secondary bt-btn-block" href="${escapeHtml(verifyHref)}">${escapeHtml(copy.verifyAccountCta)} (****${escapeHtml(input.bankWire.tailDigits)})</a>`,
    `</div>`,
    `</form>`,
    `</section>`,
    `<aside class="bt-card" aria-label="${escapeHtml(copy.checkoutSummaryLabel)}">`,
    `<p class="bt-eyebrow">${escapeHtml(milestoneLabel)}</p>`,
    `<p class="bt-kpi-value bt-mono">${escapeHtml(input.amountDisplay)}</p>`,
    `<div class="bt-alert bt-alert-success"><strong>${escapeHtml(copy.pciNoticeTitle)}</strong><p style="margin:0.35rem 0 0">${escapeHtml(copy.pciNoticeBody)}</p></div>`,
    `<dl class="bt-kv-list">`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.checkoutBeneficiaryLabel)}</dt><dd>${escapeHtml(input.legalEntityName)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.checkoutBankLabel)}</dt><dd>${escapeHtml(input.bankWire.bankName)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.checkoutSwiftLabel)}</dt><dd class="bt-mono">${escapeHtml(input.bankWire.swiftCode)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.checkoutRefLabel)}</dt><dd class="bt-mono">${escapeHtml(input.bankWire.remittanceRef)}</dd></div>`,
    `</dl>`,
    `</aside>`,
    `</div>`,
  ]
    .filter(Boolean)
    .join('\n')

  return renderDocument({
    pageId: 'P02_MILESTONE_CHECKOUT',
    figmaNodeId: '45:119',
    title: `${copy.checkoutTitle} ${input.piNumber}`,
    description: `${milestoneLabel} · ${input.amountDisplay}`,
    noindex: true,
    shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
    mainHtml,
  })
}

// 10. P03 收款账户防诈骗扫码核验页（45:191；传 verifyState 时分派至 UI-PAY-02 三态核验渲染器）
export function renderAntiFraudBankVerifyPage(input: AntiFraudBankVerifyPageInput): RenderedBuyerPageArtifact {
  if (input.verifyState !== undefined) {
    return renderBuyerBankVerifyAcPage(input)
  }

  const copy = getCopy(input.locale)
  const returnHref = sanitizeHref(input.returnToCheckoutHref, '#checkout')
  const reportHref = sanitizeHref(input.reportMismatchHref, '/report-bank-mismatch')

  const warningText =
    input.locale === 'zh-CN'
      ? `若您收到的邮件或聊天附件中银行账号尾号不是 ${input.tailDigits}，请立即停止汇款！卖家任何改绑账号均须 2FA + 24 小时冷静期同步至此页。`
      : input.locale === 'zh-TW'
        ? `若您收到的郵件或通訊附件中銀行帳號尾碼不是 ${input.tailDigits}，請立即停止匯款！賣家任何變更綁定帳號均須經由 2FA + 24 小時冷靜期同步至此頁。`
        : input.locale === 'ar'
          ? `إذا لم تكن الأرقام الأخيرة لحساب البنك في البريد أو المحادثة ${input.tailDigits} فأوقف التحويل فوراً! أي تغيير للحساب يتطلب 2FA وفترة تهدئة 24 ساعة.`
          : `If the bank account ending digits in your email or chat attachment are NOT ${input.tailDigits}, STOP wiring immediately! Any beneficiary account change requires 2FA + a 24-hour cooling period reflected on this page.`

  const mainHtml = [
    `<section class="bt-card" style="max-inline-size:36rem;margin-inline:auto">`,
    `<span class="bt-badge bt-badge-success">${escapeHtml(copy.verifyAttestedBadge)}</span>`,
    `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.verifyTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.verifyFingerprintTitle)}</p>`,
    `<dl class="bt-kv-list" style="margin-block:1.15rem">`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.verifyPiLabel)}</dt><dd class="bt-mono">${escapeHtml(input.piNumber)} (${escapeHtml(input.versionLabel)})</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.verifyDepositLabel)}</dt><dd class="bt-mono">${escapeHtml(input.depositAmount)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.verifyEntityLabel)}</dt><dd>${escapeHtml(input.legalEntityName)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.verifyBankLabel)}</dt><dd>${escapeHtml(input.bankName)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.verifySwiftLabel)}</dt><dd class="bt-mono">${escapeHtml(input.swiftCode)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.verifyLockedAccountLabel)}</dt><dd class="bt-mono">${escapeHtml(input.maskedAccount)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.verifyLastChangeLabel)}</dt><dd>${escapeHtml(input.lastLockedLabel)}</dd></div>`,
    `</dl>`,
    `<div class="bt-alert bt-alert-danger" role="alert"><strong>${escapeHtml(copy.verifyAlertTitle)}</strong><p style="margin:0.35rem 0 0">${escapeHtml(warningText)}</p></div>`,
    `<div class="bt-actions">`,
    `<a class="bt-btn bt-btn-primary bt-btn-block" href="${escapeHtml(returnHref)}">${escapeHtml(copy.verifyReturnCta)}</a>`,
    `<a class="bt-btn bt-btn-danger bt-btn-block" href="${escapeHtml(reportHref)}">${escapeHtml(copy.verifyReportCta)}</a>`,
    `</div>`,
    `</section>`,
  ].join('\n')

  return renderDocument({
    pageId: 'P03_ANTIFRAUD_BANK_VERIFY',
    figmaNodeId: '45:191',
    title: `${copy.verifyTitle} ${input.piNumber}`,
    description: copy.verifyFingerprintTitle,
    noindex: true,
    shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
    mainHtml,
  })
}

// 11. P04 支付结果与电子收据页（45:229；传 UI-PAY-03 七态、UI-PAY-04 十二态或扩展参数时分派至多状态渲染器，默认三态 100% 向后兼容）
export function renderPaymentOutcomeReceiptPage(input: PaymentOutcomeReceiptPageInput): RenderedBuyerPageArtifact {
  if ((BUYER_AFTER_AC_STATES as readonly string[]).includes(input.outcome)) {
    return renderBuyerAfterAcPage({
      ...input,
      state: input.outcome as BuyerAfterAcState,
    })
  }
  const isNewOutcomeState =
    input.outcome === 'processing' ||
    input.outcome === 'failed' ||
    input.outcome === 'receipt' ||
    input.outcome === 'link_expired' ||
    input.outcome === 'link_disabled' ||
    input.outcome === 'link_used'
  const hasAcPaidExtensions =
    input.outcome === 'paid' &&
    (input.acMode === true ||
      input.trustBadgeLabel !== undefined ||
      input.milestoneLabel !== undefined ||
      input.buyerCompany !== undefined ||
      input.lineItems !== undefined ||
      input.paymentMethodLabel !== undefined ||
      input.paidAtLabel !== undefined ||
      input.receiptNumber !== undefined ||
      input.receiptViewHref !== undefined ||
      input.statusRefreshHref !== undefined ||
      input.statusEndpointPath !== undefined ||
      input.failureReason !== undefined ||
      input.failureCode !== undefined ||
      input.retryCheckoutHref !== undefined ||
      input.orderProgressHref !== undefined ||
      input.verificationCode !== undefined ||
      input.verificationPath !== undefined)

  if (isNewOutcomeState || hasAcPaidExtensions) {
    return renderBuyerOutcomeAcPage({
      ...input,
      outcome: input.outcome as BuyerOutcomeAcState,
    })
  }

  const copy = getCopy(input.locale)
  const versionLabel = input.versionLabel ?? ''
  const amountDisplay = input.amountDisplay ?? ''
  const badgeClass = input.outcome === 'paid' ? 'bt-badge-success' : input.outcome === 'pending_verification' ? 'bt-badge-warning' : 'bt-badge-danger'
  const badgeLabel =
    input.outcome === 'paid' ? copy.outcomePaidBadge : input.outcome === 'pending_verification' ? copy.outcomePendingBadge : copy.outcomeExpiredBadge
  const heading =
    input.outcome === 'paid' ? copy.outcomePaidHeading : input.outcome === 'pending_verification' ? copy.outcomePendingHeading : copy.outcomeExpiredHeading

  const stepsHtml =
    input.fulfillmentSteps && input.fulfillmentSteps.length > 0
      ? `<ol class="bt-steps" aria-label="${escapeHtml(copy.outcomeFulfillmentLabel)}">${input.fulfillmentSteps
          .map((s) => `<li class="bt-step ${s.state === 'done' ? 'bt-step-done' : s.state === 'active' ? 'bt-step-active' : ''}">${escapeHtml(s.label)}</li>`)
          .join('')}</ol>`
      : ''

  let detailHtml = ''
  let actionsHtml = ''

  if (input.outcome === 'paid') {
    detailHtml = [
      `<p class="bt-kpi-value bt-mono">${escapeHtml(amountDisplay)}</p>`,
      input.transactionId ? `<p>${escapeHtml(copy.outcomeTxIdLabel)}: <strong class="bt-mono">${escapeHtml(input.transactionId)}</strong></p>` : '',
      stepsHtml,
    ].join('\n')
    actionsHtml = `<div class="bt-actions"><a class="bt-btn bt-btn-primary" href="${escapeHtml(sanitizeHref(input.receiptPdfHref, '#receipt'))}">${escapeHtml(copy.downloadReceiptPdf)}</a></div>`
  } else if (input.outcome === 'pending_verification') {
    detailHtml = [
      `<p class="bt-kpi-value bt-mono">${escapeHtml(amountDisplay)}</p>`,
      `<dl class="bt-kv-list">`,
      input.uploadedSlipFilename
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.outcomeUploadedSlipLabel)}</dt><dd class="bt-mono">${escapeHtml(input.uploadedSlipFilename)}</dd></div>`
        : '',
      input.remittanceRef
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.checkoutRefLabel)}</dt><dd class="bt-mono">${escapeHtml(input.remittanceRef)}</dd></div>`
        : '',
      `</dl>`,
    ].join('\n')
    actionsHtml = `<div class="bt-actions"><a class="bt-btn bt-btn-primary" href="${escapeHtml(sanitizeHref(input.reuploadSlipHref, '#upload'))}">${escapeHtml(copy.reuploadSlip)}</a></div>`
  } else {
    detailHtml = `<div class="bt-alert bt-alert-warning" role="alert"><p style="margin:0">${escapeHtml(copy.outcomeExpiredSafeNote)}</p></div>`
    actionsHtml = `<div class="bt-actions"><a class="bt-btn bt-btn-primary" href="${escapeHtml(sanitizeHref(input.latestPiHref, '#latest-pi'))}">${escapeHtml(copy.openLatestPi)}</a><a class="bt-btn bt-btn-secondary" href="${escapeHtml(sanitizeHref(input.contactSalesHref, '/contact'))}">${escapeHtml(copy.contactSales)}</a></div>`
  }

  const mainHtml = [
    `<section class="bt-card" style="max-inline-size:44rem;margin-inline:auto" data-outcome="${escapeHtml(input.outcome)}">`,
    `<div class="bt-chip-row" style="margin-block-start:0">`,
    `<span class="bt-badge ${badgeClass}">${escapeHtml(badgeLabel)}</span>`,
    `<span class="bt-badge bt-mono">${escapeHtml(input.piNumber)} (${escapeHtml(versionLabel)})</span>`,
    `</div>`,
    `<h1 style="margin-block-start:0.65rem">${escapeHtml(heading)}</h1>`,
    detailHtml,
    actionsHtml,
    `</section>`,
  ].join('\n')

  return renderDocument({
    pageId: 'P04_PAYMENT_OUTCOME',
    figmaNodeId: '45:229',
    title: `${copy.outcomeTitle} ${input.piNumber}`,
    description: heading,
    noindex: true,
    shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
    mainHtml,
  })
}

// 12. UI-PAY-04 买家订单进度与售后段 12 态页面（/q/:token/order · 237:125666）
export function renderOrderProgressAfterPage(input: OrderProgressAfterPageInput): RenderedBuyerPageArtifact {
  return renderBuyerAfterAcPage(input)
}

/**
 * 审计单页买家模板 HTML 是否满足硬指标：
 * - 零第三方外链脚本（thirdPartyScriptCount === 0）
 * - 零外部样式/字体请求（externalResourceCount === 0）
 * - 单页关键路径 CSS + JS <= 70KB
 * - 含 prefers-reduced-motion 降级、无障碍地标与 RTL 逻辑属性
 */
export function auditBuyerTemplateHtml(html: string): BuyerTemplateAuditResult {
  const violations: string[] = []
  let thirdPartyScriptCount = 0
  let externalResourceCount = 0

  const scriptTags = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? []
  let jsBytes = 0
  let jsConcat = ''

  for (const tag of scriptTags) {
    const openEnd = tag.indexOf('>')
    const openTag = openEnd >= 0 ? tag.slice(0, openEnd + 1) : tag
    const isJsonLd = /\btype\s*=\s*["']application\/ld\+json["']/i.test(openTag)
    if (isJsonLd) continue

    const srcMatch = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(openTag)
    if (srcMatch?.[1] && (/^https?:\/\//i.test(srcMatch[1]) || srcMatch[1].startsWith('//'))) {
      thirdPartyScriptCount += 1
      violations.push(`Disallowed third-party script src: ${srcMatch[1]}`)
    }
    const inner = openEnd >= 0 ? tag.slice(openEnd + 1, tag.lastIndexOf('<')) : ''
    if (/https?:\/\//i.test(inner)) {
      thirdPartyScriptCount += 1
      violations.push('Disallowed external URL inside inline script')
    }
    jsBytes += Buffer.byteLength(inner, 'utf8')
    jsConcat += `${inner}\n`
  }

  const styleTags = html.match(/<style\b[^>]*>([\s\S]*?)<\/style>/gi) ?? []
  let cssBytes = 0
  let cssConcat = ''
  for (const tag of styleTags) {
    const openEnd = tag.indexOf('>')
    const inner = openEnd >= 0 ? tag.slice(openEnd + 1, tag.lastIndexOf('<')) : ''
    if (/https?:\/\//i.test(inner)) {
      externalResourceCount += 1
      violations.push('Disallowed external URL inside stylesheet')
    }
    cssBytes += Buffer.byteLength(inner, 'utf8')
    cssConcat += `${inner}\n`
  }

  const externalStylesheets = html.match(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'](?:https?:)?\/\//gi) ?? []
  externalResourceCount += externalStylesheets.length
  if (externalStylesheets.length > 0) {
    violations.push('Disallowed external stylesheet link')
  }

  const criticalPathBytes = cssBytes + jsBytes
  const criticalPathGzipBytes = gzipSync(Buffer.from(`${cssConcat}\n${jsConcat}`, 'utf8')).byteLength

  if (criticalPathBytes > MAX_COMPRESSED_SCRIPT_BYTES) {
    violations.push(`Critical path CSS+JS (${criticalPathBytes} B) exceeds 70KB budget (${MAX_COMPRESSED_SCRIPT_BYTES} B)`)
  }

  const hasReducedMotionFallback = cssConcat.includes('prefers-reduced-motion: reduce')
  if (!hasReducedMotionFallback) {
    violations.push('Missing prefers-reduced-motion: reduce fallback')
  }

  const hasAccessibleLandmarks = /<header\b/i.test(html) && /<main\b/i.test(html) && /<footer\b/i.test(html)
  if (!hasAccessibleLandmarks) {
    violations.push('Missing accessible landmarks (<header>, <main>, <footer>)')
  }

  const hasLogicalRtlProperties = cssConcat.includes('margin-inline') && cssConcat.includes('padding-inline')
  if (!hasLogicalRtlProperties) {
    violations.push('Missing CSS logical properties (margin-inline / padding-inline) for RTL support')
  }

  return {
    passed: violations.length === 0,
    thirdPartyScriptCount,
    externalResourceCount,
    criticalPathBytes,
    criticalPathGzipBytes,
    maxAllowedCriticalBytes: MAX_COMPRESSED_SCRIPT_BYTES,
    hasReducedMotionFallback,
    hasAccessibleLandmarks,
    hasLogicalRtlProperties,
    violations,
  }
}
