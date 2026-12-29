// 收款请求工作台内聚双语词典（独占路径：不修改全局共用 messages/*.json，确保同屏零混排、英文零中文残留、零内部代号）。

export type PaymentLocale = 'zh-CN' | 'en'

export interface PaymentCopy {
  readonly pageTitle: string
  readonly pageSubtitle: string
  readonly honestyBannerBadge: string
  readonly honestyBannerText: string
  readonly actions: {
    readonly createRequest: string
    readonly refreshList: string
    readonly refreshingList: string
    readonly goToQuotes: string
    readonly retryLoad: string
    readonly resetFilters: string
    readonly viewDetails: string
    readonly openRecord: string
    readonly verifyLiveStatus: string
    readonly verifyingLiveStatus: string
    readonly closeDrawer: string
    readonly closeDrawerAria: string
    readonly cancelCreate: string
    readonly submitCreate: string
    readonly submittingCreate: string
    readonly backHome: string
  }
  readonly metrics: {
    readonly totalTitle: string
    readonly totalHint: string
    readonly pendingTitle: string
    readonly pendingHint: string
    readonly reviewTitle: string
    readonly reviewHint: string
    readonly completedTitle: string
    readonly completedHint: string
  }
  readonly filters: {
    readonly groupAriaLabel: string
    readonly searchLabel: string
    readonly searchPlaceholder: string
    readonly tabs: {
      readonly ALL: string
      readonly PENDING: string
      readonly PROCESSING: string
      readonly SUCCEEDED: string
      readonly EXPIRED: string
      readonly FAILED: string
      readonly DISPUTED: string
      readonly REFUNDED: string
    }
  }
  readonly states: {
    readonly loadingTitle: string
    readonly loadingDescription: string
    readonly errorBadge: string
    readonly errorTitle: string
    readonly errorDescription: string
    readonly errorForbidden: string
    readonly errorUnauthenticated: string
    readonly emptyTitle: string
    readonly emptyDescription: string
    readonly filterEmptyTitle: string
    readonly filterEmptyDescription: string
  }
  readonly statusBadges: {
    readonly PENDING: string
    readonly PROCESSING: string
    readonly SUCCEEDED: string
    readonly SUCCEEDED_SANDBOX: string
    readonly SUCCEEDED_OFFLINE: string
    readonly EXPIRED: string
    readonly FAILED: string
    readonly DISPUTED: string
    readonly REFUNDED: string
  }
  readonly envBadges: {
    readonly PSP_SANDBOX: string
    readonly PSP_LIVE: string
    readonly OFFLINE_WIRE: string
    readonly OFFLINE_LINK: string
  }
  readonly methods: {
    readonly PSP: string
    readonly BANK_TRANSFER: string
    readonly PAYMENT_LINK: string
  }
  readonly milestones: {
    readonly SAMPLE_FEE: string
    readonly DEPOSIT: string
    readonly BALANCE: string
    readonly CUSTOM: string
  }
  readonly table: {
    readonly caption: string
    readonly regionLabel: string
    readonly unnumberedQuote: string
    readonly originalCurrencyNote: string
    readonly columns: {
      readonly quoteAndMilestone: string
      readonly amount: string
      readonly methodAndEnv: string
      readonly status: string
      readonly expiresAt: string
      readonly action: string
    }
  }
  readonly drawer: {
    readonly titlePrefix: string
    readonly subtitle: string
    readonly honestyHeading: {
      readonly PSP_SANDBOX: string
      readonly OFFLINE_MANUAL: string
      readonly PSP_LIVE: string
    }
    readonly honestyBody: {
      readonly PSP_SANDBOX: string
      readonly OFFLINE_WIRE: string
      readonly OFFLINE_LINK: string
      readonly PSP_LIVE: string
    }
    readonly fields: {
      readonly requestId: string
      readonly quoteNumber: string
      readonly milestone: string
      readonly exactAmount: string
      readonly method: string
      readonly settlementEnv: string
      readonly livemodeState: string
      readonly status: string
      readonly expiresAt: string
      readonly statusChangedAt: string
    }
    readonly livemodeValues: {
      readonly live: string
      readonly sandbox: string
      readonly offlineNull: string
    }
    readonly statusChangedPendingHint: string
    readonly statusVerifySuccess: string
    readonly statusVerifyError: string
  }
  readonly createDialog: {
    readonly title: string
    readonly description: string
    readonly quoteSelectLabel: string
    readonly quoteIdInputLabel: string
    readonly quoteIdPlaceholder: string
    readonly loadingQuotesHint: string
    readonly noIssuedQuotesHint: string
    readonly allQuotesPaidHint: string
    readonly noRequestableHint: string
    readonly instalmentStates: { readonly paid: string; readonly requested: string; readonly open: string }
    readonly noOpenInstalment: string
    readonly instalmentRequested: string
    readonly methodLegend: string
    readonly pspConnectionLabel: string
    readonly noPspHint: string
    readonly payoutAccountLabel: string
    readonly noPayoutHint: string
    readonly transferRefLabel: string
    readonly transferRefHint: string
    readonly paymentLinkSelectLabel: string
    readonly paymentLinkCustomOption: string
    readonly paymentLinkUrlLabel: string
    readonly paymentLinkLabelField: string
    readonly allowedDomainsPrefix: string
    readonly paymentLinkUnavailable: string
    readonly noPspHintNoLinks: string
    /** {host} is the refused host */
    readonly paymentLinkHostRefused: string
    readonly milestoneSeqLabel: string
    readonly expiryDaysLabel: string
    readonly expiryDaysOptions: {
      readonly d3: string
      readonly d7: string
      readonly d14: string
      readonly d30: string
    }
    readonly noteLabel: string
    readonly notePlaceholder: string
    readonly validationMissingQuote: string
    readonly validationInvalidTransferRef: string
    readonly validationChooseAccount: string
    readonly validationMissingLink: string
    readonly submitFailedGeneric: string
    readonly submitFailedConflict: string
    readonly submitFailedPrecondition: string
    readonly submitFailedForbidden: string
    readonly submitFailedLinkNotAllowlisted: string
    readonly submitFailedNoAllowlistedDomains: string
    readonly submitFailedLinkNotHttps: string
    readonly submitFailedLinkInactive: string
    readonly submitFailedQuoteNotIssued: string
    readonly submitFailedQuoteExpired: string
    readonly submitFailedQuoteWithdrawn: string
    readonly submitFailedPspNotConnected: string
    readonly submitFailedPayoutMissing: string
    readonly submitFailedPaidInFull: string
    readonly noAccountToAdd: string
    readonly accountAddedNotice: string
    readonly submitFailedPayoutInactive: string
    readonly submitFailedPayoutMismatch: string
    readonly submitFailedDuplicateRequest: string
    readonly submitFailedInvalidMilestones: string
  }
}

