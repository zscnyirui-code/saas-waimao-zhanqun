// 买家站真实数据驱动功能页与 OEM 三步复核回执模块化渲染器。
// 核心契约：
// 1. 零空壳原则：supplier / factory / certificates / resources / faqs 五类功能页在数据源缺失、空数组或无任何 confirmed: true 事实时，
//    整页不输出到 files，也不进入 sitemapPaths 与 sitemapXml，同时从页眉主导航自动剔除避免死链；
// 2. /supplier 供应商档案页：仅当法定名称与工厂地址均 confirmed: true 时生成，严格过滤一切 confirmed: false 字段与联系人（0 泄露）；
// 3. 三语（en / zh-CN / zh-TW，兼容 ar RTL）QC 与 OEM 流程字典：zh-CN / zh-TW 零英文硬编码段落残留，zh-TW 地道繁体零简体字混入；
// 4. OEM 三步交互闭环（edit -> review -> sent）：支持纯状态机流转、校验错误聚焦、提交失败保留草稿可重试态、role="status" 播报确定性脱敏回执短码；
// 5. 全量 HTML / JSON-LD XSS 转义、全页零 <a href="/_api/*"> 死链硬守卫、语义化响应式数据表格、Tokens v2 零硬编码色值与 >=44px (min-h-11) 触控目标。

import { createHash } from 'node:crypto'
import type { SiteLocale } from '@platform/core'
import { type BuyerPageShellOptions, type BuyerPageTemplateId, renderBuyerShellDocument } from './buyer-pages-templates.ts'
import type { BuyerThemePresetId } from './buyer-site-themes.ts'

export const BUYER_REAL_DATA_PAGE_KINDS = ['supplier', 'factory', 'certificates', 'resources', 'faqs'] as const
export type BuyerRealDataPageKind = (typeof BUYER_REAL_DATA_PAGE_KINDS)[number]

export const BUYER_OEM_STEPS = ['edit', 'review', 'sent'] as const
export type BuyerOemStep = (typeof BUYER_OEM_STEPS)[number]

export const STANDARD_QC_STAGE_KEYS = ['iqc', 'ipqc', 'aging_test', 'oqc'] as const
export type StandardQcStageKey = (typeof STANDARD_QC_STAGE_KEYS)[number]

export const STANDARD_OEM_STAGE_KEYS = ['requirement_evaluation', 'prototype_validation', 'pilot_trial_run', 'mass_production_qc'] as const
export type StandardOemStageKey = (typeof STANDARD_OEM_STAGE_KEYS)[number]

export type LocalizedFactText = string | Readonly<Partial<Record<SiteLocale, string>>>

export interface ConfirmedFactField<T = LocalizedFactText> {
  readonly value: T
  readonly confirmed: boolean
  readonly factRefId?: string
}

export interface BuyerSupplierContactFact {
  readonly name: LocalizedFactText
  readonly role?: LocalizedFactText
  readonly email?: string
  readonly phone?: string
  readonly confirmed: boolean
}

export interface BuyerConfirmedKeyValueFact {
  readonly label: LocalizedFactText
  readonly value: LocalizedFactText
  readonly confirmed: boolean
}

export type SupplierVerificationTier = 'verified_manufacturer' | 'verified_trading_entity' | 'audit_on_file'

export interface BuyerSupplierRealDataInput {
  readonly legalEntityName?: ConfirmedFactField<LocalizedFactText>
  readonly establishedYear?: ConfirmedFactField<number | string>
  readonly factoryAddress?: ConfirmedFactField<LocalizedFactText>
  readonly verificationTier?: ConfirmedFactField<SupplierVerificationTier>
  readonly verificationStatus?: ConfirmedFactField<LocalizedFactText>
  readonly qcOverview?: ConfirmedFactField<LocalizedFactText>
  readonly contacts?: readonly BuyerSupplierContactFact[]
  readonly extraFacts?: readonly BuyerConfirmedKeyValueFact[]
}

export interface BuyerFactoryLineFact {
  readonly id?: string
  readonly name: LocalizedFactText
  readonly capacityOrSpec?: LocalizedFactText
  readonly workshop?: LocalizedFactText
  readonly confirmed: boolean
}

export interface BuyerFactoryEquipmentFact {
  readonly id?: string
  readonly name: LocalizedFactText
  readonly modelOrSpec: LocalizedFactText
  readonly quantityLabel: LocalizedFactText
  readonly purpose?: LocalizedFactText
  readonly confirmed: boolean
}

export interface BuyerQcStageFact {
  readonly stageKey?: StandardQcStageKey
  readonly title?: LocalizedFactText
  readonly description?: LocalizedFactText
  readonly standardRef?: LocalizedFactText
  readonly confirmed: boolean
}

export interface BuyerFactoryRealDataInput {
  readonly metrics?: readonly BuyerConfirmedKeyValueFact[]
  readonly productionLines?: readonly BuyerFactoryLineFact[]
  readonly qcStages?: readonly BuyerQcStageFact[]
  readonly equipment?: readonly BuyerFactoryEquipmentFact[]
}

export type CertificateComplianceScope = 'whole_unit_listed' | 'component_recognized' | 'management_system'

export interface BuyerCertificateFact {
  readonly id?: string
  readonly name: LocalizedFactText
  readonly certificateNo: string
  readonly issuer: LocalizedFactText
  readonly validUntil: string
  readonly scopeNote?: LocalizedFactText
  readonly complianceScope?: CertificateComplianceScope
  readonly downloadHref?: string
  readonly expired?: boolean
  readonly confirmed: boolean
}

export type BuyerResourceFormat = 'PDF' | 'IES' | 'CAD' | 'STEP' | 'DOC'

export interface BuyerResourceFact {
  readonly id: string
  readonly title: LocalizedFactText
  readonly format: BuyerResourceFormat
  readonly sizeLabel: string
  readonly category?: LocalizedFactText
  readonly versionOrDate?: string
  readonly href: string
  readonly confirmed: boolean
}

export interface BuyerFaqFact {
  readonly id?: string
  readonly question: LocalizedFactText
  readonly answer: LocalizedFactText
  readonly category?: LocalizedFactText
  readonly confirmed: boolean
}

export interface BuyerOemProcessStageFact {
  readonly stageKey?: StandardOemStageKey
  readonly title?: LocalizedFactText
  readonly description?: LocalizedFactText
  readonly leadTimeNote?: LocalizedFactText
  readonly confirmed: boolean
}

export interface BuyerOemDraftValues {
  readonly contactName?: string
  readonly businessEmail?: string
  readonly companyName?: string
  readonly targetMarket?: string
  readonly estimatedQuantity?: string
  readonly customSpecsSummary?: string
  readonly drawingNotes?: string
}

export type BuyerOemFieldKey = 'contactName' | 'businessEmail' | 'companyName' | 'targetMarket' | 'estimatedQuantity' | 'customSpecsSummary' | 'drawingNotes'

export interface BuyerOemCustomFieldFact {
  readonly name: string
  readonly label: LocalizedFactText
  readonly placeholder?: LocalizedFactText
  readonly required?: boolean
  readonly value?: string
  readonly confirmed: boolean
}

export interface BuyerOemRealDataInput {
  readonly enabled?: boolean
  readonly step?: BuyerOemStep
  readonly processStages?: readonly BuyerOemProcessStageFact[]
  readonly capabilities?: readonly BuyerConfirmedKeyValueFact[]
  readonly customFields?: readonly BuyerOemCustomFieldFact[]
  readonly draft?: BuyerOemDraftValues
  readonly fieldErrors?: Readonly<Partial<Record<BuyerOemFieldKey, string | boolean>>>
  readonly submissionError?: string
  readonly retryCount?: number
  readonly receiptId?: string
  readonly submittedAtLabel?: string
  readonly formAction?: string
}

export interface CompileBuyerRealDataPagesInput {
  readonly locales?: readonly SiteLocale[]
  readonly defaultLocale?: SiteLocale
  readonly baseUrl?: string
  readonly themePreset?: BuyerThemePresetId
  readonly brandName: LocalizedFactText
  readonly legalEntityName?: LocalizedFactText
  readonly contactEmail?: string
  readonly reportSiteHref?: string
  readonly siteNoindex?: boolean
  readonly supplier?: BuyerSupplierRealDataInput
  readonly factory?: BuyerFactoryRealDataInput
  readonly certificates?: readonly BuyerCertificateFact[]
  readonly resources?: readonly BuyerResourceFact[]
  readonly faqs?: readonly BuyerFaqFact[]
  readonly oem?: BuyerOemRealDataInput
}

export interface CompiledBuyerRealDataFile {
  readonly filePath: string
  readonly routePath: string
  readonly baseRoute: string
  readonly locale: SiteLocale
  readonly indexable: boolean
  readonly content: string
  readonly contentType: 'text/html; charset=utf-8'
}

export interface CompileBuyerRealDataPagesOutput {
  readonly files: Readonly<Record<string, CompiledBuyerRealDataFile>>
  readonly routesByPath: Readonly<Record<string, CompiledBuyerRealDataFile>>
  readonly sitemapPaths: readonly string[]
  readonly sitemapXml: string
  readonly omittedPages: readonly (BuyerRealDataPageKind | 'oem')[]
}

export interface BuyerOemFlowMachineState {
  readonly step: BuyerOemStep
  readonly draft: Required<BuyerOemDraftValues>
  readonly fieldErrors: Readonly<Partial<Record<BuyerOemFieldKey, string>>>
  readonly submissionError: string | null
  readonly retryCount: number
  readonly maskedReceiptCode: string | null
  readonly submittedAtLabel: string | null
}

export type BuyerOemFlowAction =
  | { readonly type: 'UPDATE_DRAFT'; readonly patch: BuyerOemDraftValues }
  | { readonly type: 'PROCEED_TO_REVIEW' }
  | { readonly type: 'BACK_TO_EDIT' }
  | { readonly type: 'SUBMIT_SUCCESS'; readonly receiptId: string; readonly submittedAtLabel?: string }
  | { readonly type: 'SUBMIT_FAILURE'; readonly reason?: string }
  | { readonly type: 'RESET_NEW_INQUIRY' }

type CopyLocale = 'en' | 'zh-CN' | 'zh-TW' | 'ar'

interface StageDictionaryEntry {
  readonly title: string
  readonly description: string
}

interface RealDataLocaleCopy {
  readonly navSupplier: string
  readonly navFactory: string
  readonly navCertificates: string
  readonly navResources: string
  readonly navFaq: string
  readonly navOem: string
  readonly supplierEyebrow: string
  readonly supplierTitle: string
  readonly supplierSubtitle: string
  readonly supplierCoreSectionTitle: string
  readonly supplierLegalNameLabel: string
  readonly supplierEstablishedYearLabel: string
  readonly supplierFactoryAddressLabel: string
  readonly supplierVerificationLabel: string
  readonly supplierQcOverviewLabel: string
  readonly supplierDefaultVerificationBadge: string
  readonly supplierContactsTitle: string
  readonly supplierContactRoleLabel: string
  readonly supplierContactEmailLabel: string
  readonly supplierContactPhoneLabel: string
  readonly verificationTiers: Readonly<Record<SupplierVerificationTier, string>>
  readonly factoryEyebrow: string
  readonly factoryTitle: string
  readonly factorySubtitle: string
  readonly factoryMetricsTitle: string
  readonly factoryLinesTitle: string
  readonly factoryQcSectionTitle: string
  readonly factoryEquipmentCaption: string
  readonly factoryEquipColName: string
  readonly factoryEquipColModel: string
  readonly factoryEquipColQty: string
  readonly factoryEquipColPurpose: string
  readonly qcStages: Readonly<Record<StandardQcStageKey, StageDictionaryEntry>>
  readonly certificatesEyebrow: string
  readonly certificatesTitle: string
  readonly certificatesSubtitle: string
  readonly certificatesPolicyNote: string
  readonly certificatesTableCaption: string
  readonly certColName: string
  readonly certColNo: string
  readonly certColIssuer: string
  readonly certColValidUntil: string
  readonly certColScope: string
  readonly certColDocument: string
  readonly certDownloadLabel: string
  readonly certOnFileLabel: string
  readonly certScopes: Readonly<Record<CertificateComplianceScope, string>>
  readonly resourcesEyebrow: string
  readonly resourcesTitle: string
  readonly resourcesSubtitle: string
  readonly resourcesTableCaption: string
  readonly resColTitle: string
  readonly resColFormat: string
  readonly resColCategory: string
  readonly resColSize: string
  readonly resColAction: string
  readonly resDownloadCta: string
  readonly resDefaultCategory: string
  readonly faqEyebrow: string
  readonly faqTitle: string
  readonly faqSubtitle: string
  readonly oemEyebrow: string
  readonly oemEditTitle: string
  readonly oemReviewTitle: string
  readonly oemSentTitle: string
  readonly oemSubtitle: string
  readonly oemProcessTitle: string
  readonly oemCapabilitiesTitle: string
  readonly oemStepNavLabel: string
  readonly oemStep1Label: string
  readonly oemStep2Label: string
  readonly oemStep3Label: string
  readonly oemStepPrefix: string
  readonly oemStages: Readonly<Record<StandardOemStageKey, StageDictionaryEntry>>
  readonly oemFormHeading: string
  readonly oemRequiredHint: string
  readonly oemContactNameLabel: string
  readonly oemContactNameError: string
  readonly oemBusinessEmailLabel: string
  readonly oemBusinessEmailHint: string
  readonly oemBusinessEmailError: string
  readonly oemCompanyNameLabel: string
  readonly oemTargetMarketLabel: string
  readonly oemEstimatedQtyLabel: string
  readonly oemEstimatedQtyError: string
  readonly oemCustomSpecsLabel: string
  readonly oemCustomSpecsHint: string
  readonly oemCustomSpecsError: string
  readonly oemDrawingNotesLabel: string
  readonly oemValidationBannerTitle: string
  readonly oemProceedReviewCta: string
  readonly oemReviewIntro: string
  readonly oemRetryBannerTitle: string
  readonly oemDefaultRetryMessage: string
  readonly oemConfirmSubmitCta: string
  readonly oemRetrySubmitCta: string
  readonly oemBackToEditCta: string
  readonly oemReceiptBadge: string
  readonly oemReceiptStatusPrefix: string
  readonly oemReceiptCodeLabel: string
  readonly oemReceiptSubmittedAtLabel: string
  readonly oemReceiptDefaultSubmittedAt: string
  readonly oemReturnHomeCta: string
  readonly oemNewRequestCta: string
}

