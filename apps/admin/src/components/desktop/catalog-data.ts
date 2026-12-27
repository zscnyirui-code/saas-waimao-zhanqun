import type { SortDirection } from '@/components/ui/sortable-header'

export type CatalogViewState = 'empty' | 'loading' | 'error'
export type CatalogLocale = 'zh-CN' | 'en'

export function normalizeCatalogLocale(locale: string): CatalogLocale {
  return locale === 'en' ? 'en' : 'zh-CN'
}

export function parseCatalogViewState(raw?: string | string[]): CatalogViewState {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === 'loading' || value === 'error' || value === 'empty') return value
  return 'empty'
}

export function cycleSortDirection(current: SortDirection): SortDirection {
  if (current === 'none') return 'asc'
  if (current === 'asc') return 'desc'
  return 'none'
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  return idx === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[idx]}`
}

export const PRODUCT_FILTER_KEYS = ['all', 'incomplete', 'expiring'] as const
export type ProductFilterKey = (typeof PRODUCT_FILTER_KEYS)[number]

export const PRODUCT_SORT_KEYS = ['product', 'sku', 'category', 'completeness', 'certification', 'price', 'site'] as const
export type ProductSortKey = (typeof PRODUCT_SORT_KEYS)[number]

export const PRODUCT_DETAIL_TAB_KEYS = ['basic', 'specs', 'pricing', 'media', 'locales', 'seo', 'versions'] as const
export type ProductDetailTabKey = (typeof PRODUCT_DETAIL_TAB_KEYS)[number]

export const FACT_STATUS_KEYS = ['pending', 'confirmed', 'expired', 'rejected'] as const
export type FactStatusKey = (typeof FACT_STATUS_KEYS)[number]

export const FACT_SORT_KEYS = ['fact', 'value', 'source', 'confidence'] as const
export type FactSortKey = (typeof FACT_SORT_KEYS)[number]

export const ASSET_FILTER_KEYS = ['all', 'product', 'factory', 'certificate', 'video', 'ai', 'unused'] as const
export type AssetFilterKey = (typeof ASSET_FILTER_KEYS)[number]

export const ASSET_VIEW_MODES = ['grid', 'list'] as const
export type AssetViewMode = (typeof ASSET_VIEW_MODES)[number]

export const ASSET_SORT_KEYS = ['name', 'type', 'origin', 'usage', 'size'] as const
export type AssetSortKey = (typeof ASSET_SORT_KEYS)[number]

export interface CatalogCopy {
  common: {
    home: string
    close: string
    retry: string
    loadingLabel: string
    errorTitle: string
    errorBody: string
    countZero: string
    dash: string
  }
  products: {
    title: string
    subtitle: string
    catalogTitle: string
    catalogBreadcrumb: string
    batchImport: string
    createProduct: string
    filtersLabel: string
    categoryFilterPlaceholder: string
    categorySearchPlaceholder: string
    categoryEmpty: string
    categoryOptions: readonly { value: string; label: string }[]
    filterTabs: Record<ProductFilterKey, string>
    summaryTemplate: string
    columns: Record<ProductSortKey, string>
    actionColumn: string
    emptyTitle: string
    emptyBody: string
    readonlyDisclosure: string
    readonlySectionTitle: string
    readonlySectionHint: string
    detail: {
      title: string
      subtitle: string
      shareSpec: string
      syncSite: string
      save: string
      tabsLabel: string
      tabs: Record<ProductDetailTabKey, string>
      sectionUnavailable: string
      paramsTitle: string
      addFromLedger: string
      paramsEmptyLabel: string
      paramsEmptyValue: string
      factRuleLabel: string
      factRuleValue: string
      completenessTitle: string
      completenessSteps: readonly { step: string; label: string; state: 'done' | 'current' | 'upcoming' }[]
      referencesTitle: string
      referencesEmpty: string
      versionsTitle: string
      versionsEmpty: string
    }
    importSheet: {
      title: string
      description: string
      dropTitle: string
      dropHint: string
      formatLabel: string
      formatValue: string
      selectedHint: string
    }
  }
  facts: {
    title: string
    subtitle: string
    uploadAction: string
    batchAuditAction: string
    intakeTitle: string
    intakeAllLabel: string
    dropTitle: string
    dropHint: string
    queueEmptyTitle: string
    queueEmptyBody: string
    ledgerTitle: string
    tabsLabel: string
    statusTabs: Record<FactStatusKey, string>
    columns: Record<FactSortKey, string>
    actionColumn: string
    tableEmptyTitle: string
    tableEmptyBody: string
    auditSectionTitle: string
    auditPendingBadge: string
    auditExpiringBadge: string
    auditRuleLabel: string
    auditRuleValue: string
    auditSteps: readonly { step: string; label: string; state: 'done' | 'current' | 'upcoming' }[]
    uploadSheet: {
      title: string
      description: string
      dropTitle: string
      dropHint: string
      formatsLabel: string
      formatsValue: string
      selectedHint: string
    }
    auditSheet: {
      title: string
      breadcrumb: string
      description: string
      ironRuleTitle: string
      ironRuleBody: string
      emptyTitle: string
      emptyBody: string
    }
    glossarySectionTitle: string
    glossarySectionHint: string
    syncSectionTitle: string
    syncSectionHint: string
  }
  assets: {
    title: string
    subtitlePrefix: string
    subtitleRest: string
    newFolder: string
    uploadAsset: string
    dropTitle: string
    dropHint: string
    selectedHint: string
    toolbarLabel: string
    viewModeLabel: string
    viewModes: Record<AssetViewMode, string>
    filters: Record<AssetFilterKey, string>
    summaryPrefix: string
    columns: Record<AssetSortKey, string>
    emptyTitle: string
    emptyBody: string
    inspectSpecButton: string
    detailSheet: {
      title: string
      breadcrumb: string
      description: string
      exifLabel: string
      exifValue: string
      aiLabel: string
      aiValue: string
      refsLabel: string
      refsValue: string
      storageLabel: string
      storageValue: string
    }
    folderSheet: {
      title: string
      description: string
      nameLabel: string
      namePlaceholder: string
      confirm: string
      createdNotice: string
    }
  }
}

export const CATALOG_COPY: Record<CatalogLocale, CatalogCopy> = {
  'zh-CN': {
    common: {
      home: '首页',
      close: '关闭',
      retry: '重新加载',
      loadingLabel: '正在读取列表',
      errorTitle: '当前视图暂时无法读取',
      errorBody: '请稍后重试；你的已存数据不会受影响。',
      countZero: '0',
      dash: '—',
    },
    products: {
      title: '产品',
      subtitle: '产品参数只能引用已确认事实；资料不完整的产品不能上线。',
      catalogTitle: '产品目录工作台',
      catalogBreadcrumb: '目录工作台',
      batchImport: '批量导入',
      createProduct: '新建产品',
      filtersLabel: '产品筛选',
      categoryFilterPlaceholder: '按分类或认证筛选',
      categorySearchPlaceholder: '搜索分类或认证…',
      categoryEmpty: '没有匹配的筛选项',
      categoryOptions: [
        { value: 'standard', label: '主力型号' },
        { value: 'certified', label: '已关联认证' },
        { value: 'multilingual', label: '已备多语言' },
      ],
      filterTabs: {
        all: '全部 0',
        incomplete: '完整度 <80% 0',
        expiring: '价格将到期 0',
      },
      summaryTemplate: '当前视图：0 条产品记录',
      columns: {
        product: '产品',
        sku: '型号',
        category: '分类',
        completeness: '已确认规格',
        certification: '语言',
        price: '状态',
        site: '更新日期',
      },
      actionColumn: '操作',
      emptyTitle: '当前还没有产品记录',
      emptyBody: '先在资料与事实中确认参数与证书，再新建或导入产品，确保所有对外规格均有据可查。',
      readonlyDisclosure: '展开 D24 产品参数与完整度规范预览',
      readonlySectionTitle: '产品编辑结构（D24）',
      readonlySectionHint: '每项产品参数均绑定事实编号，未达到完整度门槛的产品保持未上线状态。',
      detail: {
        title: '新建产品 · 事实绑定工作台',
        subtitle: '未上线 · 参数仅可引用已确认事实账本条目。此处无法保存草稿。',
        shareSpec: '分享规格书',
        syncSite: '同步到网站',
        save: '保存草稿',
        tabsLabel: '产品详情分区',
        tabs: {
          basic: '基本信息',
          specs: '参数（事实）',
          pricing: '价格与起订',
          media: '图片与视频',
          locales: '多语言',
          seo: 'SEO',
          versions: '版本历史',
        },
        sectionUnavailable: '此分区尚未接入产品数据。',
        paramsTitle: '参数（事实引用）',
        addFromLedger: '从事实账本添加',
        paramsEmptyLabel: '已绑定事实参数',
        paramsEmptyValue: '当前未关联事实条目（0 项）',
        factRuleLabel: '上线校验规则',
        factRuleValue: '对外展示的功率、尺寸、认证与起订量必须关联已确认事实编号。',
        completenessTitle: '完整度检查清单（0%）',
        completenessSteps: [
          { step: '1', label: '主图至少 3 张', state: 'current' },
          { step: '2', label: '事实参数至少 6 项', state: 'upcoming' },
          { step: '3', label: '价格有效期与首发多语言', state: 'upcoming' },
        ],
        referencesTitle: '被引用反查',
        referencesEmpty: '当前未被页面、帖子或报价单引用。',
        versionsTitle: '版本历史',
        versionsEmpty: '尚未生成保存版本，保存后自动记录变更人与时间戳。',
      },
      importSheet: {
        title: '批量导入产品目录',
        description: '这里只统计本地选取的文件数量，不会上传或导入。关闭后清空选择。',
        dropTitle: '拖入 Excel / CSV 产品表，或点击选择文件',
        dropHint: '可多选 .xlsx 或 .csv 文件',
        formatLabel: '字段校验',
        formatValue: '导入前请核对型号唯一性、币种格式与事实引用状态',
        selectedHint: '已选本地文件',
      },
    },
    facts: {
      title: '资料与事实',
      subtitle: '对外内容里的参数、证书、数字都必须来自这里已确认的事实。确认与拒绝只能由人来做。',
      uploadAction: '上传 / 导入资料',
      batchAuditAction: '查看批量复核',
      intakeTitle: '资料进件',
      intakeAllLabel: '进件队列未接入',
      dropTitle: '本地选取资料预览（进件服务未接入）',
      dropHint: '支持 PDF、Excel、图片等格式；进件与解析服务待接入，当前仅支持本地预览文件信息',
      queueEmptyTitle: '进件队列未接入',
      queueEmptyBody: '当前工作台暂未连接资料进件与自动解析服务，选择本地文件不会触发上传、解析或复核。',
      ledgerTitle: '候选事实 · 数据源未接入',
      tabsLabel: '事实状态筛选',
      statusTabs: {
        pending: '待确认',
        confirmed: '已确认',
        expired: '已过期',
        rejected: '已拒绝',
      },
      columns: {
        fact: '事实',
        value: '值',
        source: '来源',
        confidence: '状态',
      },
      actionColumn: '人工核验',
      tableEmptyTitle: '候选事实数据源未接入',
      tableEmptyBody: '接入资料解析与事实账本后，所有参数、认证与公司数字须经人工核对原始出处再写入账本。',
      auditSectionTitle: '事实账本核验与多语种术语记忆库',
      auditPendingBadge: '待人工确认候选事实：未接入',
      auditExpiringBadge: '即将到期证书：未接入',
      auditRuleLabel: '铁律 1 · 人工唯一确认权',
      auditRuleValue: '模型只读原始文件并提出候选，确认与拒绝只能由团队成员执行，删除或过期将联动提醒引用页面。',
      auditSteps: [
        { step: '1', label: '资料进件解析', state: 'current' },
        { step: '2', label: '人工核对出处', state: 'upcoming' },
        { step: '3', label: '写入事实账本', state: 'upcoming' },
      ],
      uploadSheet: {
        title: '选择本地资料',
        description: '这里只统计本地选择的文件数量，不会上传或解析文件。',
        dropTitle: '拖入 PDF、Excel、Word 或图片文件',
        dropHint: '支持 .pdf、.xlsx、.docx、.png、.jpg',
        formatsLabel: '选择说明',
        formatsValue: '重新选择或拖入文件会替换本次选择，关闭后清空。',
        selectedHint: '已选本地文件',
      },
      auditSheet: {
        title: '候选事实人工确认队列',
        breadcrumb: '批量复核队列',
        description: '集中核对候选事实的原文出处与线上引用影响。',
        ironRuleTitle: '铁律 1：模型只读，确认与拒绝只能由人工执行',
        ironRuleBody: '候选事实数据源尚未接入；接入资料解析后，待人工确认的条目将在此逐条核验或驳回。',
        emptyTitle: '候选事实复核队列未接入',
        emptyBody: '接入资料解析服务后，待人工核对的候选事实会汇总在此。',
      },
      glossarySectionTitle: '品牌禁翻词与多语种术语',
      glossarySectionHint: '按语言对查询已存禁译词，并进入常用贸易术语管理。',
      syncSectionTitle: '企业数字待同步草稿',
      syncSectionHint: '以下只读清单展示受事实变更影响的待同步页面草稿。',
    },
    assets: {
      title: '素材库',
      subtitlePrefix: '已用',
      subtitleRest: '。照片里相机记录的 GPS 定位会在上传时清除，其余按原样保存；AI 生成的图会打标，不能冒充实拍。',
      newFolder: '新建文件夹',
      uploadAsset: '上传素材',
      dropTitle: '拖入图片或 PDF 证书，或点击选择文件',
      dropHint: '上传时清除照片里的 GPS 定位信息，AI 素材保留来源标签',
      selectedHint: '已选择待上传素材',
      toolbarLabel: '素材筛选与视图切换',
      viewModeLabel: '素材视图模式',
      viewModes: {
        grid: '网格',
        list: '列表',
      },
      filters: {
        all: '全部',
        product: '产品图',
        factory: '工厂实拍',
        certificate: '证书',
        video: '视频',
        ai: 'AI 生成',
        unused: '未被使用',
      },
      summaryPrefix: '当前筛选',
      columns: {
        name: '文件名',
        type: '分类',
        origin: '来源标注',
        usage: '引用状态',
        size: '大小',
      },
      emptyTitle: '尚未读取素材目录',
      emptyBody: '当前只显示筛选条件，无法确认符合条件的素材数量。',
      inspectSpecButton: '查看素材规范与详情面板',
      detailSheet: {
        title: '素材详情与合规说明',
        breadcrumb: '素材详情',
        description: '查看素材的隐私清理策略、AI 来源标识与引用说明。',
        exifLabel: '隐私元数据清理',
        exifValue: '上传 JPG、PNG、WebP 时清除相机记录的 GPS 定位；其他拍摄信息保留。更早上传的文件未处理。',
        aiLabel: 'AI 生成来源标注',
        aiValue: 'AI 生成或合成素材自动标记来源标签，禁止冒充工厂或产品实拍。',
        refsLabel: '线上引用反查',
        refsValue: '未选择具体素材，无法核实引用情况。',
        storageLabel: '已记录存储用量',
        storageValue: '0 B（可前往存储用量页核对精确逻辑字节数）。',
      },
      folderSheet: {
        title: '新建素材文件夹',
        description: '按产品系列、工厂场景或证书年份整理素材目录。',
        nameLabel: '文件夹名称',
        namePlaceholder: '例如：工厂产线实拍',
        confirm: '创建文件夹',
        createdNotice: '接下来上传的文件会存入该文件夹；有文件后文件夹才会保留：',
      },
    },
  },
  en: {
    common: {
      home: 'Home',
      close: 'Close',
      retry: 'Reload',
      loadingLabel: 'Fetching records',
      errorTitle: 'This view could not be read right now',
      errorBody: 'Try again shortly; saved merchant data remains intact.',
      countZero: '0',
      dash: '—',
    },
    products: {
      title: 'Products',
      subtitle: 'Product specs may cite confirmed facts only; incomplete items cannot go live.',
      catalogTitle: 'Product catalog workbench',
      catalogBreadcrumb: 'Catalog workbench',
      batchImport: 'Batch import',
      createProduct: 'New product',
      filtersLabel: 'Product filters',
      categoryFilterPlaceholder: 'Filter by category or certificate',
      categorySearchPlaceholder: 'Search category or certificate...',
      categoryEmpty: 'No matching filter options',
      categoryOptions: [
        { value: 'standard', label: 'Core models' },
        { value: 'certified', label: 'With certificates' },
        { value: 'multilingual', label: 'Localized copy' },
      ],
      filterTabs: {
        all: 'All 0',
        incomplete: 'Score <80% 0',
        expiring: 'Price expiring 0',
      },
      summaryTemplate: 'Current view: 0 products',
      columns: {
        product: 'Product',
        sku: 'Model',
        category: 'Category',
        completeness: 'Confirmed specs',
        certification: 'Languages',
        price: 'Status',
        site: 'Updated',
      },
      actionColumn: 'Action',
      emptyTitle: 'No products in catalog yet',
      emptyBody: 'Confirm product specs and certificates in Facts first, then add or import items with verifiable citations.',
      readonlyDisclosure: 'Preview D24 spec citation and readiness layout',
      readonlySectionTitle: 'Product editor structure (D24)',
      readonlySectionHint: 'Every specification binds to a confirmed fact ID; items below threshold remain offline.',
      detail: {
        title: 'New product · Fact-bound editor',
        subtitle: 'Offline · Parameters may reference confirmed ledger facts only. You cannot save drafts here.',
        shareSpec: 'Share spec sheet',
        syncSite: 'Sync to site',
        save: 'Save draft',
        tabsLabel: 'Product detail sections',
        tabs: {
          basic: 'Basics',
          specs: 'Specs (Facts)',
          pricing: 'Price & MOQ',
          media: 'Media',
          locales: 'Languages',
          seo: 'SEO',
          versions: 'History',
        },
        sectionUnavailable: 'Product data not connected.',
        paramsTitle: 'Specifications (Fact citations)',
        addFromLedger: 'Add from fact ledger',
        paramsEmptyLabel: 'Linked fact parameters',
        paramsEmptyValue: '0 confirmed facts linked',
        factRuleLabel: 'Publish gate rule',
        factRuleValue: 'Public wattage, dimensions, certificates, and MOQ must cite confirmed fact IDs.',
        completenessTitle: 'Readiness checklist (0%)',
        completenessSteps: [
          { step: '1', label: 'At least 3 primary photos', state: 'current' },
          { step: '2', label: 'At least 6 fact-backed specs', state: 'upcoming' },
          { step: '3', label: 'Price validity & launch locales', state: 'upcoming' },
        ],
        referencesTitle: 'Referenced by',
        referencesEmpty: 'Not referenced by site pages, posts, or quotes yet.',
        versionsTitle: 'Revision history',
        versionsEmpty: 'No saved revisions yet; every save records editor and timestamp.',
      },
      importSheet: {
        title: 'Batch import catalog',
        description: 'This panel only counts local files. It does not upload or import them. Closing it clears the selection.',
        dropTitle: 'Drop Excel / CSV sheet here or browse files',
        dropHint: 'Select one or more .xlsx or .csv files',
        formatLabel: 'Validation rules',
        formatValue: 'Check SKU uniqueness, currency format, and linked facts before import',
        selectedHint: 'Local files selected',
      },
    },
    facts: {
      title: 'Facts & Ledger',
      subtitle: 'Public specs, certificates, and numbers must come from confirmed facts here. Only humans can confirm or reject.',
      uploadAction: 'Upload / Import files',
      batchAuditAction: 'Open batch review',
      intakeTitle: 'Document intake',
      intakeAllLabel: 'Intake queue not connected',
      dropTitle: 'Preview local file selection (intake not connected)',
      dropHint:
        'Supports PDF, Excel, and image formats; document intake and parsing services are pending connection, so only local file metadata preview is available',
      queueEmptyTitle: 'Intake queue not connected',
      queueEmptyBody: 'Document intake and automated extraction are not connected yet; selecting local files does not upload, parse, or queue them for review.',
      ledgerTitle: 'Candidate facts · Not connected',
      tabsLabel: 'Fact status filter',
      statusTabs: {
        pending: 'Awaiting',
        confirmed: 'Confirmed',
        expired: 'Expired',
        rejected: 'Rejected',
      },
      columns: {
        fact: 'Fact',
        value: 'Value',
        source: 'Source',
        confidence: 'Status',
      },
      actionColumn: 'Human review',
      tableEmptyTitle: 'Candidate fact feed not connected',
      tableEmptyBody: 'Once document extraction connects, specs, certificates, and company figures enter the ledger only after human source verification.',
      auditSectionTitle: 'Fact ledger audit & multilingual glossary',
      auditPendingBadge: 'Awaiting human review: not connected',
      auditExpiringBadge: 'Expiring certificates: not connected',
      auditRuleLabel: 'Rule 1 · Human-only approval',
      auditRuleValue: 'Models read files and propose candidates only; team members confirm or reject every entry.',
      auditSteps: [
        { step: '1', label: 'Upload source files', state: 'current' },
        { step: '2', label: 'Verify provenance', state: 'upcoming' },
        { step: '3', label: 'Commit to ledger', state: 'upcoming' },
      ],
      uploadSheet: {
        title: 'Select local documents',
        description: 'This panel counts local files only. It does not upload or process them.',
        dropTitle: 'Drop PDF, Excel, Word, or image files',
        dropHint: 'Supports .pdf, .xlsx, .docx, .png, .jpg',
        formatsLabel: 'Selection',
        formatsValue: 'Choosing or dropping files replaces the selection. Closing this panel clears it.',
        selectedHint: 'Local files selected',
      },
      auditSheet: {
        title: 'Human confirmation queue',
        breadcrumb: 'Batch review',
        description: 'Inspect source citations and downstream site impact for candidate facts.',
        ironRuleTitle: 'Rule 1: Models are read-only; only humans confirm or reject',
        ironRuleBody: 'The candidate fact feed is not connected yet. Once document extraction connects, candidates will queue here for human review.',
        emptyTitle: 'Review queue not connected',
        emptyBody: 'Once document extraction connects, candidate facts awaiting human verification will appear here.',
      },
      glossarySectionTitle: 'Brand do-not-translate & trade terms',
      glossarySectionHint: 'Inspect stored do-not-translate terms by language pair and manage trade terms.',
      syncSectionTitle: 'Company fact sync status',
      syncSectionHint: 'Read-only status of site items affected by company figure updates.',
    },
    assets: {
      title: 'Assets',
      subtitlePrefix: 'Used',
      subtitleRest:
        '. GPS location recorded in photos is removed on upload and the rest is kept; AI-generated visuals are labeled and never presented as real photos.',
      newFolder: 'New folder',
      uploadAsset: 'Upload assets',
      dropTitle: 'Drop photos or PDF certificates here, or browse files',
      dropHint: 'GPS location is removed from photos on upload; AI assets keep their provenance labels',
      selectedHint: 'Files selected for upload',
      toolbarLabel: 'Asset filters and view mode',
      viewModeLabel: 'Asset layout mode',
      viewModes: {
        grid: 'Grid',
        list: 'List',
      },
      filters: {
        all: 'All',
        product: 'Product photos',
        factory: 'Factory shots',
        certificate: 'Certificates',
        video: 'Videos',
        ai: 'AI generated',
        unused: 'Unused',
      },
      summaryPrefix: 'Active filter',
      columns: {
        name: 'File name',
        type: 'Category',
        origin: 'Origin label',
        usage: 'References',
        size: 'Size',
      },
      emptyTitle: 'Asset list not loaded',
      emptyBody: 'Only the selected filter is shown. The number of matching assets is unknown.',
      inspectSpecButton: 'Inspect asset metadata & policy',
      detailSheet: {
        title: 'Asset metadata & provenance policy',
        breadcrumb: 'Asset detail',
        description: 'Review privacy rules, AI origin labels and reference information.',
        exifLabel: 'Privacy metadata stripping',
        exifValue: 'Camera GPS location is removed from JPG, PNG and WebP on upload; other camera details stay. Files uploaded earlier were not changed.',
        aiLabel: 'AI origin labeling',
        aiValue: 'AI-generated visuals carry a permanent origin badge and cannot pose as real photography.',
        refsLabel: 'Reference lookup',
        refsValue: 'No asset selected. The reference count is unknown.',
        storageLabel: 'Recorded storage usage',
        storageValue: '0 B (open Storage usage for exact logical byte totals).',
      },
      folderSheet: {
        title: 'Create asset folder',
        description: 'Organize media by product line, factory area, or certificate year.',
        nameLabel: 'Folder name',
        namePlaceholder: 'e.g. Assembly line photos',
        confirm: 'Create folder',
        createdNotice: 'Files you upload next go into this folder. It is kept once it holds a file: ',
      },
    },
  },
}