export const PAYMENT_MESSAGES: Record<PaymentLocale, PaymentCopy> = {
  'zh-CN': {
    pageTitle: '收款请求与核销台账',
    pageSubtitle: '集中查看已签发报价单关联的里程碑收款单据、支付机构沙盒回执及线下电汇水单核销进度。',
    honestyBannerBadge: '平台不触碰交易资金',
    honestyBannerText:
      '所有货款均经支付机构托管收银台直付商户自有账户或线下银行电汇入账；沙盒测试回执与线下水单人工核销均如实分列，绝不折算假汇率或虚报实收资金。报价单上有买家邮箱时，新建的收款单会用邮件发给买家；是否发出见收款单页面。',
    actions: {
      createRequest: '新建收款请求',
      refreshList: '同步收款台账',
      refreshingList: '正在同步…',
      goToQuotes: '前往报价单管理',
      retryLoad: '重新读取收款列表',
      resetFilters: '重置筛选条件',
      viewDetails: '查看详情',
      openRecord: '打开收款单',
      verifyLiveStatus: '核验实时单据状态',
      verifyingLiveStatus: '正在核验…',
      closeDrawer: '关闭抽屉',
      closeDrawerAria: '关闭收款请求详情抽屉',
      cancelCreate: '取消',
      submitCreate: '确认发起收款请求',
      submittingCreate: '正在创建…',
      backHome: '返回控制台首页',
    },
    metrics: {
      totalTitle: '收款请求总数',
      totalHint: '当前工作区全部里程碑收款单',
      pendingTitle: '待买家付款',
      pendingHint: '有效期内等待买家支付或汇款',
      reviewTitle: '水单待核 / 处理中',
      reviewHint: '支付回调确认中或待财务核对水单',
      completedTitle: '已完成单据数',
      completedHint: '按原币种与沙盒/正式环境严格分列',
    },
    filters: {
      groupAriaLabel: '按收款单状态筛选',
      searchLabel: '检索报价单号、里程碑或渠道',
      searchPlaceholder: '输入报价单号（如 QT-2026）或里程碑名称',
      tabs: {
        ALL: '全部',
        PENDING: '待收款',
        PROCESSING: '水单待核 / 处理中',
        SUCCEEDED: '已收款',
        EXPIRED: '已失效',
        FAILED: '收款失败',
        DISPUTED: '争议中',
        REFUNDED: '已退款',
      },
    },
    states: {
      loadingTitle: '正在加载收款请求列表',
      loadingDescription: '正在从工作区账本读取里程碑收款单与渠道配置…',
      errorBadge: '收款台账读取失败',
      errorTitle: '暂时无法加载收款请求列表',
      errorDescription: '网络或账本服务暂时不可用，未伪造任何本地缓存金额。请稍后重新读取。',
      errorForbidden: '当前成员角色无权查看收款请求列表，请联系企业所有者或财务管理员。',
      errorUnauthenticated: '当前登录会话已失效，请重新登录后继续查看收款单据。',
      emptyTitle: '当前暂无收款请求记录',
      emptyDescription: '在报价单签发后，您可在此按定金、尾款或样品费里程碑发起收款请求。',
      filterEmptyTitle: '当前筛选条件下没有匹配的收款单',
      filterEmptyDescription: '请尝试切换其他状态标签或清空检索关键词。',
    },
    statusBadges: {
      PENDING: '待收款',
      PROCESSING: '水单待核 / 处理中',
      SUCCEEDED: '已收款（正式直连）',
      SUCCEEDED_SANDBOX: '已收款（沙盒测试回执）',
      SUCCEEDED_OFFLINE: '已登记线下核销',
      EXPIRED: '已失效',
      FAILED: '收款失败',
      DISPUTED: '争议处理中',
      REFUNDED: '已退款',
    },
    envBadges: {
      PSP_SANDBOX: '支付机构沙盒回执 · 非真实资金',
      PSP_LIVE: '直连支付机构正式模式',
      OFFLINE_WIRE: '线下电汇 · 水单人工核销',
      OFFLINE_LINK: '外部收款链接 · 人工对账核销',
    },
    methods: {
      PSP: '支付机构托管收银台',
      BANK_TRANSFER: '线下银行电汇',
      PAYMENT_LINK: '外部白名单收款链接',
    },
    milestones: {
      SAMPLE_FEE: '样品费',
      DEPOSIT: '订单定金',
      BALANCE: '出货前尾款',
      CUSTOM: '自定义里程碑',
    },
    table: {
      caption: '商户工作区收款请求明细表',
      regionLabel: '收款请求数据列表',
      unnumberedQuote: '待编号报价单',
      originalCurrencyNote: '原币种精确最小单位核算（零汇率折算）',
      columns: {
        quoteAndMilestone: '关联报价与里程碑',
        amount: '应收金额（原币种）',
        methodAndEnv: '收款方式与环境',
        status: '单据状态',
        expiresAt: '到期时刻',
        action: '操作',
      },
    },
    drawer: {
      titlePrefix: '收款请求详情',
      subtitle: '核对单据里程碑金额、结算环境真实标识与最新状态变更时间。',
      honestyHeading: {
        PSP_SANDBOX: '沙盒联调测试单据（未发生真实资金划转）',
        OFFLINE_MANUAL: '线下资金通道（凭银行水单或收款回执人工核销）',
        PSP_LIVE: '支付机构正式直连（资金直达商户自有账户）',
      },
      honestyBody: {
        PSP_SANDBOX: '该收款请求创建于支付机构测试连接。即使状态推进至已收款，亦仅代表沙盒回调验证通过，绝不代表生产账户实际到账资金。',
        OFFLINE_WIRE: '买家按锁定收款银行账户线下电汇并备注附言码。需由财务或企业所有者核对银行真实入账流水与电汇水单后登记核销，平台不代收货款且不折算汇率。',
        OFFLINE_LINK: '买家通过商户登记的外部白名单支付链接完成付款。需由财务核对外部机构实收账单后人工核销，平台不截留或托管资金。',
        PSP_LIVE: '买家在支付机构托管页面完成支付（平台绝不接触卡号或安全码），状态仅由验签后的支付机构正式回调推动。',
      },
      fields: {
        requestId: '收款请求单据标识',
        quoteNumber: '关联已签发报价单',
        milestone: '里程碑序号与说明',
        exactAmount: '精确应收金额',
        method: '收款通道类型',
        settlementEnv: '结算与核销环境',
        livemodeState: '支付机构账本模式',
        status: '当前状态机节点',
        expiresAt: '单据失效时刻',
        statusChangedAt: '状态最近变更时刻',
      },
      livemodeValues: {
        live: '正式模式',
        sandbox: '沙盒测试模式',
        offlineNull: '线下收款，不经支付机构',
      },
      statusChangedPendingHint: '点击下方“核验实时单据状态”从数据库读取精确变更时刻',
      statusVerifySuccess: '已从服务端复核最新单据状态与变更时间。',
      statusVerifyError: '暂时无法核验该单据实时状态，请稍后再次尝试。',
    },
    createDialog: {
      title: '新建里程碑收款请求',
      description: '基于已签发生效的报价单生成单次有效收款请求，系统将如实记录沙盒或线下核销属性。',
      quoteSelectLabel: '选择已签发报价单',
      quoteIdInputLabel: '已签发报价单标识（UUID）',
      quoteIdPlaceholder: '粘贴已签发报价单 UUID',
      loadingQuotesHint: '正在读取可用已签发报价单…',
      allQuotesPaidHint: '已签发的报价都已全额收款。需要再收款时请先发出一份新报价，或在下方填入报价单 UUID。',
      noRequestableHint: '现在没有可以发起收款的报价（已撤回或已过期的报价不能收款）。请发出一份新报价，或在下方填入报价单 UUID。',
      instalmentStates: { paid: '已收', requested: '已发起，未收到', open: '待收' },
      instalmentRequested: '这一期已发起收款，还没收到款。要提前收后面的期数，请选择它。',
      noOpenInstalment: '这份报价的每一期都已发起过收款请求。',
      noIssuedQuotesHint: '当前暂无已签发报价单记录，可前往报价单管理批准签发后再创建，或直接填入报价单 UUID。',
      methodLegend: '选择收款方式',
      pspConnectionLabel: '支付机构连接',
      noPspHint: '当前未检测到已启用收款能力的支付机构连接，请改选线下银行电汇或外部收款链接。',
      payoutAccountLabel: '锁定收款银行账户',
      noPayoutHint: '当前暂无已激活的收款银行账户，请先在企业贸易与收款设置中配置。',
      transferRefLabel: '电汇附言参考码（选填）',
      transferRefHint: '留空将自动生成唯一附言码；手动填写需为 6-35 位大写字母、数字或连字符。',
      paymentLinkSelectLabel: '选择已登记外部收款链接',
      paymentLinkCustomOption: '录入新的白名单收款链接',
      paymentLinkUrlLabel: '外部收款链接地址（HTTPS）',
      paymentLinkLabelField: '收款链接备注名称',
      allowedDomainsPrefix: '平台允许的外部收款域名：',
      paymentLinkUnavailable: '收款链接暂未开放，请使用银行电汇。',
      noPspHintNoLinks: '当前未检测到已启用收款能力的支付机构连接，请改选线下银行电汇。',
      paymentLinkHostRefused: '{host} 不在允许的收款链接域名名单中。',
      milestoneSeqLabel: '里程碑序号（1-10）',
      expiryDaysLabel: '收款单有效期',
      expiryDaysOptions: {
        d3: '3 天后到期',
        d7: '7 天后到期',
        d14: '14 天后到期',
        d30: '30 天后到期',
      },
      noteLabel: '收款说明备注（选填）',
      notePlaceholder: '向财务或买家的补充收款说明（最多 500 字）',
      validationMissingQuote: '请选择或填写有效的已签发报价单 UUID。',
      validationChooseAccount: '请选择收款账户',
      validationInvalidTransferRef: '电汇附言码须为 6-35 位大写英文字母、数字或连字符。',
      validationMissingLink: '请选择已有收款链接或输入合法的 HTTPS 白名单收款链接。',
      submitFailedGeneric: '创建收款请求失败，请检查所选报价单状态与收款渠道配置。',
      submitFailedConflict: '该报价单对应里程碑已存在有效收款请求，或报价单尚未签发。',
      submitFailedPrecondition: '所选收款渠道尚未就绪（缺少有效支付机构连接或锁定收款账户）。',
      submitFailedForbidden: '当前成员角色没有创建收款请求的权限。',
      submitFailedLinkNotAllowlisted: '收款链接域名不在平台允许的白名单内。请改用已开通的白名单收款域名：',
      submitFailedNoAllowlistedDomains: '当前环境尚未开通任何外部收款链接白名单域名，请联系平台管理员或改用线下银行电汇。',
      submitFailedLinkNotHttps: '外部收款链接必须为标准 HTTPS 地址（不得包含端口或内嵌账号密码）。',
      submitFailedLinkInactive: '所选外部收款链接已停用或不存在，请重新选择或录入新的白名单链接。',
      submitFailedQuoteNotIssued: '该报价单仍处于草稿状态，尚未正式批准签发；请先签发报价单后再创建收款请求。',
      submitFailedQuoteExpired: '该报价单已过有效期，无法继续发起收款请求；请复制并签发新的有效报价版本。',
      submitFailedQuoteWithdrawn: '该报价单已被撤回失效，无法继续发起收款请求。',
      submitFailedPspNotConnected: '当前工作区未连接具备收款能力的有效支付机构账户，请先连接支付机构或改选线下银行电汇。',
      noAccountToAdd: '这份报价买家已接受，但还没有挂收款账户。请先在“设置 > 收款”启用一个 {currency} 账户（新账户添加 24 小时后才能启用），再来这里发起收款。',
      accountAddedNotice: '这份报价发出时没有收款账户。创建收款请求后，买家会看到上面这个账户的收款信息；之后不能更换。',
      submitFailedPaidInFull: '这份报价已经全额收款，没有可再发起的收款。',
      submitFailedPayoutMissing:
        '这份报价发出时没有收款账户。买家已接受的，在发起收款时选择账户即可（没有可选账户时先到“设置 > 收款”启用一个同币种账户）；买家还没接受的：启用一个同币种账户后出一个新版本（链接不变），或复制报价并发出新的一份。',
      submitFailedPayoutInactive: '报价单上的收款账户已停用。买家还没接受时，出一个新版本（链接不变）；已接受的请复制报价并发出新的一份。',
      submitFailedPayoutMismatch: '所选收款银行账户与报价单签发时锁定的银行账户不一致，禁止中途更换收款账号。',
      submitFailedDuplicateRequest: '该报价单的当前里程碑已存在待收款单据，请勿重复创建。',
      submitFailedInvalidMilestones: '分期里程碑金额之和必须与报价单总金额严格相等，且里程碑序号须连续。',
    },
  },
  en: {
    pageTitle: 'Payment Requests & Reconciliation',
    pageSubtitle: 'Track milestone payment requests linked to issued quotes, PSP sandbox test receipts, and offline bank wire slip verification.',
    honestyBannerBadge: 'Non-Custodial Fund Architecture',
    honestyBannerText:
      'Buyers pay directly to your merchant PSP account or locked bank wire account. Sandbox test receipts and offline wire slip verifications are labeled transparently with zero fabricated exchange rates or simulated live balances. A new request is e-mailed to the buyer when the quote has a buyer e-mail address; the request page shows whether it went out.',
    actions: {
      createRequest: 'Create payment request',
      refreshList: 'Sync payment ledger',
      refreshingList: 'Syncing…',
      goToQuotes: 'Manage quotes',
      retryLoad: 'Reload payment requests',
      resetFilters: 'Reset filters',
      viewDetails: 'View details',
      openRecord: 'Open record',
      verifyLiveStatus: 'Verify live status',
      verifyingLiveStatus: 'Verifying…',
      closeDrawer: 'Close drawer',
      closeDrawerAria: 'Close payment request detail drawer',
      cancelCreate: 'Cancel',
      submitCreate: 'Create payment request',
      submittingCreate: 'Creating…',
      backHome: 'Back to dashboard home',
    },
    metrics: {
      totalTitle: 'Total Requests',
      totalHint: 'All milestone requests in this workspace',
      pendingTitle: 'Awaiting Payment',
      pendingHint: 'Active requests awaiting buyer payment or wire',
      reviewTitle: 'Slip Review / Processing',
      reviewHint: 'PSP webhook in flight or wire slip pending check',
      completedTitle: 'Completed Requests',
      completedHint: 'Separated strictly by currency and sandbox/live mode',
    },
    filters: {
      groupAriaLabel: 'Filter payment requests by status',
      searchLabel: 'Search by quote number, milestone, or channel',
      searchPlaceholder: 'Search quote number (e.g. QT-2026) or milestone label',
      tabs: {
        ALL: 'All',
        PENDING: 'Pending',
        PROCESSING: 'In Review / Processing',
        SUCCEEDED: 'Succeeded',
        EXPIRED: 'Expired',
        FAILED: 'Failed',
        DISPUTED: 'Disputed',
        REFUNDED: 'Refunded',
      },
    },
    states: {
      loadingTitle: 'Loading payment requests',
      loadingDescription: 'Reading milestone payment requests and active collection channels from the workspace ledger…',
      errorBadge: 'Ledger Read Failed',
      errorTitle: 'Unable to load payment requests right now',
      errorDescription: 'The payment ledger service is temporarily unavailable. No cached or synthetic balances are shown.',
      errorForbidden: 'Your current member role does not have permission to view payment requests. Contact your workspace owner or finance admin.',
      errorUnauthenticated: 'Your session has expired. Please sign in again to inspect payment requests.',
      emptyTitle: 'No payment requests yet',
      emptyDescription: 'Once a quote is approved and issued, create deposit, sample fee, or balance payment requests here.',
      filterEmptyTitle: 'No payment requests match the active filters',
      filterEmptyDescription: 'Try selecting another status filter or clearing the search query.',
    },
    statusBadges: {
      PENDING: 'Pending',
      PROCESSING: 'In Review / Processing',
      SUCCEEDED: 'Succeeded (Live PSP)',
      SUCCEEDED_SANDBOX: 'Succeeded (Sandbox Receipt)',
      SUCCEEDED_OFFLINE: 'Reconciled (Offline)',
      EXPIRED: 'Expired',
      FAILED: 'Failed',
      DISPUTED: 'Disputed',
      REFUNDED: 'Refunded',
    },
    envBadges: {
      PSP_SANDBOX: 'PSP Sandbox Receipt (No Live Funds)',
      PSP_LIVE: 'Direct PSP Live Mode',
      OFFLINE_WIRE: 'Bank Wire · Manual Slip Verification',
      OFFLINE_LINK: 'External Link · Manual Verification',
    },
    methods: {
      PSP: 'PSP Hosted Checkout',
      BANK_TRANSFER: 'Offline Bank Wire',
      PAYMENT_LINK: 'Allowlisted Payment Link',
    },
    milestones: {
      SAMPLE_FEE: 'Sample Fee',
      DEPOSIT: 'Order Deposit',
      BALANCE: 'Pre-shipment Balance',
      CUSTOM: 'Custom Milestone',
    },
    table: {
      caption: 'Workspace payment requests ledger',
      regionLabel: 'Payment requests table',
      unnumberedQuote: 'Unnumbered Quote',
      originalCurrencyNote: 'Exact minor-unit amount in original currency (no FX estimation)',
      columns: {
        quoteAndMilestone: 'Quote & Milestone',
        amount: 'Amount (Original Currency)',
        methodAndEnv: 'Method & Environment',
        status: 'Status',
        expiresAt: 'Expires',
        action: 'Action',
      },
    },
    drawer: {
      titlePrefix: 'Payment Request Details',
      subtitle: 'Inspect milestone amount, honest settlement environment classification, and latest status timestamp.',
      honestyHeading: {
        PSP_SANDBOX: 'Sandbox Test Receipt (No Production Funds Transferred)',
        OFFLINE_MANUAL: 'Offline Collection Channel (Manual Bank Slip / Receipt Verification)',
        PSP_LIVE: 'Direct Live PSP Settlement (Funds Go Directly to Merchant Account)',
      },
      honestyBody: {
        PSP_SANDBOX:
          'Created under a test PSP connection. Even when marked Succeeded, this only confirms a sandbox webhook event and never represents real settled cash.',
        OFFLINE_WIRE:
          'Buyer wires funds offline to your locked bank account with the transfer reference code. Finance or Owner must verify the bank slip against actual bank statements; the platform never holds funds or estimates FX rates.',
        OFFLINE_LINK:
          'Buyer pays through your allowlisted external payment link. Finance verifies settlement against your external provider statement; the platform never touches funds.',
        PSP_LIVE:
          'Buyer pays on the PSP hosted checkout page (card numbers and CVV never touch this platform). Status transitions are driven strictly by verified live PSP webhooks.',
      },
      fields: {
        requestId: 'Request Reference ID',
        quoteNumber: 'Linked Issued Quote',
        milestone: 'Milestone & Label',
        exactAmount: 'Exact Requested Amount',
        method: 'Collection Method',
        settlementEnv: 'Settlement Environment',
        livemodeState: 'Provider mode',
        status: 'Lifecycle Status',
        expiresAt: 'Expiration Time',
        statusChangedAt: 'Last Status Change',
      },
      livemodeValues: {
        live: 'Live mode',
        sandbox: 'Sandbox test mode',
        offlineNull: 'Offline, not through a payment provider',
      },
      statusChangedPendingHint: 'Select "Verify live status" below to read the exact timestamp from the database',
      statusVerifySuccess: 'Verified latest status and timestamp directly from the database.',
      statusVerifyError: 'Unable to verify live status right now. Please try again shortly.',
    },
    createDialog: {
      title: 'Create Milestone Payment Request',
      description: 'Issue a single-use payment request from an approved quote with transparent sandbox or offline tracking.',
      quoteSelectLabel: 'Select issued quote',
      quoteIdInputLabel: 'Issued quote UUID',
      quoteIdPlaceholder: 'Enter issued quote UUID',
      loadingQuotesHint: 'Loading issued quotes…',
      allQuotesPaidHint: 'Every issued quote is already paid in full. To request more, send a new quote first, or enter a quote UUID below.',
      noRequestableHint: 'No quote can take a payment request now (withdrawn and expired quotes cannot). Send a new quote, or enter a quote UUID below.',
      instalmentStates: { paid: 'Paid', requested: 'Requested, not paid yet', open: 'Open' },
      instalmentRequested: 'This instalment is already requested and not paid yet. Choose a later one to request it ahead.',
      noOpenInstalment: 'Every instalment of this quote already has a payment request.',
      noIssuedQuotesHint: 'No issued quotes loaded yet. Approve and send a quote first, or enter an issued quote UUID below.',
      methodLegend: 'Collection method',
      pspConnectionLabel: 'Active PSP connection',
      noPspHint: 'No active PSP connection with payment capability detected. Switch to Offline Bank Wire or Payment Link.',
      payoutAccountLabel: 'Locked payout bank account',
      noPayoutHint: 'No active payout bank account configured yet. Configure one under trade and payment settings.',
      transferRefLabel: 'Wire transfer reference (optional)',
      transferRefHint: 'Leave blank to auto-generate, or enter 6-35 uppercase letters, digits, or hyphens.',
      paymentLinkSelectLabel: 'Registered external payment link',
      paymentLinkCustomOption: 'Enter a new allowlisted payment link',
      paymentLinkUrlLabel: 'External payment link URL (HTTPS)',
      paymentLinkLabelField: 'Payment link label',
      allowedDomainsPrefix: 'Allowlisted payment link domains: ',
      paymentLinkUnavailable: 'Payment links are not available yet. Use bank transfer.',
      noPspHintNoLinks: 'No active PSP connection with payment capability detected. Switch to Offline Bank Wire.',
      paymentLinkHostRefused: '{host} is not on the list of allowed payment link domains.',
      milestoneSeqLabel: 'Milestone sequence (1-10)',
      expiryDaysLabel: 'Request validity window',
      expiryDaysOptions: {
        d3: 'Expires in 3 days',
        d7: 'Expires in 7 days',
        d14: 'Expires in 14 days',
        d30: 'Expires in 30 days',
      },
      noteLabel: 'Payment note (optional)',
      notePlaceholder: 'Optional remittance or milestone note (up to 500 characters)',
      validationMissingQuote: 'Please select or enter a valid issued quote UUID.',
      validationChooseAccount: 'Choose the receiving account',
      validationInvalidTransferRef: 'Transfer reference must be 6-35 uppercase letters, digits, or hyphens.',
      validationMissingLink: 'Select an existing payment link or enter a valid HTTPS allowlisted URL.',
      submitFailedGeneric: 'Unable to create payment request. Check quote status and channel settings.',
      submitFailedConflict: 'An active payment request already exists for this milestone, or the quote is not issued yet.',
      submitFailedPrecondition: 'The selected payment channel does not have an active connection or payout account.',
      submitFailedForbidden: 'Your member role does not have permission to create payment requests.',
      submitFailedLinkNotAllowlisted: 'Payment link domain is not on the platform allowlist. Use an allowed provider host:',
      submitFailedNoAllowlistedDomains:
        'No external payment link domains are allowlisted in this environment. Contact a platform administrator or use Offline Bank Wire.',
      submitFailedLinkNotHttps: 'Payment link must be a standard HTTPS URL without custom ports or embedded credentials.',
      submitFailedLinkInactive: 'The selected payment link is inactive or missing. Choose another link or enter a new allowlisted URL.',
      submitFailedQuoteNotIssued: 'This quote is still in Draft and has not been issued yet. Approve and send the quote before creating a payment request.',
      submitFailedQuoteExpired: 'This quote has passed its validity date. Duplicate and issue an updated quote before requesting payment.',
      submitFailedQuoteWithdrawn: 'This quote has been withdrawn and can no longer accept payment requests.',
      submitFailedPspNotConnected: 'No active PSP connection with payment capability is configured. Connect a PSP account or switch to Offline Bank Wire.',
      noAccountToAdd:
        'The buyer has accepted this quote and it has no bank account yet. Turn on a {currency} account under Settings > Payments (a new one can be turned on 24 hours after you add it), then request payment here.',
      accountAddedNotice:
        'This quote was sent without a bank account. When you create the request, the buyer will see these bank details. They cannot be changed afterwards.',
      submitFailedPaidInFull: 'This quote is already paid in full; there is nothing left to request.',
      submitFailedPayoutMissing:
        'This quote was sent without a bank account. If the buyer has accepted it, choose the account when you request payment (turn one on in that currency under Settings > Payments if none is listed). If not accepted yet, keep one account in that currency active, then issue a new version under the same link, or duplicate the quote and send the new one.',
      submitFailedPayoutInactive:
        'The bank account on this quote is no longer active. Issue a new version under the same link if the buyer has not accepted yet, or duplicate the quote and send the new one.',
      submitFailedPayoutMismatch: 'The selected bank account does not match the payout account locked when this quote was issued.',
      submitFailedDuplicateRequest: 'An active payment request already exists for this quote milestone.',
      submitFailedInvalidMilestones: 'Milestone amounts must sum to the exact quote total with consecutive sequence numbers.',
    },
  },
}

export function normalizePaymentLocale(locale: string): PaymentLocale {
  return locale === 'en' || locale.toLowerCase().startsWith('en-') ? 'en' : 'zh-CN'
}

export function getPaymentCopy(locale: string): PaymentCopy {
  return PAYMENT_MESSAGES[normalizePaymentLocale(locale)]
}