const REAL_DATA_COPY: Readonly<Record<CopyLocale, RealDataLocaleCopy>> = {
  en: {
    navSupplier: 'Supplier Profile',
    navFactory: 'Factory & Quality',
    navCertificates: 'Certifications',
    navResources: 'Technical Files',
    navFaq: 'FAQ',
    navOem: 'Custom Engineering',
    supplierEyebrow: 'Confirmed Merchant Entity Profile',
    supplierTitle: 'Supplier Corporate & Manufacturing Profile',
    supplierSubtitle: 'All statutory registration, facility location, and quality overview records below are rendered strictly from confirmed merchant facts.',
    supplierCoreSectionTitle: 'Confirmed Statutory & Facility Facts',
    supplierLegalNameLabel: 'Registered Legal Entity Name',
    supplierEstablishedYearLabel: 'Year Established',
    supplierFactoryAddressLabel: 'Confirmed Factory Address',
    supplierVerificationLabel: 'Verification Status',
    supplierQcOverviewLabel: 'Quality Control Overview',
    supplierDefaultVerificationBadge: 'Confirmed Corporate Fact Record',
    supplierContactsTitle: 'Confirmed Export & Engineering Contacts',
    supplierContactRoleLabel: 'Title',
    supplierContactEmailLabel: 'Business Email',
    supplierContactPhoneLabel: 'Direct Phone',
    verificationTiers: {
      verified_manufacturer: 'Verified Direct Manufacturer',
      verified_trading_entity: 'Verified Export Trading Entity',
      audit_on_file: 'On-Site Facility Audit Record on File',
    },
    factoryEyebrow: 'Confirmed Manufacturing Operations',
    factoryTitle: 'Production Lines, Quality Workflow & Test Equipment',
    factorySubtitle: 'Workshop capacity, inspection checkpoints, and laboratory instruments verified from merchant production ledgers.',
    factoryMetricsTitle: 'Confirmed Manufacturing Indicators',
    factoryLinesTitle: 'Confirmed Production Lines',
    factoryQcSectionTitle: 'Four-Stage Traceable Quality Inspection Workflow',
    factoryEquipmentCaption: 'Confirmed Inspection & Production Equipment Inventory',
    factoryEquipColName: 'Equipment Name',
    factoryEquipColModel: 'Model / Specification',
    factoryEquipColQty: 'Quantity',
    factoryEquipColPurpose: 'Inspection / Production Purpose',
    qcStages: {
      iqc: {
        title: 'Incoming Material Inspection',
        description:
          'Batch-sample critical components, housings, and raw materials against electrical tolerances, dimensional drawings, and RoHS declarations prior to warehouse entry.',
      },
      ipqc: {
        title: 'In-Line Process Patrol Inspection',
        description:
          'Execute first-article sign-off and scheduled station audits across assembly and soldering lines, isolating non-conforming units immediately.',
      },
      aging_test: {
        title: 'Full-Load Aging & Reliability Testing',
        description: 'Conduct rated-load burn-in, dielectric withstand, thermal stability, and optical or functional parameter verification prior to packing.',
      },
      oqc: {
        title: 'Pre-Shipment Final Audit',
        description: 'Verify outer carton markings, accessory checklists, drop-test packaging integrity, and lot sampling release logs before dispatch.',
      },
    },
    certificatesEyebrow: 'Confirmed Compliance Ledger',
    certificatesTitle: 'Valid Product & Management System Certifications',
    certificatesSubtitle: 'Only active, non-expired certificates confirmed against issuing body records are published on this storefront.',
    certificatesPolicyNote:
      'Whole-unit product certifications are strictly distinguished from component-level recognitions; expired records are automatically withdrawn.',
    certificatesTableCaption: 'Confirmed Active Certification Matrix',
    certColName: 'Certification Name',
    certColNo: 'Certificate Number',
    certColIssuer: 'Issuing Authority',
    certColValidUntil: 'Valid Until',
    certColScope: 'Scope & Coverage',
    certColDocument: 'Verification File',
    certDownloadLabel: 'Download PDF',
    certOnFileLabel: 'Verified Record on File',
    certScopes: {
      whole_unit_listed: 'Whole-Unit Product Certification',
      component_recognized: 'Component-Level Recognition',
      management_system: 'Quality Management System',
    },
    resourcesEyebrow: 'Confirmed Engineering Documentation',
    resourcesTitle: 'Technical Resources & Specification Downloads',
    resourcesSubtitle: 'Download confirmed photometric curves, dimensional drawings, product catalogs, and installation manuals.',
    resourcesTableCaption: 'Confirmed Technical Download Library',
    resColTitle: 'Document Title',
    resColFormat: 'Format',
    resColCategory: 'Category',
    resColSize: 'File Size',
    resColAction: 'Download',
    resDownloadCta: 'Download File',
    resDefaultCategory: 'Technical Specification',
    faqEyebrow: 'Confirmed Buyer Q&A',
    faqTitle: 'Frequently Asked Questions',
    faqSubtitle: 'Answers regarding lead times, minimum order quantities, packaging, and compliance verified by the supplier.',
    oemEyebrow: 'Custom Manufacturing & Tooling',
    oemEditTitle: 'Custom Engineering & Manufacturing Inquiry',
    oemReviewTitle: 'Review Custom Engineering Specifications',
    oemSentTitle: 'Custom Engineering Inquiry Confirmation Receipt',
    oemSubtitle: 'Submit custom optical, structural, electrical, or private-label requirements through our three-step verified intake workflow.',
    oemProcessTitle: 'Custom Development & Mass Production Workflow',
    oemCapabilitiesTitle: 'Confirmed Customization Capabilities',
    oemStepNavLabel: 'Custom inquiry submission steps',
    oemStep1Label: '1. Enter Specifications',
    oemStep2Label: '2. Review Information',
    oemStep3Label: '3. Confirmation Receipt',
    oemStepPrefix: 'Stage',
    oemStages: {
      requirement_evaluation: {
        title: 'Engineering Feasibility & Specification Review',
        description: 'Jointly review structural dimensions, electrical parameters, and target market compliance rules to issue a manufacturability assessment.',
      },
      prototype_validation: {
        title: 'Working Prototype & Golden Sample Sign-Off',
        description: 'Build functional prototypes for thermal, safety, and performance verification before locking the signed golden reference sample.',
      },
      pilot_trial_run: {
        title: 'Pilot Trial Run & Process Qualification',
        description: 'Execute small-batch pilot assembly to validate fixtures, in-line test stations, and transit drop-packaging standards.',
      },
      mass_production_qc: {
        title: 'Mass Production & Traceable Lot Release',
        description: 'Run volume manufacturing strictly against the locked golden sample with lot traceability and pre-shipment inspection records.',
      },
    },
    oemFormHeading: 'Custom Project Requirement Form',
    oemRequiredHint: 'Fields marked with * are required to prepare an accurate engineering feasibility assessment.',
    oemContactNameLabel: 'Contact Person Name *',
    oemContactNameError: 'Please enter your contact name.',
    oemBusinessEmailLabel: 'Business Email Address *',
    oemBusinessEmailHint: 'We send your masked confirmation receipt and engineering review response to this address.',
    oemBusinessEmailError: 'Please enter a valid business email address (for example, buyer@company.example).',
    oemCompanyNameLabel: 'Company Name (Optional)',
    oemTargetMarketLabel: 'Target Market & Compliance Region (Optional)',
    oemEstimatedQtyLabel: 'Estimated Order Quantity *',
    oemEstimatedQtyError: 'Please enter an estimated batch or annual order quantity.',
    oemCustomSpecsLabel: 'Custom Technical Specifications & Tooling Requirements *',
    oemCustomSpecsHint: 'Enter at least 10 characters covering dimensions, ratings, materials, finishes, or target certifications.',
    oemCustomSpecsError: 'Please enter at least 10 characters describing your custom technical requirements.',
    oemDrawingNotesLabel: 'Drawing Reference & Packaging Notes (Optional)',
    oemValidationBannerTitle: 'Please check the highlighted fields below (your entered draft has been preserved):',
    oemProceedReviewCta: 'Continue to Specification Review',
    oemReviewIntro: 'Please verify your custom project specifications below before final submission to the engineering desk.',
    oemRetryBannerTitle: 'Submission temporarily failed — all draft specifications below are preserved for immediate retry:',
    oemDefaultRetryMessage: 'Unable to reach the inquiry intake service right now. Your draft is intact; please retry submission.',
    oemConfirmSubmitCta: 'Confirm & Submit Custom Inquiry',
    oemRetrySubmitCta: 'Retry Submitting Custom Inquiry',
    oemBackToEditCta: 'Back to Edit Specifications',
    oemReceiptBadge: 'Inquiry Recorded',
    oemReceiptStatusPrefix: 'Your custom engineering inquiry has been recorded under masked receipt reference',
    oemReceiptCodeLabel: 'Masked Receipt Reference',
    oemReceiptSubmittedAtLabel: 'Recorded Timestamp',
    oemReceiptDefaultSubmittedAt: 'Logged in Engineering Intake Queue (UTC)',
    oemReturnHomeCta: 'Return to Storefront Home',
    oemNewRequestCta: 'Start Another Custom Inquiry',
  },
  'zh-CN': {
    navSupplier: '供应商档案',
    navFactory: '工厂与品控',
    navCertificates: '资质认证',
    navResources: '技术资料',
    navFaq: '常见问题',
    navOem: '定制代工',
    supplierEyebrow: '已确认经营主体与制造档案',
    supplierTitle: '供应商企业与工厂核验信息',
    supplierSubtitle: '以下企业法定名称、成立年份、工厂地址及质检概况全部源自商户已确认事实台账，绝不展示未经证实的声明。',
    supplierCoreSectionTitle: '已确认工商与工厂基础事实',
    supplierLegalNameLabel: '法定企业名称',
    supplierEstablishedYearLabel: '成立年份',
    supplierFactoryAddressLabel: '工厂实际地址',
    supplierVerificationLabel: '主体核验状态',
    supplierQcOverviewLabel: '出货质检概况',
    supplierDefaultVerificationBadge: '企业主体档案已确认',
    supplierContactsTitle: '已确认外贸与工程对接人',
    supplierContactRoleLabel: '职务',
    supplierContactEmailLabel: '商务邮箱',
    supplierContactPhoneLabel: '直线电话',
    verificationTiers: {
      verified_manufacturer: '已核验源头生产型工厂',
      verified_trading_entity: '已核验外贸进出口主体',
      audit_on_file: '实地验厂档案已备案',
    },
    factoryEyebrow: '已确认制造产线与品控实力',
    factoryTitle: '生产产线、四段式质检流程与检测设备清单',
    factorySubtitle: '厂房指标、关键工序巡检节点与实验室检测仪器均来自已确认制造档案。',
    factoryMetricsTitle: '已确认核心制造指标',
    factoryLinesTitle: '已确认主力生产产线',
    factoryQcSectionTitle: '四段式全流程可追溯质检标准',
    factoryEquipmentCaption: '已确认生产与实验室检测设备清单',
    factoryEquipColName: '设备名称',
    factoryEquipColModel: '型号与规格',
    factoryEquipColQty: '配置数量',
    factoryEquipColPurpose: '检测与工艺用途',
    qcStages: {
      iqc: {
        title: '来料检验',
        description: '核心元器件、外壳结构件与原材料入库前按批次抽样核对电气参数、尺寸公差及环保材质证明。',
      },
      ipqc: {
        title: '制程巡检',
        description: '装配焊接与半成品工位执行首件签认与定时巡检，实时记录工序异常并立即隔离待复检批次。',
      },
      aging_test: {
        title: '老化与可靠性测试',
        description: '整机在额定负载工位完成满载通电老化、耐压绝缘及核心性能参数稳定性核验。',
      },
      oqc: {
        title: '出厂终检',
        description: '封箱出货前逐批核对箱唛标识、配件清单、包装跌落强度及抽检放行台账。',
      },
    },
    certificatesEyebrow: '已确认合规资质台账',
    certificatesTitle: '有效产品认证与质量管理体系证书',
    certificatesSubtitle: '本页面仅公示经核实且处于有效期内的认证记录，过期证书自动下架撤除。',
    certificatesPolicyNote: '严格区分整机产品安全认证与元器件级认可范围，绝不混标或超范围展示。',
    certificatesTableCaption: '已确认有效认证证书矩阵',
    certColName: '认证名称',
    certColNo: '证书编号',
    certColIssuer: '发证机构',
    certColValidUntil: '有效期至',
    certColScope: '覆盖范围说明',
    certColDocument: '核验文件',
    certDownloadLabel: '下载证书文件',
    certOnFileLabel: '档案已备案核实',
    certScopes: {
      whole_unit_listed: '整机产品认证',
      component_recognized: '元器件级认证',
      management_system: '质量管理体系',
    },
    resourcesEyebrow: '已确认工程技术文档库',
    resourcesTitle: '技术资料与产品目录下载中心',
    resourcesSubtitle: '提供经商户确认的配光曲线、尺寸结构图、产品规格书与安装维护手册下载。',
    resourcesTableCaption: '已确认可下载技术资料清单',
    resColTitle: '资料名称',
    resColFormat: '文件格式',
    resColCategory: '资料分类',
    resColSize: '文件大小',
    resColAction: '下载操作',
    resDownloadCta: '下载资料',
    resDefaultCategory: '技术规格文档',
    faqEyebrow: '已确认买家常见问答',
    faqTitle: '常见问题解答',
    faqSubtitle: '围绕起订量、交货周期、包装规范与目标市场认证的已确认答复。',
    oemEyebrow: '定制研发与柔性代工方案',
    oemEditTitle: '定制工程与代工需求提交',
    oemReviewTitle: '复核定制工程需求信息',
    oemSentTitle: '定制工程需求电子受理回执',
    oemSubtitle: '支持结构开模、光学电气参数定制与品牌包装代工，通过填写、复核、回执三步完成精准对接。',
    oemProcessTitle: '定制研发与批量投产标准流程',
    oemCapabilitiesTitle: '已确认定制工程能力指标',
    oemStepNavLabel: '定制需求提交步骤',
    oemStep1Label: '1. 填写定制需求',
    oemStep2Label: '2. 复核定制信息',
    oemStep3Label: '3. 提交确认回执',
    oemStepPrefix: '阶段',
    oemStages: {
      requirement_evaluation: {
        title: '工程可行性与技术规格评审',
        description: '由结构、光学与电子工程师联合核对定制参数、模具公差及目标市场法规要求，出具可制造性评估结论。',
      },
      prototype_validation: {
        title: '工程打样与封样签认',
        description: '制作功能手板与工程样机，完成温升、安规及实测指标核验，经买家确认后签署封样标准件。',
      },
      pilot_trial_run: {
        title: '小批试产与产线工艺定型',
        description: '执行小批量试产验证装配治具、在线检测工位与包装跌落强度，锁定标准作业指导书。',
      },
      mass_production_qc: {
        title: '批量投产与出货批次质检放行',
        description: '严格对照锁定封样执行批量生产与全流程批次追溯，随货出具出厂检验报告。',
      },
    },
    oemFormHeading: '定制工程需求登记表',
    oemRequiredHint: '标有 * 的项目为必填项，便于工程团队准确评估模具与产线排期。',
    oemContactNameLabel: '联系人姓名 *',
    oemContactNameError: '请填写联系人姓名。',
    oemBusinessEmailLabel: '商务联系邮箱 *',
    oemBusinessEmailHint: '系统将向该邮箱发送脱敏受理回执与工程师评估答复。',
    oemBusinessEmailError: '请输入格式有效的商务电子邮箱（例如 buyer@company.example）。',
    oemCompanyNameLabel: '采购企业名称（选填）',
    oemTargetMarketLabel: '目标销售市场与法规区域（选填）',
    oemEstimatedQtyLabel: '预计采购数量 *',
    oemEstimatedQtyError: '请填写首单或年度预计采购数量。',
    oemCustomSpecsLabel: '定制规格参数与开模要求 *',
    oemCustomSpecsHint: '请填写至少 10 个字符，说明尺寸、功率或容量、材质工艺及目标认证要求。',
    oemCustomSpecsError: '请填写至少 10 个字符的定制技术规格与工程要求说明。',
    oemDrawingNotesLabel: '图纸版本与包装备注（选填）',
    oemValidationBannerTitle: '需求尚未进入复核，请按提示完善以下标注字段（您填写的草稿内容已完整保留）：',
    oemProceedReviewCta: '下一步：复核定制信息',
    oemReviewIntro: '请仔细核对以下定制需求明细，确认无误后正式提交至工程评估队列。',
    oemRetryBannerTitle: '提交暂未成功，您填写的全部草稿信息已原样保留，可直接重试提交：',
    oemDefaultRetryMessage: '当前网络或受理服务响应超时，草稿数据未丢失，请点击下方按钮重试。',
    oemConfirmSubmitCta: '确认无误并提交定制需求',
    oemRetrySubmitCta: '重新提交定制需求',
    oemBackToEditCta: '返回修改需求内容',
    oemReceiptBadge: '需求已受理',
    oemReceiptStatusPrefix: '您的定制工程需求已成功登记，脱敏受理回执编号为',
    oemReceiptCodeLabel: '脱敏受理回执编号',
    oemReceiptSubmittedAtLabel: '登记受理时间',
    oemReceiptDefaultSubmittedAt: '已载入工程评估队列（UTC）',
    oemReturnHomeCta: '返回站点首页',
    oemNewRequestCta: '发起新的定制需求',
  },
  'zh-TW': {
    navSupplier: '供應商檔案',
    navFactory: '工廠與品管',
    navCertificates: '資質認證',
    navResources: '技術資料',
    navFaq: '常見問題',
    navOem: '客製代工',
    supplierEyebrow: '已查核經營主體與製造檔案',
    supplierTitle: '供應商企業與工廠查核資訊',
    supplierSubtitle: '以下公司法定名稱、創立年份、工廠實際地址與品檢概況全數源自商戶已確認事實帳本，絕不顯示未經查實之宣稱。',
    supplierCoreSectionTitle: '已確認商業登記與工廠基礎事實',
    supplierLegalNameLabel: '公司法定名稱',
    supplierEstablishedYearLabel: '創立年份',
    supplierFactoryAddressLabel: '工廠實際地址',
    supplierVerificationLabel: '主體查核狀態',
    supplierQcOverviewLabel: '出貨品檢概況',
    supplierDefaultVerificationBadge: '企業主體檔案已確認',
    supplierContactsTitle: '已確認外貿與工程窗口',
    supplierContactRoleLabel: '職務',
    supplierContactEmailLabel: '商務電子郵件信箱',
    supplierContactPhoneLabel: '專線聯絡電話',
    verificationTiers: {
      verified_manufacturer: '已查核源頭製造型工廠',
      verified_trading_entity: '已查核外貿進出口主體',
      audit_on_file: '實地稽核檔案已備查',
    },
    factoryEyebrow: '已確認製造產線與品管實力',
    factoryTitle: '生產產線、四段式品檢流程與量測設備清單',
    factorySubtitle: '廠房指標、關鍵製程巡檢節點與實驗室量測儀器皆源自已確認製造檔案。',
    factoryMetricsTitle: '已確認核心製造指標',
    factoryLinesTitle: '已確認主力生產產線',
    factoryQcSectionTitle: '四段式全流程可追溯品檢規範',
    factoryEquipmentCaption: '已確認生產與實驗室量測設備清單',
    factoryEquipColName: '設備名稱',
    factoryEquipColModel: '型號與規格',
    factoryEquipColQty: '配置數量',
    factoryEquipColPurpose: '量測與製程用途',
    qcStages: {
      iqc: {
        title: '進料檢驗',
        description: '關鍵零組件、機構外殼與原物料入庫前依批次抽樣比對電氣參數、尺寸公差及環保材質證明。',
      },
      ipqc: {
        title: '製程巡檢',
        description: '組裝焊接與半成品工站執行首件簽認與定時巡檢，即時登錄製程異常並立即隔離待複檢批次。',
      },
      aging_test: {
        title: '老化與可靠度測試',
        description: '整機於額定負載工站完成滿載通電老化、耐壓絕緣及核心性能參數穩定度查核。',
      },
      oqc: {
        title: '出廠終檢',
        description: '封箱出貨前逐批核對外箱麥頭、配件清單、落下包裝強度及抽檢放行紀錄。',
      },
    },
    certificatesEyebrow: '已確認合規資質帳本',
    certificatesTitle: '有效產品認證與品質管理系統證書',
    certificatesSubtitle: '本專頁僅揭露經查核且處於有效期限內之認證紀錄，逾期證書自動撤除下架。',
    certificatesPolicyNote: '嚴格區分整機產品安規認證與零組件級認可適用範圍，絕不混標或逾越範圍揭露。',
    certificatesTableCaption: '已確認有效認證證書矩陣',
    certColName: '認證名稱',
    certColNo: '證書編號',
    certColIssuer: '發證機構',
    certColValidUntil: '有效期限',
    certColScope: '適用範圍敘述',
    certColDocument: '查核檔案',
    certDownloadLabel: '下載證書檔案',
    certOnFileLabel: '檔案已備查核實',
    certScopes: {
      whole_unit_listed: '整機產品認證',
      component_recognized: '零組件級認證',
      management_system: '品質管理系統',
    },
    resourcesEyebrow: '已確認工程技術文件庫',
    resourcesTitle: '技術資料與產品型錄下載中心',
    resourcesSubtitle: '提供經商戶確認之配光曲線、機構尺寸圖、產品規格書與安裝保養手冊下載。',
    resourcesTableCaption: '已確認可下載技術資料清單',
    resColTitle: '資料名稱',
    resColFormat: '檔案格式',
    resColCategory: '資料類別',
    resColSize: '檔案大小',
    resColAction: '下載操作',
    resDownloadCta: '下載檔案',
    resDefaultCategory: '技術規格文件',
    faqEyebrow: '已確認買家常見問答',
    faqTitle: '常見問題解答',
    faqSubtitle: '針對最低起訂量、交貨週期、包裝規範與目標市場法規之已確認回覆。',
    oemEyebrow: '客製研發與彈性代工方案',
    oemEditTitle: '客製工程與代工需求送出',
    oemReviewTitle: '複核客製工程需求資訊',
    oemSentTitle: '客製工程需求電子受理回執',
    oemSubtitle: '支援機構開模、光學電氣參數客製與品牌包裝代工，透過填寫、複核、回執三步驟完成精準對接。',
    oemProcessTitle: '客製研發與批量投產標準流程',
    oemCapabilitiesTitle: '已確認客製工程能力指標',
    oemStepNavLabel: '客製需求送出步驟',
    oemStep1Label: '1. 填寫客製需求',
    oemStep2Label: '2. 複核客製資訊',
    oemStep3Label: '3. 提交確認回執',
    oemStepPrefix: '階段',
    oemStages: {
      requirement_evaluation: {
        title: '工程可行性與技術規格評審',
        description: '由機構、光學與電子工程師聯合比對客製參數、模具公差及目標市場法規要求，出具可製造性評估結論。',
      },
      prototype_validation: {
        title: '工程打樣與封樣簽認',
        description: '製作功能手板與工程樣機，完成溫升、安規及實測指標查核，經買家確認後簽署封樣標準件。',
      },
      pilot_trial_run: {
        title: '小批試產與產線製程定型',
        description: '執行小批量試產驗證組裝治具、線上量測工站與落下包裝強度，鎖定標準作業指導書。',
      },
      mass_production_qc: {
        title: '批量投產與出貨批次品檢放行',
        description: '嚴格依循鎖定封樣執行批量生產與全流程批次追溯，隨貨出具出廠檢驗報告。',
      },
    },
    oemFormHeading: '客製工程需求登錄表',
    oemRequiredHint: '標示 * 之欄位為必要項目，俾利工程單位精準評估模具與產線排程。',
    oemContactNameLabel: '聯絡窗口姓名 *',
    oemContactNameError: '請填寫聯絡窗口姓名。',
    oemBusinessEmailLabel: '商務聯絡電子郵件信箱 *',
    oemBusinessEmailHint: '系統將寄送遮罩保護受理回執與工程師評估回覆至此信箱。',
    oemBusinessEmailError: '請輸入格式有效之商務電子郵件信箱（例如 buyer@company.example）。',
    oemCompanyNameLabel: '採購公司名稱（選填）',
    oemTargetMarketLabel: '目標銷售市場與法規區域（選填）',
    oemEstimatedQtyLabel: '預計採購數量 *',
    oemEstimatedQtyError: '請填寫首批或年度預計採購數量。',
    oemCustomSpecsLabel: '客製規格參數與開模要求 *',
    oemCustomSpecsHint: '請填寫不得少於 10 個字元，載明尺寸、功率或容量、材質塗裝及目標認證要求。',
    oemCustomSpecsError: '請填寫不得少於 10 個字元之客製技術規格與工程要求敘述。',
    oemDrawingNotesLabel: '圖檔版本與包裝備註（選填）',
    oemValidationBannerTitle: '需求尚未進入複核，請依提示修正標示欄位（您填寫之草稿內容皆已完整保留）：',
    oemProceedReviewCta: '下一步：複核客製資訊',
    oemReviewIntro: '請仔細核對下列客製需求明細，確認無誤後正式送出至工程評估佇列。',
    oemRetryBannerTitle: '送出暫未完成，您原先填寫之全部草稿資訊皆已原樣保留，可直接重新送出：',
    oemDefaultRetryMessage: '目前網路或受理服務連線逾時，草稿資料未遺失，請點擊下方按鈕重新送出。',
    oemConfirmSubmitCta: '確認無誤並送出客製需求',
    oemRetrySubmitCta: '重新送出客製需求',
    oemBackToEditCta: '返回修改需求內容',
    oemReceiptBadge: '需求已立案',
    oemReceiptStatusPrefix: '您的客製工程需求已完成立案登錄，遮罩保護回執代碼為',
    oemReceiptCodeLabel: '遮罩保護回執代碼',
    oemReceiptSubmittedAtLabel: '立案登錄時刻',
    oemReceiptDefaultSubmittedAt: '已排入工程評估佇列（UTC）',
    oemReturnHomeCta: '返回主頁',
    oemNewRequestCta: '另行發起新客製需求',
  },
  ar: {
    navSupplier: 'ملف المورد',
    navFactory: 'المصنع والجودة',
    navCertificates: 'الشهادات',
    navResources: 'الملفات التقنية',
    navFaq: 'الأسئلة الشائعة',
    navOem: 'التصنيع المخصص',
    supplierEyebrow: 'ملف الكيان التجاري الموثق',
    supplierTitle: 'الملف القانوني والتصنيعي للمورد',
    supplierSubtitle: 'تُعرض جميع بيانات التسجيل القانوني وعنوان المصنع ونظرة الجودة حصراً من الحقائق المؤكدة.',
    supplierCoreSectionTitle: 'الحقائق القانونية والمصنعية المؤكدة',
    supplierLegalNameLabel: 'الاسم القانوني المسجل',
    supplierEstablishedYearLabel: 'سنة التأسيس',
    supplierFactoryAddressLabel: 'عنوان المصنع المؤكد',
    supplierVerificationLabel: 'حالة التحقق',
    supplierQcOverviewLabel: 'ملخص مراقبة الجودة',
    supplierDefaultVerificationBadge: 'سجل شركة موثق',
    supplierContactsTitle: 'جهات اتصال التصدير والهندسة الموثقة',
    supplierContactRoleLabel: 'المسمى الوظيفي',
    supplierContactEmailLabel: 'البريد الإلكتروني للعمل',
    supplierContactPhoneLabel: 'الهاتف المباشر',
    verificationTiers: {
      verified_manufacturer: 'مصنّع مباشر موثق',
      verified_trading_entity: 'كيان تصدير تجاري موثق',
      audit_on_file: 'سجل تدقيق ميداني محفوظ',
    },
    factoryEyebrow: 'عمليات التصنيع المؤكدة',
    factoryTitle: 'خطوط الإنتاج وسير فحص الجودة ومعدات الاختبار',
    factorySubtitle: 'بيانات الطاقة الإنتاجية ونقاط التفتيش وأجهزة المختبر مستمدة من سجلات المصنع المؤكدة.',
    factoryMetricsTitle: 'مؤشرات التصنيع المؤكدة',
    factoryLinesTitle: 'خطوط الإنتاج المؤكدة',
    factoryQcSectionTitle: 'مراحل فحص الجودة الأربع القابلة للتتبع',
    factoryEquipmentCaption: 'قائمة معدات الإنتاج والاختبار المؤكدة',
    factoryEquipColName: 'اسم المعدة',
    factoryEquipColModel: 'الطراز / المواصفات',
    factoryEquipColQty: 'العدد',
    factoryEquipColPurpose: 'الغرض الهندسي',
    qcStages: {
      iqc: {
        title: 'فحص المواد الواردة',
        description: 'فحص عينات المكونات والمواد الخام للتحقق من التفاوتات الكهربائية والأبعاد قبل التخزين.',
      },
      ipqc: {
        title: 'الفحص الدوري أثناء التصنيع',
        description: 'اعتماد القطعة الأولى وإجراء جولات فحص منتظمة على محطات التجميع واللحام وعزل أي خلل فوراً.',
      },
      aging_test: {
        title: 'اختبار التقادم والموثوقية بالحمل الكامل',
        description: 'تشغيل المنتجات بالحمل المقنن وفحص العزل الكهربائي والاستقرار الحراري قبل التعبئة.',
      },
      oqc: {
        title: 'التدقيق النهائي قبل الشحن',
        description: 'مراجعة علامات الصناديق وقوائم الملحقات واختبار سقوط العبوات وسجلات الإفراج النهائية.',
      },
    },
    certificatesEyebrow: 'سجل الامتثال الموثق',
    certificatesTitle: 'شهادات المنتجات وأنظمة الجودة السارية',
    certificatesSubtitle: 'تُنشر فقط الشهادات المؤكدة والسارية المفعول، وتُسحب الشهادات المنتهية تلقائياً.',
    certificatesPolicyNote: 'يُميَّز بدقة بين شهادات المنتج الكامل وشهادات المكونات الفرعية.',
    certificatesTableCaption: 'مصفوفة الشهادات السارية المؤكدة',
    certColName: 'اسم الشهادة',
    certColNo: 'رقم الشهادة',
    certColIssuer: 'جهة الإصدار',
    certColValidUntil: 'صالحة حتى',
    certColScope: 'نطاق التغطية',
    certColDocument: 'ملف التحقق',
    certDownloadLabel: 'تنزيل الملف',
    certOnFileLabel: 'سجل موثق محفوظ',
    certScopes: {
      whole_unit_listed: 'شهادة منتج كامل',
      component_recognized: 'شهادة مكون فرعي',
      management_system: 'نظام إدارة الجودة',
    },
    resourcesEyebrow: 'مكتبة الوثائق الهندسية المؤكدة',
    resourcesTitle: 'مركز التنزيلات التقنية والمواصفات',
    resourcesSubtitle: 'تنزيل ملفات القياس الضوئي والرسومات الهندسية والكتالوجات المعتمدة.',
    resourcesTableCaption: 'قائمة الملفات التقنية المؤكدة',
    resColTitle: 'عنوان الوثيقة',
    resColFormat: 'الصيغة',
    resColCategory: 'الفئة',
    resColSize: 'الحجم',
    resColAction: 'التنزيل',
    resDownloadCta: 'تنزيل الملف',
    resDefaultCategory: 'مواصفات تقنية',
    faqEyebrow: 'الأسئلة المؤكدة للمشترين',
    faqTitle: 'الأسئلة الشائعة',
    faqSubtitle: 'إجابات موثقة حول الحد الأدنى للطلب ومدة التوريد والتعبئة والامتثال.',
    oemEyebrow: 'التصنيع الهندسي المخصص',
    oemEditTitle: 'طلب هندسة وتصنيع مخصص',
    oemReviewTitle: 'مراجعة مواصفات التصنيع المخصص',
    oemSentTitle: 'إيصال استلام طلب التصنيع المخصص',
    oemSubtitle: 'أرسل متطلبات التخصيص عبر ثلاث خطوات تشمل إدخال المواصفات والمراجعة وإيصال الاستلام.',
    oemProcessTitle: 'سير تطوير النماذج والإنتاج الكمي',
    oemCapabilitiesTitle: 'قدرات التخصيص المؤكدة',
    oemStepNavLabel: 'خطوات تقديم طلب التخصيص',
    oemStep1Label: '1. إدخال المتطلبات',
    oemStep2Label: '2. مراجعة البيانات',
    oemStep3Label: '3. إيصال التأكيد',
    oemStepPrefix: 'المرحلة',
    oemStages: {
      requirement_evaluation: {
        title: 'مراجعة الجدوى الهندسية والمواصفات',
        description: 'تقييم الأبعاد والمعايير الكهربائية ومتطلبات الامتثال لإصدار تقرير قابلية التصنيع.',
      },
      prototype_validation: {
        title: 'بناء النموذج الأولي واعتماد العينة المرجعية',
        description: 'تصنيع نموذج وظيفي للتحقق من الأداء والحرارة والسلامة قبل اعتماد العينة القياسية.',
      },
      pilot_trial_run: {
        title: 'التشغيل التجريبي وتأهيل خط الإنتاج',
        description: 'تنفيذ دفعة تجريبية للتحقق من قوالب التجميع ومحطات الاختبار ومتانة التغليف.',
      },
      mass_production_qc: {
        title: 'الإنتاج الكمي وفحص الجودة قبل الشحن',
        description: 'تشغيل الإنتاج الكمي وفق العينة المعتمدة مع تتبع الدفعات وتقارير الفحص النهائي.',
      },
    },
    oemFormHeading: 'نموذج متطلبات المشروع المخصص',
    oemRequiredHint: 'الحقول المسبوقة بعلامة * مطلوبة لإعداد تقييم هندسي دقيق.',
    oemContactNameLabel: 'اسم جهة الاتصال *',
    oemContactNameError: 'يرجى إدخال اسم جهة الاتصال.',
    oemBusinessEmailLabel: 'البريد الإلكتروني للعمل *',
    oemBusinessEmailHint: 'سيُرسل رمز الإيصال المحمي ورد الفريق الهندسي إلى هذا العنوان.',
    oemBusinessEmailError: 'يرجى إدخال عنوان بريد إلكتروني صالح للعمل.',
    oemCompanyNameLabel: 'اسم الشركة (اختياري)',
    oemTargetMarketLabel: 'السوق المستهدف ومنطقة الامتثال (اختياري)',
    oemEstimatedQtyLabel: 'الكمية التقديرية للطلب *',
    oemEstimatedQtyError: 'يرجى إدخال الكمية التقديرية للطلب.',
    oemCustomSpecsLabel: 'المواصفات التقنية المخصصة ومتطلبات القوالب *',
    oemCustomSpecsHint: 'أدخل 10 أحرف على الأقل توضح الأبعاد والمواد والشهادات المطلوبة.',
    oemCustomSpecsError: 'يرجى إدخال 10 أحرف على الأقل لوصف المتطلبات التقنية.',
    oemDrawingNotesLabel: 'ملاحظات الرسومات والتغليف (اختياري)',
    oemValidationBannerTitle: 'يرجى مراجعة الحقول الموضحة أدناه (تم الاحتفاظ بمسودتك بالكامل):',
    oemProceedReviewCta: 'المتابعة لمراجعة المواصفات',
    oemReviewIntro: 'يرجى مراجعة تفاصيل المشروع المخصص أدناه قبل الإرسال النهائي.',
    oemRetryBannerTitle: 'تعذر الإرسال مؤقتاً — تم الاحتفاظ بجميع بيانات المسودة لإعادة المحاولة:',
    oemDefaultRetryMessage: 'تعذر الاتصال بخدمة الاستلام حالياً. مسودتك محفوظة ويمكنك إعادة الإرسال فوراً.',
    oemConfirmSubmitCta: 'تأكيد وإرسال الطلب المخصص',
    oemRetrySubmitCta: 'إعادة إرسال الطلب المخصص',
    oemBackToEditCta: 'العودة لتعديل المواصفات',
    oemReceiptBadge: 'تم تسجيل الطلب',
    oemReceiptStatusPrefix: 'تم تسجيل طلب الهندسة المخصصة برمز الإيصال المحمي',
    oemReceiptCodeLabel: 'رمز الإيصال المحمي',
    oemReceiptSubmittedAtLabel: 'وقت التسجيل',
    oemReceiptDefaultSubmittedAt: 'مسجل في قائمة التقييم الهندسي (UTC)',
    oemReturnHomeCta: 'العودة إلى الرئيسية',
    oemNewRequestCta: 'بدء طلب تخصيص جديد',
  },
}

const DISALLOWED_API_PATH_RE = /(?:^|https?:\/\/[^/]+)\/_api(?:\/|$|\?|#)|^_api(?:\/|$|\?|#)/i
const BASIC_EMAIL_RE = /^[^\s@<>'"]+@[^\s@<>'"]+\.[^\s@<>'"]+$/
const ANY_UUID_GLOBAL_RE = /\s*\(?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\)?/gi
const ANY_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const PREMASKED_OEM_CODE_RE = /^OEM-[A-F0-9]{4}-[A-F0-9]{4}$/

// 组件专属样式：严格采用 Tokens v2 CSS 变量（零硬编码十六进制色值、零 100vw、min-h-11 >=44px 触控高度、响应式语义表格与 prefers-reduced-motion 降级）。
const REAL_DATA_EXTRA_CSS = [
  '/* buyer-pages-real-data-css-start */',
  '.min-h-11 {',
  '  min-block-size: var(--bt-target-min, 44px);',
  '}',
  '.bt-realdata-root {',
  '  display: grid;',
  '  gap: 1.5rem;',
  '  min-inline-size: 0;',
  '  max-inline-size: 100%;',
  '  container: buyer-realdata / inline-size;',
  '}',
  '.bt-realdata-root :is(h1, h2, h3) {',
  '  text-wrap: balance;',
  '}',
  '.bt-realdata-card {',
  '  min-inline-size: 0;',
  '  max-inline-size: 100%;',
  '  overflow-wrap: anywhere;',
  '}',
  '.bt-realdata-table-region {',
  '  overflow-x: auto;',
  '  inline-size: 100%;',
  '  max-inline-size: 100%;',
  '  border: 1px solid var(--bt-border);',
  '  border-radius: var(--bt-radius-md);',
  '  background: var(--bt-bg);',
  '  container-type: inline-size;',
  '}',
  '.bt-realdata-table-region:focus-visible {',
  '  outline: 2px solid var(--bt-primary);',
  '  outline-offset: 2px;',
  '}',
  '.bt-realdata-table-region caption {',
  '  text-align: start;',
  '  font-weight: 700;',
  '  padding-block: 0.75rem;',
  '  padding-inline: 1rem;',
  '  color: var(--bt-text);',
  '  background: var(--bt-surface);',
  '  border-block-end: 1px solid var(--bt-border);',
  '}',
  '.bt-realdata-table-region thead th {',
  '  position: sticky;',
  '  inset-block-start: 0;',
  '  z-index: 1;',
  '  background: var(--bt-surface-alt);',
  '}',
  '.bt-realdata-table-region tbody th {',
  '  font-weight: 600;',
  '  background: var(--bt-bg);',
  '}',
  '.bt-realdata-stage-list {',
  '  list-style: none;',
  '  display: grid;',
  '  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));',
  '  gap: 1rem;',
  '  margin: 0;',
  '  padding: 0;',
  '}',
  '.bt-realdata-field-error {',
  '  margin: 0;',
  '  font-size: 0.85rem;',
  '  font-weight: 600;',
  '  color: var(--bt-danger);',
  '}',
  '.bt-realdata-root :is(input, select, textarea) {',
  '  font: inherit;',
  '  font-size: max(1rem, 1em);',
  '  min-block-size: var(--bt-target-min, 44px);',
  '}',
  '.bt-realdata-root :is(input, select, textarea)[aria-invalid="true"],',
  '.bt-realdata-root :is(input, select, textarea):user-invalid {',
  '  border-color: var(--bt-danger);',
  '  background: var(--bt-danger-bg);',
  '}',
  '@media (prefers-reduced-motion: reduce) {',
  '  .bt-realdata-root * {',
  '    transition: none !important;',
  '    animation: none !important;',
  '  }',
  '}',
  '/* buyer-pages-real-data-css-end */',
].join('\n')

function getLocaleCopy(locale: SiteLocale): RealDataLocaleCopy {
  if (locale === 'zh-CN' || locale === 'zh-TW' || locale === 'ar') {
    return REAL_DATA_COPY[locale]
  }
  return REAL_DATA_COPY.en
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

function decodeBasicHtmlEntities(raw: string): string {
  return raw
    .replace(/&#x2f;/gi, '/')
    .replace(/&#47;/g, '/')
    .replace(/&amp;/gi, '&')
}

function redactEmbeddedUuids(raw: string): string {
  return raw.replace(ANY_UUID_GLOBAL_RE, '').trim()
}

function resolveLocalizedText(value: LocalizedFactText | undefined, locale: SiteLocale, defaultLocale: SiteLocale = 'en'): string {
  if (value === undefined) return ''
  if (typeof value === 'string') return value.trim()
  const direct = value[locale]
  if (typeof direct === 'string' && direct.trim().length > 0) return direct.trim()
  const fallbackDefault = value[defaultLocale]
  if (typeof fallbackDefault === 'string' && fallbackDefault.trim().length > 0) return fallbackDefault.trim()
  const fallbackEn = value.en
  if (typeof fallbackEn === 'string' && fallbackEn.trim().length > 0) return fallbackEn.trim()
  for (const candidate of Object.values(value)) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim()
  }
  return ''
}

export function buildLocalizedRealDataRoute(baseRoute: string, locale: SiteLocale, defaultLocale: SiteLocale = 'en'): string {
  const normalizedBase = baseRoute.startsWith('/') ? baseRoute : `/${baseRoute}`
  const cleanBase = normalizedBase.length > 1 ? normalizedBase.replace(/\/+$/g, '') : '/'
  if (locale === defaultLocale) return cleanBase
  return cleanBase === '/' ? `/${locale}` : `/${locale}${cleanBase}`
}

export function routeToRealDataFilePath(routePath: string): string {
  const trimmed = routePath.replace(/^\/+|\/+$/g, '')
  return trimmed.length === 0 ? 'index.html' : `${trimmed}/index.html`
}

function sanitizePublicAnchorHref(rawHref: string | undefined, fallbackHref: string): string {
  const safeFallback = !fallbackHref || DISALLOWED_API_PATH_RE.test(fallbackHref.trim()) ? '/' : fallbackHref.trim()
  if (!rawHref || typeof rawHref !== 'string') return safeFallback
  const trimmed = decodeBasicHtmlEntities(rawHref).trim()
  if (!trimmed || trimmed.startsWith('//')) return safeFallback
  if (DISALLOWED_API_PATH_RE.test(trimmed)) return safeFallback
  if (/^(?:javascript|data|vbscript):/i.test(trimmed)) return safeFallback
  if (trimmed.startsWith('/') || (trimmed.startsWith('#') && trimmed.length > 1)) return trimmed
  if (/^(?:https?:\/\/|mailto:|tel:)/i.test(trimmed)) return trimmed
  return safeFallback
}

function sanitizeOptionalDownloadHref(rawHref: string | undefined): string | null {
  if (!rawHref || typeof rawHref !== 'string') return null
  const trimmed = decodeBasicHtmlEntities(rawHref).trim()
  if (!trimmed || trimmed.startsWith('//')) return null
  if (DISALLOWED_API_PATH_RE.test(trimmed)) return null
  if (/^(?:javascript|data|vbscript):/i.test(trimmed)) return null
  if (trimmed.startsWith('/') || /^https?:\/\//i.test(trimmed)) return trimmed
  return null
}

function sanitizeOemFormAction(rawAction: string | undefined): string {
  if (!rawAction || typeof rawAction !== 'string') return '/_api/inquiry'
  const trimmed = rawAction.trim()
  if (!trimmed || trimmed.startsWith('//') || /^(?:javascript|data|vbscript|https?:):/i.test(trimmed)) {
    return '/_api/inquiry'
  }
  return trimmed.startsWith('/') ? trimmed : '/_api/inquiry'
}

/**
 * 全页扫描所有 `<a href="...">` 标签，返回任何违规指向 `/_api/*` 的链接集合（用于死链硬断言）。
 */
export function scanDisallowedApiAnchorsInRealDataHtml(html: string): readonly string[] {
  const anchorTags = html.match(/<a\b[^>]*>/gi) ?? []
  const offending: string[] = []
  for (const tag of anchorTags) {
    const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
    const rawHref = match?.[1] ?? match?.[2] ?? match?.[3] ?? ''
    const decoded = decodeBasicHtmlEntities(rawHref).trim()
    if (DISALLOWED_API_PATH_RE.test(decoded)) {
      offending.push(rawHref)
    }
  }
  return offending
}

/**
 * 将 36 位原始 UUID 或任意提交标识确定性脱敏为 `OEM-XXXX-XXXX` 短码，绝不暴露原始 UUID 或其分段。
 */
export function maskBuyerOemReceiptCode(rawReceiptOrUuid: string | undefined): string {
  const trimmed = typeof rawReceiptOrUuid === 'string' ? rawReceiptOrUuid.trim() : ''
  if (!trimmed) return 'OEM-0000-0000'
  if (/[<>'"&@]/.test(trimmed) || /(?<!\d)\d{13,19}(?!\d)/.test(trimmed)) {
    return 'OEM-0000-0000'
  }
  if (PREMASKED_OEM_CODE_RE.test(trimmed) && !ANY_UUID_TEST_RE.test(trimmed)) {
    return trimmed.toUpperCase()
  }

  const normalized = trimmed.toLowerCase()
  const rawSegments = normalized.split(/[^a-z0-9]+/).filter((seg) => seg.length >= 4)
  const digest = createHash('sha256').update(`buyer-oem-receipt-mask:v1:${normalized}`, 'utf8').digest('hex').toUpperCase()

  for (let offset = 0; offset <= 48; offset += 8) {
    const partA = digest.slice(offset, offset + 4)
    const partB = digest.slice(offset + 4, offset + 8)
    const candidate = `${partA}-${partB}`.toLowerCase()
    const collides = rawSegments.some((seg) => candidate.includes(seg) || seg.includes(partA.toLowerCase()) || seg.includes(partB.toLowerCase()))
    if (!collides) {
      return `OEM-${partA}-${partB}`
    }
  }

  return `OEM-${digest.slice(0, 4)}-${digest.slice(4, 8)}`
}

function normalizeDraftValues(draft?: BuyerOemDraftValues): Required<BuyerOemDraftValues> {
  return {
    contactName: typeof draft?.contactName === 'string' ? draft.contactName : '',
    businessEmail: typeof draft?.businessEmail === 'string' ? draft.businessEmail : '',
    companyName: typeof draft?.companyName === 'string' ? draft.companyName : '',
    targetMarket: typeof draft?.targetMarket === 'string' ? draft.targetMarket : '',
    estimatedQuantity: typeof draft?.estimatedQuantity === 'string' ? draft.estimatedQuantity : '',
    customSpecsSummary: typeof draft?.customSpecsSummary === 'string' ? draft.customSpecsSummary : '',
    drawingNotes: typeof draft?.drawingNotes === 'string' ? draft.drawingNotes : '',
  }
}

function validateOemDraft(draft: Required<BuyerOemDraftValues>, locale: SiteLocale): Readonly<Partial<Record<BuyerOemFieldKey, string>>> {
  const copy = getLocaleCopy(locale)
  const errors: Partial<Record<BuyerOemFieldKey, string>> = {}
  if (draft.contactName.trim().length === 0) {
    errors.contactName = copy.oemContactNameError
  }
  const email = draft.businessEmail.trim()
  if (email.length === 0 || email.length > 320 || !BASIC_EMAIL_RE.test(email)) {
    errors.businessEmail = copy.oemBusinessEmailError
  }
  if (draft.estimatedQuantity.trim().length === 0) {
    errors.estimatedQuantity = copy.oemEstimatedQtyError
  }
  if (draft.customSpecsSummary.trim().length < 10) {
    errors.customSpecsSummary = copy.oemCustomSpecsError
  }
  return errors
}

export function createInitialBuyerOemFlowState(initialDraft?: BuyerOemDraftValues): BuyerOemFlowMachineState {
  return {
    step: 'edit',
    draft: normalizeDraftValues(initialDraft),
    fieldErrors: {},
    submissionError: null,
    retryCount: 0,
    maskedReceiptCode: null,
    submittedAtLabel: null,
  }
}

export function transitionBuyerOemFlowState(state: BuyerOemFlowMachineState, action: BuyerOemFlowAction, locale: SiteLocale = 'en'): BuyerOemFlowMachineState {
  const copy = getLocaleCopy(locale)
  switch (action.type) {
    case 'UPDATE_DRAFT': {
      const nextDraft: Required<BuyerOemDraftValues> = {
        contactName: action.patch.contactName !== undefined ? action.patch.contactName : state.draft.contactName,
        businessEmail: action.patch.businessEmail !== undefined ? action.patch.businessEmail : state.draft.businessEmail,
        companyName: action.patch.companyName !== undefined ? action.patch.companyName : state.draft.companyName,
        targetMarket: action.patch.targetMarket !== undefined ? action.patch.targetMarket : state.draft.targetMarket,
        estimatedQuantity: action.patch.estimatedQuantity !== undefined ? action.patch.estimatedQuantity : state.draft.estimatedQuantity,
        customSpecsSummary: action.patch.customSpecsSummary !== undefined ? action.patch.customSpecsSummary : state.draft.customSpecsSummary,
        drawingNotes: action.patch.drawingNotes !== undefined ? action.patch.drawingNotes : state.draft.drawingNotes,
      }
      const nextErrors: Partial<Record<BuyerOemFieldKey, string>> = { ...state.fieldErrors }
      for (const key of Object.keys(action.patch) as BuyerOemFieldKey[]) {
        delete nextErrors[key]
      }
      return {
        ...state,
        draft: nextDraft,
        fieldErrors: nextErrors,
      }
    }
    case 'PROCEED_TO_REVIEW': {
      const errors = validateOemDraft(state.draft, locale)
      if (Object.keys(errors).length > 0) {
        return {
          ...state,
          step: 'edit',
          fieldErrors: errors,
        }
      }
      return {
        ...state,
        step: 'review',
        fieldErrors: {},
        submissionError: null,
      }
    }
    case 'BACK_TO_EDIT': {
      return {
        ...state,
        step: 'edit',
        submissionError: null,
      }
    }
    case 'SUBMIT_FAILURE': {
      const reason =
        typeof action.reason === 'string' && action.reason.trim().length > 0 ? redactEmbeddedUuids(action.reason.trim()) : copy.oemDefaultRetryMessage
      return {
        ...state,
        step: state.step === 'edit' ? 'edit' : 'review',
        submissionError: reason,
        retryCount: state.retryCount + 1,
      }
    }
    case 'SUBMIT_SUCCESS': {
      const masked = maskBuyerOemReceiptCode(action.receiptId)
      const submittedAt =
        typeof action.submittedAtLabel === 'string' && action.submittedAtLabel.trim().length > 0
          ? redactEmbeddedUuids(action.submittedAtLabel.trim())
          : copy.oemReceiptDefaultSubmittedAt
      return {
        ...state,
        step: 'sent',
        fieldErrors: {},
        submissionError: null,
        maskedReceiptCode: masked,
        submittedAtLabel: submittedAt,
      }
    }
    case 'RESET_NEW_INQUIRY': {
      return createInitialBuyerOemFlowState()
    }
  }
}

interface ValidatedSupplierFacts {
  readonly legalEntityName: LocalizedFactText
  readonly factoryAddress: LocalizedFactText
  readonly establishedYear?: string
  readonly verificationTier?: SupplierVerificationTier
  readonly verificationStatus?: LocalizedFactText
  readonly qcOverview?: LocalizedFactText
  readonly contacts: readonly BuyerSupplierContactFact[]
  readonly extraFacts: readonly BuyerConfirmedKeyValueFact[]
}

function extractConfirmedSupplierFacts(supplier: BuyerSupplierRealDataInput | undefined, defaultLocale: SiteLocale): ValidatedSupplierFacts | null {
  if (!supplier) return null
  if (supplier.legalEntityName?.confirmed !== true || supplier.factoryAddress?.confirmed !== true) {
    return null
  }
  const legalResolved = resolveLocalizedText(supplier.legalEntityName.value, defaultLocale, defaultLocale)
  const addrResolved = resolveLocalizedText(supplier.factoryAddress.value, defaultLocale, defaultLocale)
  if (!legalResolved || !addrResolved) return null

  const yearRaw = supplier.establishedYear?.confirmed === true ? String(supplier.establishedYear.value).trim() : ''
  const establishedYear = yearRaw.length > 0 ? yearRaw : undefined

  const verificationTier = supplier.verificationTier?.confirmed === true ? supplier.verificationTier.value : undefined
  const verificationStatus =
    supplier.verificationStatus?.confirmed === true && resolveLocalizedText(supplier.verificationStatus.value, defaultLocale, defaultLocale).length > 0
      ? supplier.verificationStatus.value
      : undefined
  const qcOverview =
    supplier.qcOverview?.confirmed === true && resolveLocalizedText(supplier.qcOverview.value, defaultLocale, defaultLocale).length > 0
      ? supplier.qcOverview.value
      : undefined

  const contacts = (supplier.contacts ?? []).filter((c) => c.confirmed === true && resolveLocalizedText(c.name, defaultLocale, defaultLocale).length > 0)
  const extraFacts = (supplier.extraFacts ?? []).filter(
    (f) =>
      f.confirmed === true &&
      resolveLocalizedText(f.label, defaultLocale, defaultLocale).length > 0 &&
      resolveLocalizedText(f.value, defaultLocale, defaultLocale).length > 0,
  )

  return {
    legalEntityName: supplier.legalEntityName.value,
    factoryAddress: supplier.factoryAddress.value,
    ...(establishedYear ? { establishedYear } : {}),
    ...(verificationTier ? { verificationTier } : {}),
    ...(verificationStatus ? { verificationStatus } : {}),
    ...(qcOverview ? { qcOverview } : {}),
    contacts,
    extraFacts,
  }
}

interface ValidatedFactoryFacts {
  readonly metrics: readonly BuyerConfirmedKeyValueFact[]
  readonly productionLines: readonly BuyerFactoryLineFact[]
  readonly qcStages: readonly BuyerQcStageFact[]
  readonly equipment: readonly BuyerFactoryEquipmentFact[]
}

function extractConfirmedFactoryFacts(factory: BuyerFactoryRealDataInput | undefined, defaultLocale: SiteLocale): ValidatedFactoryFacts | null {
  if (!factory) return null
  const metrics = (factory.metrics ?? []).filter(
    (m) =>
      m.confirmed === true &&
      resolveLocalizedText(m.label, defaultLocale, defaultLocale).length > 0 &&
      resolveLocalizedText(m.value, defaultLocale, defaultLocale).length > 0,
  )
  const productionLines = (factory.productionLines ?? []).filter(
    (line) => line.confirmed === true && resolveLocalizedText(line.name, defaultLocale, defaultLocale).length > 0,
  )
  const qcStages = (factory.qcStages ?? []).filter(
    (stage) =>
      stage.confirmed === true &&
      (stage.stageKey !== undefined ||
        (resolveLocalizedText(stage.title, defaultLocale, defaultLocale).length > 0 &&
          resolveLocalizedText(stage.description, defaultLocale, defaultLocale).length > 0)),
  )
  const equipment = (factory.equipment ?? []).filter(
    (eq) =>
      eq.confirmed === true &&
      resolveLocalizedText(eq.name, defaultLocale, defaultLocale).length > 0 &&
      resolveLocalizedText(eq.modelOrSpec, defaultLocale, defaultLocale).length > 0 &&
      resolveLocalizedText(eq.quantityLabel, defaultLocale, defaultLocale).length > 0,
  )

  if (metrics.length === 0 && productionLines.length === 0 && qcStages.length === 0 && equipment.length === 0) {
    return null
  }
  return { metrics, productionLines, qcStages, equipment }
}

function extractConfirmedCertificates(certificates: readonly BuyerCertificateFact[] | undefined, defaultLocale: SiteLocale): readonly BuyerCertificateFact[] {
  if (!certificates || certificates.length === 0) return []
  return certificates.filter(
    (cert) =>
      cert.confirmed === true &&
      cert.expired !== true &&
      resolveLocalizedText(cert.name, defaultLocale, defaultLocale).length > 0 &&
      cert.certificateNo.trim().length > 0 &&
      resolveLocalizedText(cert.issuer, defaultLocale, defaultLocale).length > 0 &&
      cert.validUntil.trim().length > 0,
  )
}

interface SanitizedResourceFact extends BuyerResourceFact {
  readonly safeHref: string
}

function extractConfirmedResources(resources: readonly BuyerResourceFact[] | undefined, defaultLocale: SiteLocale): readonly SanitizedResourceFact[] {
  if (!resources || resources.length === 0) return []
  const result: SanitizedResourceFact[] = []
  for (const item of resources) {
    if (item.confirmed !== true) continue
    if (resolveLocalizedText(item.title, defaultLocale, defaultLocale).length === 0) continue
    if (item.sizeLabel.trim().length === 0) continue
    const safeHref = sanitizeOptionalDownloadHref(item.href)
    if (!safeHref) continue
    result.push({ ...item, safeHref })
  }
  return result
}

function extractConfirmedFaqs(faqs: readonly BuyerFaqFact[] | undefined, defaultLocale: SiteLocale): readonly BuyerFaqFact[] {
  if (!faqs || faqs.length === 0) return []
  return faqs.filter(
    (faq) =>
      faq.confirmed === true &&
      resolveLocalizedText(faq.question, defaultLocale, defaultLocale).length > 0 &&
      resolveLocalizedText(faq.answer, defaultLocale, defaultLocale).length > 0,
  )
}

function isOemPageActive(oem: BuyerOemRealDataInput | undefined): oem is BuyerOemRealDataInput {
  if (!oem) return false
  if (oem.enabled === false) return false
  return true
}

interface PlannedRealDataPage {
  readonly slug: 'supplier' | 'factory' | 'certificates' | 'resources' | 'faq' | 'oem'
  readonly baseRoute: string
  readonly templatePageId: BuyerPageTemplateId
  readonly figmaNodeId: string
  readonly indexable: boolean
  readonly navLabelOf: (copy: RealDataLocaleCopy) => string
  readonly renderMain: (
    locale: SiteLocale,
    defaultLocale: SiteLocale,
    copy: RealDataLocaleCopy,
  ) => {
    readonly title: string
    readonly description: string
    readonly mainHtml: string
    readonly jsonLd?: unknown
  }
}

function renderSupplierMain(
  facts: ValidatedSupplierFacts,
  locale: SiteLocale,
  defaultLocale: SiteLocale,
  copy: RealDataLocaleCopy,
): { readonly title: string; readonly description: string; readonly mainHtml: string } {
  const legalName = resolveLocalizedText(facts.legalEntityName, locale, defaultLocale)
  const factoryAddr = resolveLocalizedText(facts.factoryAddress, locale, defaultLocale)
  const verificationText = facts.verificationTier
    ? copy.verificationTiers[facts.verificationTier]
    : facts.verificationStatus
      ? resolveLocalizedText(facts.verificationStatus, locale, defaultLocale)
      : copy.supplierDefaultVerificationBadge
  const qcText = facts.qcOverview ? resolveLocalizedText(facts.qcOverview, locale, defaultLocale) : ''

  const kvRows: string[] = [
    `<div class="bt-kv-row" data-confirmed-fact="legal-entity-name"><dt>${escapeHtml(copy.supplierLegalNameLabel)}</dt><dd>${escapeHtml(legalName)}</dd></div>`,
  ]
  if (facts.establishedYear) {
    kvRows.push(
      `<div class="bt-kv-row" data-confirmed-fact="established-year"><dt>${escapeHtml(copy.supplierEstablishedYearLabel)}</dt><dd class="bt-mono">${escapeHtml(facts.establishedYear)}</dd></div>`,
    )
  }
  kvRows.push(
    `<div class="bt-kv-row" data-confirmed-fact="factory-address"><dt>${escapeHtml(copy.supplierFactoryAddressLabel)}</dt><dd>${escapeHtml(factoryAddr)}</dd></div>`,
    `<div class="bt-kv-row" data-confirmed-fact="verification-status"><dt>${escapeHtml(copy.supplierVerificationLabel)}</dt><dd><span class="bt-badge bt-badge-success">${escapeHtml(verificationText)}</span></dd></div>`,
  )
  if (qcText) {
    kvRows.push(
      `<div class="bt-kv-row" data-confirmed-fact="qc-overview"><dt>${escapeHtml(copy.supplierQcOverviewLabel)}</dt><dd>${escapeHtml(qcText)}</dd></div>`,
    )
  }
  for (const extra of facts.extraFacts) {
    const label = resolveLocalizedText(extra.label, locale, defaultLocale)
    const value = resolveLocalizedText(extra.value, locale, defaultLocale)
    if (label && value) {
      kvRows.push(`<div class="bt-kv-row" data-confirmed-fact="extra"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`)
    }
  }

  const contactsHtml =
    facts.contacts.length > 0
      ? [
          `<section class="bt-card bt-realdata-card" aria-labelledby="supplier-contacts-heading">`,
          `<h2 id="supplier-contacts-heading">${escapeHtml(copy.supplierContactsTitle)}</h2>`,
          `<div class="bt-grid">`,
          ...facts.contacts.map((contact) => {
            const name = resolveLocalizedText(contact.name, locale, defaultLocale)
            const role = contact.role ? resolveLocalizedText(contact.role, locale, defaultLocale) : ''
            const email = typeof contact.email === 'string' && BASIC_EMAIL_RE.test(contact.email.trim()) ? contact.email.trim() : ''
            const phone = typeof contact.phone === 'string' ? contact.phone.trim() : ''
            return [
              `<article class="bt-card bt-card-elevated bt-realdata-card" data-confirmed-contact="true">`,
              `<h3>${escapeHtml(name)}</h3>`,
              `<dl class="bt-kv-list">`,
              role ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.supplierContactRoleLabel)}</dt><dd>${escapeHtml(role)}</dd></div>` : '',
              email
                ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.supplierContactEmailLabel)}</dt><dd class="bt-mono"><a class="min-h-11" href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></dd></div>`
                : '',
              phone ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.supplierContactPhoneLabel)}</dt><dd class="bt-mono">${escapeHtml(phone)}</dd></div>` : '',
              `</dl>`,
              `</article>`,
            ]
              .filter(Boolean)
              .join('\n')
          }),
          `</div>`,
          `</section>`,
        ].join('\n')
      : ''

  const mainHtml = [
    `<div class="bt-realdata-root" data-buyer-realdata-page="supplier">`,
    `<section class="bt-page-head bt-realdata-card">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.supplierEyebrow)}</p>`,
    `<h1>${escapeHtml(copy.supplierTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.supplierSubtitle)}</p>`,
    `</section>`,
    `<section class="bt-card bt-realdata-card" aria-labelledby="supplier-core-heading">`,
    `<h2 id="supplier-core-heading">${escapeHtml(copy.supplierCoreSectionTitle)}</h2>`,
    `<dl class="bt-kv-list">`,
    ...kvRows,
    `</dl>`,
    `</section>`,
    contactsHtml,
    `</div>`,
  ]
    .filter(Boolean)
    .join('\n')

  return {
    title: copy.supplierTitle,
    description: copy.supplierSubtitle,
    mainHtml,
  }
}

function renderFactoryMain(
  facts: ValidatedFactoryFacts,
  locale: SiteLocale,
  defaultLocale: SiteLocale,
  copy: RealDataLocaleCopy,
): { readonly title: string; readonly description: string; readonly mainHtml: string } {
  const metricsHtml =
    facts.metrics.length > 0
      ? [
          `<section class="bt-card bt-realdata-card" aria-labelledby="factory-metrics-heading">`,
          `<h2 id="factory-metrics-heading">${escapeHtml(copy.factoryMetricsTitle)}</h2>`,
          `<div class="bt-grid">`,
          ...facts.metrics.map((m) => {
            const label = resolveLocalizedText(m.label, locale, defaultLocale)
            const val = resolveLocalizedText(m.value, locale, defaultLocale)
            return `<article class="bt-card bt-card-elevated bt-realdata-card"><p class="bt-eyebrow">${escapeHtml(label)}</p><p class="bt-kpi-value">${escapeHtml(val)}</p></article>`
          }),
          `</div>`,
          `</section>`,
        ].join('\n')
      : ''

  const linesHtml =
    facts.productionLines.length > 0
      ? [
          `<section class="bt-card bt-realdata-card" aria-labelledby="factory-lines-heading">`,
          `<h2 id="factory-lines-heading">${escapeHtml(copy.factoryLinesTitle)}</h2>`,
          `<div class="bt-grid">`,
          ...facts.productionLines.map((line) => {
            const name = resolveLocalizedText(line.name, locale, defaultLocale)
            const cap = line.capacityOrSpec ? resolveLocalizedText(line.capacityOrSpec, locale, defaultLocale) : ''
            const workshop = line.workshop ? resolveLocalizedText(line.workshop, locale, defaultLocale) : ''
            return [
              `<article class="bt-card bt-card-elevated bt-realdata-card" data-confirmed-line="true">`,
              `<h3>${escapeHtml(name)}</h3>`,
              cap ? `<p style="margin:0.25rem 0 0">${escapeHtml(cap)}</p>` : '',
              workshop ? `<p class="bt-field-hint" style="margin-block-start:0.35rem">${escapeHtml(workshop)}</p>` : '',
              `</article>`,
            ]
              .filter(Boolean)
              .join('\n')
          }),
          `</div>`,
          `</section>`,
        ].join('\n')
      : ''

  const resolvedQcStages: readonly StageDictionaryEntry[] =
    facts.qcStages.length > 0
      ? facts.qcStages.map((stage) => {
          const fallbackEntry = stage.stageKey ? copy.qcStages[stage.stageKey] : undefined
          const title = resolveLocalizedText(stage.title, locale, defaultLocale) || fallbackEntry?.title || ''
          const description = resolveLocalizedText(stage.description, locale, defaultLocale) || fallbackEntry?.description || ''
          return { title, description }
        })
      : STANDARD_QC_STAGE_KEYS.map((key) => copy.qcStages[key])

  const qcHtml = [
    `<section class="bt-card bt-realdata-card" aria-labelledby="factory-qc-heading">`,
    `<h2 id="factory-qc-heading">${escapeHtml(copy.factoryQcSectionTitle)}</h2>`,
    `<ol class="bt-realdata-stage-list">`,
    ...resolvedQcStages.map(
      (stage, index) =>
        `<li class="bt-card bt-card-elevated bt-realdata-card"><span class="bt-badge">${escapeHtml(`${copy.oemStepPrefix} ${index + 1}`)}</span><h3 style="margin-block-start:0.5rem">${escapeHtml(stage.title)}</h3><p style="margin:0">${escapeHtml(stage.description)}</p></li>`,
    ),
    `</ol>`,
    `</section>`,
  ].join('\n')

  const equipmentHtml =
    facts.equipment.length > 0
      ? [
          `<div class="bt-realdata-table-region" tabindex="0" role="region" aria-labelledby="factory-equipment-caption">`,
          `<table class="bt-table">`,
          `<caption id="factory-equipment-caption">${escapeHtml(copy.factoryEquipmentCaption)}</caption>`,
          `<thead><tr>`,
          `<th scope="col">${escapeHtml(copy.factoryEquipColName)}</th>`,
          `<th scope="col">${escapeHtml(copy.factoryEquipColModel)}</th>`,
          `<th scope="col">${escapeHtml(copy.factoryEquipColQty)}</th>`,
          `<th scope="col">${escapeHtml(copy.factoryEquipColPurpose)}</th>`,
          `</tr></thead>`,
          `<tbody>`,
          ...facts.equipment.map((eq) => {
            const name = resolveLocalizedText(eq.name, locale, defaultLocale)
            const model = resolveLocalizedText(eq.modelOrSpec, locale, defaultLocale)
            const qty = resolveLocalizedText(eq.quantityLabel, locale, defaultLocale)
            const purpose = eq.purpose ? resolveLocalizedText(eq.purpose, locale, defaultLocale) : '—'
            return `<tr><th scope="row">${escapeHtml(name)}</th><td class="bt-mono">${escapeHtml(model)}</td><td>${escapeHtml(qty)}</td><td>${escapeHtml(purpose)}</td></tr>`
          }),
          `</tbody>`,
          `</table>`,
          `</div>`,
        ].join('\n')
      : ''

  const mainHtml = [
    `<div class="bt-realdata-root" data-buyer-realdata-page="factory">`,
    `<section class="bt-page-head bt-realdata-card">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.factoryEyebrow)}</p>`,
    `<h1>${escapeHtml(copy.factoryTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.factorySubtitle)}</p>`,
    `</section>`,
    metricsHtml,
    linesHtml,
    qcHtml,
    equipmentHtml,
    `</div>`,
  ]
    .filter(Boolean)
    .join('\n')

  return {
    title: copy.factoryTitle,
    description: copy.factorySubtitle,
    mainHtml,
  }
}

function renderCertificatesMain(
  certificates: readonly BuyerCertificateFact[],
  locale: SiteLocale,
  defaultLocale: SiteLocale,
  copy: RealDataLocaleCopy,
): { readonly title: string; readonly description: string; readonly mainHtml: string } {
  const mainHtml = [
    `<div class="bt-realdata-root" data-buyer-realdata-page="certificates">`,
    `<section class="bt-page-head bt-realdata-card">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.certificatesEyebrow)}</p>`,
    `<h1>${escapeHtml(copy.certificatesTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.certificatesSubtitle)}</p>`,
    `<div class="bt-alert" style="margin-block-end:0"><p style="margin:0">${escapeHtml(copy.certificatesPolicyNote)}</p></div>`,
    `</section>`,
    `<div class="bt-realdata-table-region" tabindex="0" role="region" aria-labelledby="buyer-certificates-caption">`,
    `<table class="bt-table">`,
    `<caption id="buyer-certificates-caption">${escapeHtml(copy.certificatesTableCaption)}</caption>`,
    `<thead><tr>`,
    `<th scope="col">${escapeHtml(copy.certColName)}</th>`,
    `<th scope="col">${escapeHtml(copy.certColNo)}</th>`,
    `<th scope="col">${escapeHtml(copy.certColIssuer)}</th>`,
    `<th scope="col">${escapeHtml(copy.certColValidUntil)}</th>`,
    `<th scope="col">${escapeHtml(copy.certColScope)}</th>`,
    `<th scope="col">${escapeHtml(copy.certColDocument)}</th>`,
    `</tr></thead>`,
    `<tbody>`,
    ...certificates.map((cert) => {
      const name = resolveLocalizedText(cert.name, locale, defaultLocale)
      const issuer = resolveLocalizedText(cert.issuer, locale, defaultLocale)
      const scopeBadge = cert.complianceScope ? copy.certScopes[cert.complianceScope] : ''
      const scopeNote = cert.scopeNote ? resolveLocalizedText(cert.scopeNote, locale, defaultLocale) : ''
      const safeDownload = sanitizeOptionalDownloadHref(cert.downloadHref)
      const scopeCellHtml = [
        scopeBadge ? `<span class="bt-badge">${escapeHtml(scopeBadge)}</span>` : '',
        scopeNote ? `<div>${escapeHtml(scopeNote)}</div>` : '',
      ]
        .filter(Boolean)
        .join(' ')
      const docCellHtml = safeDownload
        ? `<a class="bt-btn bt-btn-secondary min-h-11" href="${escapeHtml(safeDownload)}" rel="noopener">${escapeHtml(copy.certDownloadLabel)}</a>`
        : `<span>${escapeHtml(copy.certOnFileLabel)}</span>`

      return [
        `<tr>`,
        `<th scope="row">${escapeHtml(name)}</th>`,
        `<td class="bt-mono">${escapeHtml(cert.certificateNo.trim())}</td>`,
        `<td>${escapeHtml(issuer)}</td>`,
        `<td class="bt-mono">${escapeHtml(cert.validUntil.trim())}</td>`,
        `<td>${scopeCellHtml || '—'}</td>`,
        `<td>${docCellHtml}</td>`,
        `</tr>`,
      ].join('')
    }),
    `</tbody>`,
    `</table>`,
    `</div>`,
    `</div>`,
  ].join('\n')

  return {
    title: copy.certificatesTitle,
    description: copy.certificatesSubtitle,
    mainHtml,
  }
}

function renderResourcesMain(
  resources: readonly SanitizedResourceFact[],
  locale: SiteLocale,
  defaultLocale: SiteLocale,
  copy: RealDataLocaleCopy,
): { readonly title: string; readonly description: string; readonly mainHtml: string } {
  const mainHtml = [
    `<div class="bt-realdata-root" data-buyer-realdata-page="resources">`,
    `<section class="bt-page-head bt-realdata-card">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.resourcesEyebrow)}</p>`,
    `<h1>${escapeHtml(copy.resourcesTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.resourcesSubtitle)}</p>`,
    `</section>`,
    `<div class="bt-realdata-table-region" tabindex="0" role="region" aria-labelledby="buyer-resources-caption">`,
    `<table class="bt-table">`,
    `<caption id="buyer-resources-caption">${escapeHtml(copy.resourcesTableCaption)}</caption>`,
    `<thead><tr>`,
    `<th scope="col">${escapeHtml(copy.resColTitle)}</th>`,
    `<th scope="col">${escapeHtml(copy.resColFormat)}</th>`,
    `<th scope="col">${escapeHtml(copy.resColCategory)}</th>`,
    `<th scope="col">${escapeHtml(copy.resColSize)}</th>`,
    `<th scope="col">${escapeHtml(copy.resColAction)}</th>`,
    `</tr></thead>`,
    `<tbody>`,
    ...resources.map((item) => {
      const title = resolveLocalizedText(item.title, locale, defaultLocale)
      const category = item.category ? resolveLocalizedText(item.category, locale, defaultLocale) : copy.resDefaultCategory
      return [
        `<tr>`,
        `<th scope="row">${escapeHtml(title)}</th>`,
        `<td><span class="bt-badge bt-mono">${escapeHtml(item.format)}</span></td>`,
        `<td>${escapeHtml(category)}</td>`,
        `<td class="bt-mono">${escapeHtml(item.sizeLabel.trim())}</td>`,
        `<td><a class="bt-btn bt-btn-primary min-h-11" href="${escapeHtml(item.safeHref)}" rel="noopener">${escapeHtml(copy.resDownloadCta)}</a></td>`,
        `</tr>`,
      ].join('')
    }),
    `</tbody>`,
    `</table>`,
    `</div>`,
    `</div>`,
  ].join('\n')

  return {
    title: copy.resourcesTitle,
    description: copy.resourcesSubtitle,
    mainHtml,
  }
}

function renderFaqMain(
  faqs: readonly BuyerFaqFact[],
  locale: SiteLocale,
  defaultLocale: SiteLocale,
  copy: RealDataLocaleCopy,
): { readonly title: string; readonly description: string; readonly mainHtml: string; readonly jsonLd: unknown } {
  const faqItems = faqs.map((item) => ({
    question: resolveLocalizedText(item.question, locale, defaultLocale),
    answer: resolveLocalizedText(item.answer, locale, defaultLocale),
  }))

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqItems.map((entry) => ({
      '@type': 'Question',
      name: entry.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: entry.answer,
      },
    })),
  }

  const mainHtml = [
    `<div class="bt-realdata-root" data-buyer-realdata-page="faq">`,
    `<section class="bt-page-head bt-realdata-card">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.faqEyebrow)}</p>`,
    `<h1>${escapeHtml(copy.faqTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.faqSubtitle)}</p>`,
    `</section>`,
    `<section class="bt-card bt-realdata-card" aria-label="${escapeHtml(copy.faqTitle)}">`,
    ...faqItems.map(
      (entry, idx) =>
        `<details class="bt-details"${idx === 0 ? ' open' : ''}><summary class="min-h-11">${escapeHtml(entry.question)}</summary><p style="margin:0.5rem 0 0">${escapeHtml(entry.answer)}</p></details>`,
    ),
    `</section>`,
    `</div>`,
  ].join('\n')

  return {
    title: copy.faqTitle,
    description: copy.faqSubtitle,
    mainHtml,
    jsonLd,
  }
}

function renderOemMain(
  oem: BuyerOemRealDataInput,
  locale: SiteLocale,
  defaultLocale: SiteLocale,
  copy: RealDataLocaleCopy,
): { readonly title: string; readonly description: string; readonly mainHtml: string } {
  const step: BuyerOemStep = oem.step ?? 'edit'
  const draft = normalizeDraftValues(oem.draft)
  const safeFormAction = sanitizeOemFormAction(oem.formAction)
  const localizedHomeHref = buildLocalizedRealDataRoute('/', locale, defaultLocale)
  const localizedOemHref = buildLocalizedRealDataRoute('/oem', locale, defaultLocale)

  const confirmedCustomStages = (oem.processStages ?? []).filter(
    (s) =>
      s.confirmed === true &&
      (s.stageKey !== undefined ||
        (resolveLocalizedText(s.title, locale, defaultLocale).length > 0 && resolveLocalizedText(s.description, locale, defaultLocale).length > 0)),
  )

  const resolvedOemStages: readonly StageDictionaryEntry[] =
    confirmedCustomStages.length > 0
      ? confirmedCustomStages.map((s) => {
          const fallback = s.stageKey ? copy.oemStages[s.stageKey] : undefined
          return {
            title: resolveLocalizedText(s.title, locale, defaultLocale) || fallback?.title || '',
            description: resolveLocalizedText(s.description, locale, defaultLocale) || fallback?.description || '',
          }
        })
      : STANDARD_OEM_STAGE_KEYS.map((key) => copy.oemStages[key])

  const confirmedCapabilities = (oem.capabilities ?? []).filter(
    (c) =>
      c.confirmed === true &&
      resolveLocalizedText(c.label, locale, defaultLocale).length > 0 &&
      resolveLocalizedText(c.value, locale, defaultLocale).length > 0,
  )

  const confirmedCustomFields = (oem.customFields ?? []).filter(
    (field) =>
      field.confirmed === true && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(field.name) && resolveLocalizedText(field.label, locale, defaultLocale).length > 0,
  )

  const stepItemHtml = (target: BuyerOemStep, label: string): string => {
    const isActive = step === target
    const isDone = (step === 'review' && target === 'edit') || (step === 'sent' && target !== 'sent')
    const cls = isActive ? 'bt-step bt-step-active' : isDone ? 'bt-step bt-step-done' : 'bt-step'
    const currentAttr = isActive ? ' aria-current="step"' : ''
    return `<li class="${cls}"${currentAttr}>${escapeHtml(label)}</li>`
  }

  const stepsIndicatorHtml = [
    `<ol class="bt-steps" aria-label="${escapeHtml(copy.oemStepNavLabel)}">`,
    stepItemHtml('edit', copy.oemStep1Label),
    stepItemHtml('review', copy.oemStep2Label),
    stepItemHtml('sent', copy.oemStep3Label),
    `</ol>`,
  ].join('')

  const processWorkflowHtml = [
    `<section class="bt-card bt-realdata-card" aria-labelledby="oem-workflow-heading">`,
    `<h2 id="oem-workflow-heading">${escapeHtml(copy.oemProcessTitle)}</h2>`,
    `<ol class="bt-realdata-stage-list">`,
    ...resolvedOemStages.map(
      (stage, index) =>
        `<li class="bt-card bt-card-elevated bt-realdata-card"><span class="bt-badge">${escapeHtml(`${copy.oemStepPrefix} ${index + 1}`)}</span><h3 style="margin-block-start:0.5rem">${escapeHtml(stage.title)}</h3><p style="margin:0">${escapeHtml(stage.description)}</p></li>`,
    ),
    `</ol>`,
    `</section>`,
  ].join('\n')

  const capabilitiesHtml =
    confirmedCapabilities.length > 0
      ? [
          `<section class="bt-card bt-realdata-card" aria-labelledby="oem-capabilities-heading">`,
          `<h2 id="oem-capabilities-heading">${escapeHtml(copy.oemCapabilitiesTitle)}</h2>`,
          `<div class="bt-grid">`,
          ...confirmedCapabilities.map((cap) => {
            const label = resolveLocalizedText(cap.label, locale, defaultLocale)
            const val = resolveLocalizedText(cap.value, locale, defaultLocale)
            return `<article class="bt-card bt-card-elevated bt-realdata-card"><p class="bt-eyebrow">${escapeHtml(label)}</p><p class="bt-kpi-value">${escapeHtml(val)}</p></article>`
          }),
          `</div>`,
          `</section>`,
        ].join('\n')
      : ''

  if (step === 'sent') {
    const maskedReceipt = maskBuyerOemReceiptCode(oem.receiptId ?? `${draft.businessEmail}:${draft.customSpecsSummary}`)
    const rawSubmittedAt = typeof oem.submittedAtLabel === 'string' ? redactEmbeddedUuids(oem.submittedAtLabel) : ''
    const safeSubmittedAt = rawSubmittedAt.length > 0 ? rawSubmittedAt : copy.oemReceiptDefaultSubmittedAt

    const sentMainHtml = [
      `<div class="bt-realdata-root" data-buyer-realdata-page="oem" data-oem-step="sent">`,
      `<section class="bt-page-head bt-realdata-card">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.oemEyebrow)}</p>`,
      stepsIndicatorHtml,
      `<div class="bt-chip-row"><span class="bt-badge bt-badge-success">${escapeHtml(copy.oemReceiptBadge)}</span><span class="bt-badge bt-mono">${escapeHtml(maskedReceipt)}</span></div>`,
      `<h1>${escapeHtml(copy.oemSentTitle)}</h1>`,
      `<div class="bt-alert bt-alert-success" role="status" aria-live="polite" data-oem-receipt-status="true">`,
      `<p style="margin:0">${escapeHtml(copy.oemReceiptStatusPrefix)} <strong class="bt-mono" data-oem-receipt-code="true">${escapeHtml(maskedReceipt)}</strong>.</p>`,
      `</div>`,
      `<dl class="bt-kv-list" style="margin-block-start:1rem" data-oem-receipt-summary="true">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.oemReceiptCodeLabel)}</dt><dd class="bt-mono">${escapeHtml(maskedReceipt)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.oemReceiptSubmittedAtLabel)}</dt><dd class="bt-mono">${escapeHtml(safeSubmittedAt)}</dd></div>`,
      draft.businessEmail
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.oemBusinessEmailLabel.replace(/\s*\*\s*$/, ''))}</dt><dd class="bt-mono">${escapeHtml(redactEmbeddedUuids(draft.businessEmail))}</dd></div>`
        : '',
      draft.estimatedQuantity
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.oemEstimatedQtyLabel.replace(/\s*\*\s*$/, ''))}</dt><dd>${escapeHtml(redactEmbeddedUuids(draft.estimatedQuantity))}</dd></div>`
        : '',
      `</dl>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary min-h-11" href="${escapeHtml(localizedHomeHref)}" data-oem-action="return-home">${escapeHtml(copy.oemReturnHomeCta)}</a>`,
      `<a class="bt-btn bt-btn-secondary min-h-11" href="${escapeHtml(localizedOemHref)}" data-oem-action="new-oem-inquiry">${escapeHtml(copy.oemNewRequestCta)}</a>`,
      `</div>`,
      `</section>`,
      processWorkflowHtml,
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')

    return {
      title: copy.oemSentTitle,
      description: copy.oemSubtitle,
      mainHtml: sentMainHtml,
    }
  }

  if (step === 'review') {
    const retryError = typeof oem.submissionError === 'string' && oem.submissionError.trim().length > 0 ? redactEmbeddedUuids(oem.submissionError.trim()) : ''
    const retryAttr = retryError ? ' data-oem-retryable="true"' : ''
    const retryAlertHtml = retryError
      ? `<div class="bt-alert bt-alert-danger" role="alert" data-oem-retry-alert="true"><strong>${escapeHtml(copy.oemRetryBannerTitle)}</strong><p style="margin:0.35rem 0 0">${escapeHtml(retryError)}</p></div>`
      : ''

    const cleanLabel = (lbl: string): string => lbl.replace(/\s*\*\s*$/, '')
    const reviewRows: readonly { readonly label: string; readonly value: string }[] = [
      { label: cleanLabel(copy.oemContactNameLabel), value: draft.contactName },
      { label: cleanLabel(copy.oemBusinessEmailLabel), value: draft.businessEmail },
      ...(draft.companyName ? [{ label: copy.oemCompanyNameLabel, value: draft.companyName }] : []),
      ...(draft.targetMarket ? [{ label: copy.oemTargetMarketLabel, value: draft.targetMarket }] : []),
      { label: cleanLabel(copy.oemEstimatedQtyLabel), value: draft.estimatedQuantity },
      { label: cleanLabel(copy.oemCustomSpecsLabel), value: draft.customSpecsSummary },
      ...(draft.drawingNotes ? [{ label: copy.oemDrawingNotesLabel, value: draft.drawingNotes }] : []),
    ]

    const reviewMainHtml = [
      `<div class="bt-realdata-root" data-buyer-realdata-page="oem" data-oem-step="review"${retryAttr}>`,
      `<section class="bt-page-head bt-realdata-card">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.oemEyebrow)}</p>`,
      stepsIndicatorHtml,
      `<h1>${escapeHtml(copy.oemReviewTitle)}</h1>`,
      `<p class="bt-subtitle">${escapeHtml(copy.oemReviewIntro)}</p>`,
      retryAlertHtml,
      `</section>`,
      `<section class="bt-card bt-realdata-card" aria-labelledby="oem-review-summary-heading">`,
      `<h2 id="oem-review-summary-heading">${escapeHtml(copy.oemStep2Label)}</h2>`,
      `<dl class="bt-kv-list" data-oem-review-summary="true">`,
      ...reviewRows.map((row) => `<div class="bt-kv-row"><dt>${escapeHtml(row.label)}</dt><dd>${escapeHtml(row.value)}</dd></div>`),
      `</dl>`,
      `<form id="buyer-oem-confirm-form" data-buyer-oem-confirm-form="true" method="post" action="${escapeHtml(safeFormAction)}">`,
      `<input type="hidden" name="entryKind" value="QUOTE_FORM">`,
      `<input type="hidden" name="oemFlowStep" value="confirm_submit">`,
      `<input type="hidden" name="contactName" value="${escapeHtml(draft.contactName)}">`,
      `<input type="hidden" name="businessEmail" value="${escapeHtml(draft.businessEmail)}">`,
      `<input type="hidden" name="companyName" value="${escapeHtml(draft.companyName)}">`,
      `<input type="hidden" name="targetMarket" value="${escapeHtml(draft.targetMarket)}">`,
      `<input type="hidden" name="estimatedQuantity" value="${escapeHtml(draft.estimatedQuantity)}">`,
      `<input type="hidden" name="customSpecsSummary" value="${escapeHtml(draft.customSpecsSummary)}">`,
      `<input type="hidden" name="drawingNotes" value="${escapeHtml(draft.drawingNotes)}">`,
      `<div class="bt-actions">`,
      `<button type="submit" class="bt-btn bt-btn-primary min-h-11" data-oem-action="confirm-submit">${escapeHtml(retryError ? copy.oemRetrySubmitCta : copy.oemConfirmSubmitCta)}</button>`,
      `<a class="bt-btn bt-btn-secondary min-h-11" href="${escapeHtml(localizedOemHref)}" data-oem-action="back-to-edit">${escapeHtml(copy.oemBackToEditCta)}</a>`,
      `</div>`,
      `</form>`,
      `</section>`,
      processWorkflowHtml,
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')

    return {
      title: copy.oemReviewTitle,
      description: copy.oemSubtitle,
      mainHtml: reviewMainHtml,
    }
  }

  // 默认 edit 态：完整表单与字段级无障碍错误关联
  const resolveFieldError = (key: BuyerOemFieldKey, fallbackError: string): string => {
    const raw = oem.fieldErrors?.[key]
    if (typeof raw === 'string' && raw.trim().length > 0) return redactEmbeddedUuids(raw.trim())
    if (raw === true) return fallbackError
    return ''
  }

  const nameErr = resolveFieldError('contactName', copy.oemContactNameError)
  const emailErr = resolveFieldError('businessEmail', copy.oemBusinessEmailError)
  const qtyErr = resolveFieldError('estimatedQuantity', copy.oemEstimatedQtyError)
  const specsErr = resolveFieldError('customSpecsSummary', copy.oemCustomSpecsError)
  const activeErrors = [
    nameErr ? { id: 'oem-contact-name', message: nameErr } : null,
    emailErr ? { id: 'oem-business-email', message: emailErr } : null,
    qtyErr ? { id: 'oem-estimated-quantity', message: qtyErr } : null,
    specsErr ? { id: 'oem-custom-specs', message: specsErr } : null,
  ].filter((item): item is { readonly id: string; readonly message: string } => item !== null)

  const editRetryError = typeof oem.submissionError === 'string' && oem.submissionError.trim().length > 0 ? redactEmbeddedUuids(oem.submissionError.trim()) : ''

  const validationBannerHtml =
    activeErrors.length > 0
      ? [
          `<div class="bt-alert bt-alert-danger" role="alert" data-oem-validation-summary="true">`,
          `<strong>${escapeHtml(copy.oemValidationBannerTitle)}</strong>`,
          `<ul style="margin:0.5rem 0 0;padding-inline-start:1.25rem">`,
          ...activeErrors.map((err) => `<li><a class="min-h-11" href="#${escapeHtml(err.id)}">${escapeHtml(err.message)}</a></li>`),
          `</ul>`,
          `</div>`,
        ].join('\n')
      : editRetryError
        ? `<div class="bt-alert bt-alert-danger" role="alert" data-oem-retry-alert="true"><strong>${escapeHtml(copy.oemRetryBannerTitle)}</strong><p style="margin:0.35rem 0 0">${escapeHtml(editRetryError)}</p></div>`
        : ''

  const emailDescribedBy = emailErr ? 'oem-business-email-hint oem-business-email-error' : 'oem-business-email-hint'
  const specsDescribedBy = specsErr ? 'oem-custom-specs-hint oem-custom-specs-error' : 'oem-custom-specs-hint'

  const editMainHtml = [
    `<div class="bt-realdata-root" data-buyer-realdata-page="oem" data-oem-step="edit">`,
    `<section class="bt-page-head bt-realdata-card">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.oemEyebrow)}</p>`,
    stepsIndicatorHtml,
    `<h1>${escapeHtml(copy.oemEditTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.oemSubtitle)}</p>`,
    `</section>`,
    capabilitiesHtml,
    processWorkflowHtml,
    `<section class="bt-card bt-realdata-card" aria-labelledby="oem-form-heading">`,
    `<h2 id="oem-form-heading">${escapeHtml(copy.oemFormHeading)}</h2>`,
    `<p class="bt-field-hint" style="margin-block-end:1rem">${escapeHtml(copy.oemRequiredHint)}</p>`,
    validationBannerHtml,
    `<form id="buyer-oem-form" data-buyer-oem-form="true" aria-labelledby="oem-form-heading" method="post" action="${escapeHtml(safeFormAction)}">`,
    `<input type="hidden" name="entryKind" value="QUOTE_FORM">`,
    `<input type="hidden" name="oemFlowStep" value="edit">`,
    `<div class="bt-field">`,
    `<label for="oem-contact-name">${escapeHtml(copy.oemContactNameLabel)}</label>`,
    `<input class="min-h-11" type="text" id="oem-contact-name" name="contactName" autocomplete="name" required aria-invalid="${nameErr ? 'true' : 'false'}"${nameErr ? ' aria-describedby="oem-contact-name-error"' : ''} data-error="oem-contact-name-error" value="${escapeHtml(draft.contactName)}">`,
    nameErr ? `<p id="oem-contact-name-error" class="bt-realdata-field-error">${escapeHtml(nameErr)}</p>` : '',
    `</div>`,
    `<div class="bt-field">`,
    `<label for="oem-business-email">${escapeHtml(copy.oemBusinessEmailLabel)}</label>`,
    `<input class="min-h-11" type="email" id="oem-business-email" name="businessEmail" autocomplete="email" autocorrect="off" autocapitalize="none" spellcheck="false" required aria-invalid="${emailErr ? 'true' : 'false'}" aria-describedby="${emailDescribedBy}" data-error="oem-business-email-error" value="${escapeHtml(draft.businessEmail)}">`,
    `<p id="oem-business-email-hint" class="bt-field-hint">${escapeHtml(copy.oemBusinessEmailHint)}</p>`,
    emailErr ? `<p id="oem-business-email-error" class="bt-realdata-field-error">${escapeHtml(emailErr)}</p>` : '',
    `</div>`,
    `<div class="bt-field">`,
    `<label for="oem-company-name">${escapeHtml(copy.oemCompanyNameLabel)}</label>`,
    `<input class="min-h-11" type="text" id="oem-company-name" name="companyName" autocomplete="organization" aria-invalid="false" value="${escapeHtml(draft.companyName)}">`,
    `</div>`,
    `<div class="bt-field">`,
    `<label for="oem-target-market">${escapeHtml(copy.oemTargetMarketLabel)}</label>`,
    `<input class="min-h-11" type="text" id="oem-target-market" name="targetMarket" aria-invalid="false" value="${escapeHtml(draft.targetMarket)}">`,
    `</div>`,
    `<div class="bt-field">`,
    `<label for="oem-estimated-quantity">${escapeHtml(copy.oemEstimatedQtyLabel)}</label>`,
    `<input class="min-h-11" type="text" id="oem-estimated-quantity" name="estimatedQuantity" inputmode="numeric" required aria-invalid="${qtyErr ? 'true' : 'false'}"${qtyErr ? ' aria-describedby="oem-estimated-quantity-error"' : ''} data-error="oem-estimated-quantity-error" value="${escapeHtml(draft.estimatedQuantity)}">`,
    qtyErr ? `<p id="oem-estimated-quantity-error" class="bt-realdata-field-error">${escapeHtml(qtyErr)}</p>` : '',
    `</div>`,
    ...confirmedCustomFields.map((cf) => {
      const cfId = `oem-custom-${cf.name}`
      const cfLabel = resolveLocalizedText(cf.label, locale, defaultLocale)
      const cfPlaceholder = cf.placeholder ? resolveLocalizedText(cf.placeholder, locale, defaultLocale) : ''
      return [
        `<div class="bt-field">`,
        `<label for="${escapeHtml(cfId)}">${escapeHtml(cfLabel)}${cf.required ? ' *' : ''}</label>`,
        `<input class="min-h-11" type="text" id="${escapeHtml(cfId)}" name="${escapeHtml(cf.name)}" aria-invalid="false"${cf.required ? ' required' : ''}${cfPlaceholder ? ` placeholder="${escapeHtml(cfPlaceholder)}"` : ''} value="${escapeHtml(cf.value ?? '')}">`,
        `</div>`,
      ].join('\n')
    }),
    `<div class="bt-field">`,
    `<label for="oem-custom-specs">${escapeHtml(copy.oemCustomSpecsLabel)}</label>`,
    `<textarea class="min-h-11" id="oem-custom-specs" name="customSpecsSummary" minlength="10" maxlength="2000" required aria-invalid="${specsErr ? 'true' : 'false'}" aria-describedby="${specsDescribedBy}" data-error="oem-custom-specs-error">${escapeHtml(draft.customSpecsSummary)}</textarea>`,
    `<p id="oem-custom-specs-hint" class="bt-field-hint">${escapeHtml(copy.oemCustomSpecsHint)}</p>`,
    specsErr ? `<p id="oem-custom-specs-error" class="bt-realdata-field-error">${escapeHtml(specsErr)}</p>` : '',
    `</div>`,
    `<div class="bt-field">`,
    `<label for="oem-drawing-notes">${escapeHtml(copy.oemDrawingNotesLabel)}</label>`,
    `<textarea class="min-h-11" id="oem-drawing-notes" name="drawingNotes" maxlength="1000" aria-invalid="false">${escapeHtml(draft.drawingNotes)}</textarea>`,
    `</div>`,
    `<div class="bt-actions">`,
    `<button type="submit" class="bt-btn bt-btn-primary min-h-11" data-oem-action="proceed-review">${escapeHtml(copy.oemProceedReviewCta)}</button>`,
    `</div>`,
    `</form>`,
    `</section>`,
    `</div>`,
  ]
    .filter(Boolean)
    .join('\n')

  return {
    title: copy.oemEditTitle,
    description: copy.oemSubtitle,
    mainHtml: editMainHtml,
  }
}

function finalizeRealDataHtml(params: {
  readonly rawHtml: string
  readonly slug: PlannedRealDataPage['slug']
  readonly baseRoute: string
  readonly routePath: string
  readonly locale: SiteLocale
  readonly defaultLocale: SiteLocale
  readonly locales: readonly SiteLocale[]
  readonly baseUrl: string
  readonly indexable: boolean
  readonly plannedPages: readonly PlannedRealDataPage[]
  readonly copy: RealDataLocaleCopy
  readonly reportHref: string
}): string {
  const { rawHtml, slug, baseRoute, routePath, locale, defaultLocale, locales, baseUrl, indexable, plannedPages, copy, reportHref } = params

  // 1. 替换模板内部枚举代号为语义化页面标识，彻底杜绝 B06 / B07 / B08 / B09 等内部代号出现在编译产物中
  let html = rawHtml.replace(/\bdata-buyer-page="[^"]*"/, `data-buyer-page="${slug}"`)

  // 2. JSON-LD 内联块中额外对 on[a-z]+= 做 Unicode \u003d 转义，彻底防御脚本上下文与事件属性形态残留
  html = html.replace(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi, (_full, body: string) => {
    const hardened = body.replace(/(\bon[a-z]+)\s*=/gi, '$1\\u003d')
    return `<script type="application/ld+json">${hardened}</script>`
  })

  // 3. 重写页眉品牌链接、主导航（仅保留本次有确认数据并实际生成的路由，零空壳死链）及询盘车本地化链接
  const homeHref = buildLocalizedRealDataRoute('/', locale, defaultLocale)
  const basketHref = buildLocalizedRealDataRoute('/inquiry-basket', locale, defaultLocale)
  html = html.replace(/<a class="bt-brand" href="\/">/, `<a class="bt-brand min-h-11" href="${escapeHtml(homeHref)}">`)
  html = html.replace(
    /<a class="bt-btn bt-btn-primary" href="\/inquiry-basket">/,
    `<a class="bt-btn bt-btn-primary min-h-11" href="${escapeHtml(basketHref)}">`,
  )

  const navLinksHtml = plannedPages
    .map((page) => {
      const href = buildLocalizedRealDataRoute(page.baseRoute, locale, defaultLocale)
      const currentAttr = page.baseRoute === baseRoute ? ' aria-current="page"' : ''
      return `<li><a class="min-h-11" href="${escapeHtml(href)}"${currentAttr}>${escapeHtml(page.navLabelOf(copy))}</a></li>`
    })
    .join('\n')
  html = html.replace(/<ul class="bt-nav-list">[\s\S]*?<\/ul>/, `<ul class="bt-nav-list">\n${navLinksHtml}\n</ul>`)

  // 4. 语言胶囊仅保留本次站点启用的 locales，并指向当前页面的对应语言路由
  const langLabelMap: Readonly<Partial<Record<SiteLocale, string>>> = {
    en: 'EN',
    'zh-CN': '简体',
    'zh-TW': '繁體',
    ar: 'العربية',
  }
  const pillsHtml = locales
    .map((loc) => {
      const href = buildLocalizedRealDataRoute(baseRoute, loc, defaultLocale)
      const currentAttr = loc === locale ? ' aria-current="true"' : ''
      const pillLabel = langLabelMap[loc] ?? loc.toUpperCase()
      return `<a class="bt-lang-pill min-h-11" href="${escapeHtml(href)}"${currentAttr}>${escapeHtml(pillLabel)}</a>`
    })
    .join('\n')
  html = html.replace(/<div class="bt-lang-switch"([^>]*)>[\s\S]*?<\/div>/, `<div class="bt-lang-switch"$1>\n${pillsHtml}\n</div>`)

  // 5. 本地化并净化页脚链接（确保零 /_api/* 锚点）
  const privacyHref = buildLocalizedRealDataRoute('/privacy', locale, defaultLocale)
  html = html
    .replace(/href="\/privacy#cookies"/g, `href="${escapeHtml(`${privacyHref}#cookies`)}"`)
    .replace(/href="\/privacy#dsar"/g, `href="${escapeHtml(`${privacyHref}#dsar`)}"`)
    .replace(/href="\/privacy"/g, `href="${escapeHtml(privacyHref)}"`)

  html = html.replace(/<a\b([^>]*?)\bhref="([^"]*)"([^>]*)>/gi, (full, pre: string, hrefVal: string, post: string) => {
    const decoded = decodeBasicHtmlEntities(hrefVal).trim()
    if (DISALLOWED_API_PATH_RE.test(decoded)) {
      return `<a${pre}href="${escapeHtml(reportHref)}"${post}>`
    }
    return full
  })

  // 6. 注入 canonical 与多语言 hreflang
  const cleanOrigin = baseUrl.replace(/\/+$/g, '')
  const canonicalUrl = `${cleanOrigin}${routePath}`
  const seoTags: string[] = [
    `<meta name="robots" content="${indexable ? 'index, follow' : 'noindex, nofollow'}">`,
    `<link rel="canonical" href="${escapeHtml(canonicalUrl)}">`,
  ]
  if (indexable) {
    for (const loc of locales) {
      const altUrl = `${cleanOrigin}${buildLocalizedRealDataRoute(baseRoute, loc, defaultLocale)}`
      seoTags.push(`<link rel="alternate" hreflang="${escapeHtml(loc)}" href="${escapeHtml(altUrl)}">`)
    }
    const xDefaultUrl = `${cleanOrigin}${buildLocalizedRealDataRoute(baseRoute, defaultLocale, defaultLocale)}`
    seoTags.push(`<link rel="alternate" hreflang="x-default" href="${escapeHtml(xDefaultUrl)}">`)
  }
  html = html.replace(/<meta name="robots" content="[^"]*">/, seoTags.join('\n'))

  return html
}

function buildSitemapXml(baseUrl: string, sitemapPaths: readonly string[]): string {
  const cleanOrigin = baseUrl.replace(/\/+$/g, '')
  const urlEntries = sitemapPaths.map((routePath) => `  <url><loc>${escapeHtml(`${cleanOrigin}${routePath}`)}</loc></url>`)
  return ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">', ...urlEntries, '</urlset>'].join('\n')
}

/**
 * 编译买家站真实数据功能页（/supplier、/factory、/certificates、/resources、/faq、/oem）与 Sitemap。
 * 严格遵循零空壳原则：无已确认事实的功能页既不生成 HTML 文件，也不出现在 sitemapPaths 与页眉导航中。
 */
export function compileBuyerRealDataPages(input: CompileBuyerRealDataPagesInput): CompileBuyerRealDataPagesOutput {
  const locales: readonly SiteLocale[] = input.locales && input.locales.length > 0 ? input.locales : ['en', 'zh-CN', 'zh-TW']
  const defaultLocale: SiteLocale = input.defaultLocale ?? (locales.includes('en') ? 'en' : (locales[0] ?? 'en'))
  const baseUrl = (input.baseUrl ?? 'https://storefront.sites.neutral-host.test').trim() || 'https://storefront.sites.neutral-host.test'
  const themePreset: BuyerThemePresetId = input.themePreset ?? 'industrial-catalog'
  const siteNoindex = input.siteNoindex === true

  const confirmedSupplier = extractConfirmedSupplierFacts(input.supplier, defaultLocale)
  const confirmedFactory = extractConfirmedFactoryFacts(input.factory, defaultLocale)
  const confirmedCertificates = extractConfirmedCertificates(input.certificates, defaultLocale)
  const confirmedResources = extractConfirmedResources(input.resources, defaultLocale)
  const confirmedFaqs = extractConfirmedFaqs(input.faqs, defaultLocale)
  const activeOem = isOemPageActive(input.oem) ? input.oem : null

  const omittedPages: (BuyerRealDataPageKind | 'oem')[] = []
  const plannedPages: PlannedRealDataPage[] = []

  if (confirmedSupplier) {
    plannedPages.push({
      slug: 'supplier',
      baseRoute: '/supplier',
      templatePageId: 'B07_FACTORY_CAPABILITIES',
      figmaNodeId: '237:120217',
      indexable: true,
      navLabelOf: (copy) => copy.navSupplier,
      renderMain: (locale, defLoc, copy) => renderSupplierMain(confirmedSupplier, locale, defLoc, copy),
    })
  } else {
    omittedPages.push('supplier')
  }

  if (confirmedFactory) {
    plannedPages.push({
      slug: 'factory',
      baseRoute: '/factory',
      templatePageId: 'B07_FACTORY_CAPABILITIES',
      figmaNodeId: '237:120369',
      indexable: true,
      navLabelOf: (copy) => copy.navFactory,
      renderMain: (locale, defLoc, copy) => renderFactoryMain(confirmedFactory, locale, defLoc, copy),
    })
  } else {
    omittedPages.push('factory')
  }

  if (confirmedCertificates.length > 0) {
    plannedPages.push({
      slug: 'certificates',
      baseRoute: '/certificates',
      templatePageId: 'B07_FACTORY_CAPABILITIES',
      figmaNodeId: '237:120425',
      indexable: true,
      navLabelOf: (copy) => copy.navCertificates,
      renderMain: (locale, defLoc, copy) => renderCertificatesMain(confirmedCertificates, locale, defLoc, copy),
    })
  } else {
    omittedPages.push('certificates')
  }

  if (confirmedResources.length > 0) {
    plannedPages.push({
      slug: 'resources',
      baseRoute: '/resources',
      templatePageId: 'B09_DOWNLOADS_FAQ',
      figmaNodeId: '55:330',
      indexable: true,
      navLabelOf: (copy) => copy.navResources,
      renderMain: (locale, defLoc, copy) => renderResourcesMain(confirmedResources, locale, defLoc, copy),
    })
  } else {
    omittedPages.push('resources')
  }

  if (confirmedFaqs.length > 0) {
    plannedPages.push({
      slug: 'faq',
      baseRoute: '/faq',
      templatePageId: 'B09_DOWNLOADS_FAQ',
      figmaNodeId: '55:330',
      indexable: true,
      navLabelOf: (copy) => copy.navFaq,
      renderMain: (locale, defLoc, copy) => renderFaqMain(confirmedFaqs, locale, defLoc, copy),
    })
  } else {
    omittedPages.push('faqs')
  }

  if (activeOem) {
    const oemStep = activeOem.step ?? 'edit'
    plannedPages.push({
      slug: 'oem',
      baseRoute: '/oem',
      templatePageId: 'B08_OEM_ODM',
      figmaNodeId: '55:264',
      indexable: oemStep === 'edit',
      navLabelOf: (copy) => copy.navOem,
      renderMain: (locale, defLoc, copy) => renderOemMain(activeOem, locale, defLoc, copy),
    })
  } else {
    omittedPages.push('oem')
  }

  const files: Record<string, CompiledBuyerRealDataFile> = {}
  const routesByPath: Record<string, CompiledBuyerRealDataFile> = {}
  const sitemapPaths: string[] = []

  for (const locale of locales) {
    const copy = getLocaleCopy(locale)
    const brandName = redactEmbeddedUuids(resolveLocalizedText(input.brandName, locale, defaultLocale) || 'Storefront')
    const explicitLegalName = input.legalEntityName ? resolveLocalizedText(input.legalEntityName, locale, defaultLocale) : ''
    const confirmedLegalName = confirmedSupplier ? resolveLocalizedText(confirmedSupplier.legalEntityName, locale, defaultLocale) : ''
    const safeLegalEntityName = redactEmbeddedUuids(explicitLegalName || confirmedLegalName || brandName)
    const confirmedAddress = confirmedSupplier ? redactEmbeddedUuids(resolveLocalizedText(confirmedSupplier.factoryAddress, locale, defaultLocale)) : ''
    const safeReportHref = sanitizePublicAnchorHref(input.reportSiteHref, buildLocalizedRealDataRoute('/report', locale, defaultLocale))

    for (const page of plannedPages) {
      const routePath = buildLocalizedRealDataRoute(page.baseRoute, locale, defaultLocale)
      const filePath = routeToRealDataFilePath(routePath)
      const pageIndexable = !siteNoindex && page.indexable

      const langHrefs: Partial<Record<SiteLocale, string>> = {}
      for (const targetLoc of locales) {
        langHrefs[targetLoc] = buildLocalizedRealDataRoute(page.baseRoute, targetLoc, defaultLocale)
      }

      const shell: BuyerPageShellOptions = {
        locale,
        themePreset,
        brandName,
        legalEntityName: safeLegalEntityName,
        ...(confirmedAddress ? { companyAddress: confirmedAddress } : {}),
        ...(input.contactEmail ? { contactEmail: redactEmbeddedUuids(input.contactEmail.trim()) } : {}),
        includeStickyMobileBar: false,
        reportSiteHref: safeReportHref,
        languageSwitchHrefs: langHrefs,
      }

      const rendered = page.renderMain(locale, defaultLocale, copy)
      const docArtifact = renderBuyerShellDocument({
        pageId: page.templatePageId,
        figmaNodeId: page.figmaNodeId,
        title: redactEmbeddedUuids(rendered.title),
        description: redactEmbeddedUuids(rendered.description),
        noindex: !pageIndexable,
        shell,
        mainHtml: rendered.mainHtml,
        ...(rendered.jsonLd !== undefined ? { jsonLd: rendered.jsonLd } : {}),
        extraCss: REAL_DATA_EXTRA_CSS,
      })

      const finalHtml = finalizeRealDataHtml({
        rawHtml: docArtifact.html,
        slug: page.slug,
        baseRoute: page.baseRoute,
        routePath,
        locale,
        defaultLocale,
        locales,
        baseUrl,
        indexable: pageIndexable,
        plannedPages,
        copy,
        reportHref: safeReportHref,
      })

      const compiledFile: CompiledBuyerRealDataFile = {
        filePath,
        routePath,
        baseRoute: page.baseRoute,
        locale,
        indexable: pageIndexable,
        content: finalHtml,
        contentType: 'text/html; charset=utf-8',
      }

      files[filePath] = compiledFile
      routesByPath[routePath] = compiledFile
      if (pageIndexable) {
        sitemapPaths.push(routePath)
      }
    }
  }

  return {
    files,
    routesByPath,
    sitemapPaths,
    sitemapXml: buildSitemapXml(baseUrl, sitemapPaths),
    omittedPages,
  }
}
