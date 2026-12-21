# 任务清单

> 本文件由 `node tools/eng/cli.mjs render` 生成，不要手工编辑；要改任务用 `eng task …` 命令。

项目：外贸 AI 建站与经营平台 · 阶段：foundation · 需求基线：V4.4 · 共 1687 个任务

| 状态 | 数量 |
|---|---|
| 等待依赖（pending） | 52 |
| 就绪（ready） | 1290 |
| 进行中（in_progress） | 0 |
| 已中断（interrupted） | 0 |
| 待审查（under_review） | 0 |
| 测试中（testing） | 0 |
| 失败（failed） | 0 |
| 外部阻塞（blocked） | 10 |
| 已通过（passed） | 19 |
| 已完成（completed） | 316 |

## 就绪（ready）· 1290

| ID | 标题 | 类型 | 优先级 | 依赖 | 模块 | 认领者 | 证据 | 检查点 |
|---|---|---|---|---|---|---|---|---|
| XR-ADM-INQUIRY-CATALOG-ACTIONS-WIRE | 独立交叉评审 ADM-INQUIRY-CATALOG-ACTIONS-WIRE（PR #1272） | review | P0 |  | D2 |  |  |  |
| XR-ADM-MOBILE-APPROVAL-AUTH-LOOP | 独立交叉评审 ADM-MOBILE-APPROVAL-AUTH-LOOP（PR #1274） | review | P0 |  | I3 |  |  |  |
| XR-ADM-MOBILE-HOME-WIRE | 独立交叉评审 ADM-MOBILE-HOME-WIRE（PR #1244） | review | P0 |  | I3 |  |  |  |
| XR-ADM-MOBILE-INQUIRY-DETAIL | 独立交叉评审 ADM-MOBILE-INQUIRY-DETAIL（PR #1243） | review | P0 |  | D2 |  |  |  |
| XR-ADM-OVERLAY-CONFIRM-DIALOG | 独立交叉评审 ADM-OVERLAY-CONFIRM-DIALOG（PR #1242） | review | P0 |  | I3 |  |  |  |
| XR-ADM-PAYMENTS-LIST-DRAWER-UI | 独立交叉评审 ADM-PAYMENTS-LIST-DRAWER-UI（PR #1288） | review | P0 |  | E3 |  |  |  |
| XR-ADM-QUOTE-PRICE-SOURCE-GUARD | 独立交叉评审 ADM-QUOTE-PRICE-SOURCE-GUARD（PR #1240） | review | P0 |  | E1 |  |  |  |
| XR-DOMAIN-C8-UI-WIRE | 独立交叉评审 DOMAIN-C8-UI-WIRE（PR #1292） | review | P0 |  | C8 |  |  |  |
| A1-HOME-FACT-REENTRY-DOT5 | 锁定商户重登后从首页待办找回跨批次待同步草稿 | review | P1 | FRZ-04、FRZ-09、PKG-18 | A1 |  |  |  |
| A1-PROVISION-OWNER-RETRY-DOT5 | 验收开户合成事务中断后重试与店主状态回读 | review | P1 | FRZ-04、FRZ-09、PKG-18 | A1 |  |  |  |
| A1-TERMS-VERSION-RECEIPT-PG-DOT5 | 锁定工作区协议版本更新后的历史回执与重读 | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | A1 |  |  |  |
| A2-COMPANY-FIGURES-INTAKE-DOT5 | 核验已确认员工人数在设置页仍显示空白 | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18、PKG-30 | A2 |  |  |  |
| A2-DELEGATED-FACT-RPC-DOT5 | 锁定管理员代邀编辑后的商品事实协作与操作归属 | review | P1 | PKG-04、PKG-08、PKG-15、PKG-27 | A2 |  |  |  |
| A2-DUAL-INVITE-ROLE-DOT5 | 锁定同一协作者在两店独立受邀时的岗位与原邀请归属 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-04、PKG-18 | A2 |  |  |  |
| A2-INVITE-SEAT-RETRY-DOT5 | 锁定团队末位名额占满后的原邀请恢复与审计 | review | P1 | PKG-04、PKG-13、PKG-15、PKG-27 | A2 |  |  |  |
| A2-MEMBER-INVITE-ISSUE-PG | 由获授权的商户成员在 PostgreSQL 签发普通邮箱邀请（Dot2） | feature | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-04、PKG-18 | A2 |  |  |  |
| A2-OWNER-PROFILE-PUBLISH-DOT5 | 锁定工作区交接后新店主确认公司人数到买家页的独立切换 | review | P1 | PKG-04、PKG-08、PKG-25 | A2 |  |  |  |
| A2-OWNERSHIP-HANDOFF-AUDIT-DOT5 | 锁定工作区所有权正常交割与审计记录 | review | P1 | PKG-04、PKG-12、PKG-13 | A2 |  |  |  |
| A2-REINVITE-SALES-INBOX-DOT5 | 锁定七天后重邀业务员、跨工作区切换与分单回读 | review | P1 | PKG-04、PKG-10、PKG-13、PKG-15、PKG-27 | A2 |  |  |  |
| A2-STORY-TEAM-RETURN-DOT5 | 锁定入驻团队多语故事确认后换成员回读与审计归属 | review | P1 | FRZ-04、FRZ-09、PKG-18 | A2 |  |  |  |
| A2-TERMS-DRAFT-HANDOFF-DOT5 | 锁定团队贸易术语草稿遇同事先保存后的重读与接续 | review | P1 | FRZ-04、FRZ-09、PKG-18 | A2 |  |  |  |
| A2-VIEWER-LOGO-REFRESH-DOT5 | 锁定只读成员从公司与品牌设置回读店主换标及取消选择 | review | P1 | FRZ-04、FRZ-09、PKG-34 | A2 |  |  |  |
| A2-WORKSPACE-ROSTER-RPC-DOT5 | 锁定成员邀请和移除后的实际工作区清单 | review | P1 | PKG-04、PKG-13、PKG-15、PKG-27 | A2 |  |  |  |
| A3-CHURN-PUBLISH-CUTOFF-DOT5 | A3 发布或退订后的两次向导提醒资格独立验收 | review | P1 | PKG-03、PKG-04、PKG-09、PKG-13、PKG-19 | A3 |  |  |  |
| A3-FIRST-ROLLBACK-WIZARD | 首发冒烟回滚后，向导不再记为已发布并保留提醒资格 | fix | P1 | PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-16、PKG-19、PKG-25、PKG-31 | A3 |  |  |  |
| A3-FIRST-STEP-INTAKE-DOT5 | 核对开通向导首步持久化断点并登记行业确认 | review | P1 | FRZ-04、FRZ-09、PKG-13、PKG-18 | A3 |  |  |  |
| A3-FOLLOWUP-ATTRIBUTE-RETURN-DOT5 | 锁定完成向导后从产品待办补录双语规格并返回 | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-01、PKG-18、PKG-30 | A3 |  |  |  |
| A3-INDUSTRY-CHECKPOINT-PG | 确认行业和业务类型后续做目标市场 | feature | P1 | FRZ-04、FRZ-09、PKG-01、PKG-18 | A3 |  |  |  |
| A3-INDUSTRY-CONFIRM-HTTP | 商户经后台提交行业和业务类型并从目标市场续做 | feature | P1 | FRZ-04、FRZ-09、PKG-18 | A3 |  |  |  |
| A3-INDUSTRY-CONFIRM-HTTP-INTAKE-DOT5 | 复核向导行业确认的 HTTP 断点并登记后台适配 | review | P1 | FRZ-04、FRZ-09、PKG-18 | A3 |  |  |  |
| A3-MARKETS-CHECKPOINT-PG | Dot2：持久化目标市场与站点语言并续做上传资料 | feature | P1 | FRZ-04、FRZ-09、PKG-01、PKG-18 | A3 |  |  |  |
| A3-MARKETS-INTAKE-DOT5 | 核验确认行业后目标市场和站点语言没有可续做的服务端断点 | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18、PKG-34 | A3 |  |  |  |
| A3-PACK-UPGRADE-READBACK-DOT5 | 锁定向导首次选择行业后再次打开与升级差异同版 | review | P1 | FRZ-04、FRZ-09、PKG-18 | A3 |  |  |  |
| A3-PROGRESS-RECEIPT-RETRY-DOT5 | 锁定商户向导首次进度回执丢失后的双语续读 | review | P1 | FRZ-04、FRZ-09、PKG-18 | A3 |  |  |  |
| A3-RPC-CONTACT-EXPIRY-ACCEPT-DOT5 | 独立验收：商户续做保留进度，联系方式过期后重新核验 | review | P1 | FRZ-05、PKG-04、PKG-08、PKG-13、PKG-15 | A3 |  |  |  |
| A3-SAMPLE-PREVIEW-CLEAR-DOT5 | 锁定重新打开向导与独立清除示例预览 | review | P1 | PKG-04、PKG-13、PKG-15 | A3 |  |  |  |
| A3-TEAM-RESUME-RPC-DOT5 | 锁定业主与受邀编辑接力续做向导及逐步操作记录 | review | P1 | PKG-04、PKG-12、PKG-13、PKG-15 | A3 |  |  |  |
| A3-WIZARD-BOOT-RETRY-DOT5 | 锁定开店向导首次进入失败后的重试与换会话恢复 | review | P1 | FRZ-04、FRZ-09 | A3 |  |  |  |
| A3-WIZARD-FIRST-RELEASE-DOT5 | 锁定两个向导分时续做后首发版本与买家页一致 | review | P1 | PKG-04、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | A3 |  |  |  |
| A3-WIZARD-QUIET-RESUME-DOT5 | 锁定通知设置后本人免打扰与团队向导断点分别恢复 | review | P1 | FRZ-04、PKG-18、PKG-34 | A3 |  |  |  |
| A4-KYB-APPEAL-REPLAY-DOT5 | 锁定企业补件申诉各阶段的正常重放 | review | P1 | FRZ-05、PKG-03、PKG-04 | A4 |  |  |  |
| A4-KYB-INBOX-RECEIPT-DOT5 | 锁定企业补件状态与双语站内消息已读回执相互独立 | review | P1 | FRZ-04、FRZ-09、PKG-18、PKG-34 | A4 |  |  |  |
| A4-KYB-REVIEW-STATUS-DOT5 | 锁定企业复核轮次到商户状态回读 | review | P1 | FRZ-04、FRZ-05、PKG-18 | A4 |  |  |  |
| A4-KYB-SETTINGS-INTAKE-DOT5 | 核对企业验证已通过但设置仍显示未提交 | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18 | A4 |  |  |  |
| A4-T1-DOMAIN-HANDOFF-DOT5 | 锁定企业复核通过后原商户会话开启自有域名申请 | review | P1 | PKG-04、PKG-09、PKG-13、PKG-15、PKG-27 | A4 |  |  |  |
| A4-TRUST-REBUILD-WORKER-DOT5 | 锁定企业核验升级后重发站点的收录指令切换 | review | P1 | FRZ-05、PKG-04、PKG-09、PKG-13、PKG-14、PKG-31 | A4 |  |  |  |
| A5-ASSET-UNLINK-USAGE-PG-DOT5 | 锁定共享商品图解除关联与清理后商户用量页的差异 | review | P1 | FRZ-04、FRZ-09、PKG-18 | A5 |  |  |  |
| A5-ASSET-USAGE-ROUNDTRIP-DOT5 | 锁定素材元数据写入到后台用量汇总 | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | A5 |  |  |  |
| A5-DISPUTE-SNAPSHOT-RPC-DOT5 | 锁定有在途预留时同工单冲正重放与商户可用余额 | review | P1 | PKG-05、PKG-15、PKG-25 | A5 |  |  |  |
| A5-HOLD-BUDGET-RETURN-DOT5 | 锁定在途冻结、取消与按实结算后的可用预算 | review | P1 | FRZ-05、PKG-03、PKG-05 | A5 |  |  |  |
| A5-INVOICE-HISTORY-INTAKE-DOT5 | 核对已有票据引用时商户历史表仍显示空白 | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18 | A5 |  |  |  |
| A5-INVOICE-REF-READ-PG | Dot2：只读列出本店已有票据引用 | feature | P1 | FRZ-04、PKG-18 | A5 |  |  |  |
| A5-ZERO-INBOX-RPC-DOT5 | 锁定未充值商户手工改站前后可持续收取原文询盘 | review | P1 | PKG-05、PKG-10、PKG-14、PKG-15、PKG-25 | A5 |  |  |  |
| A6-ALL-CHANNELS-FAILED-OPS-ALERT | 全渠道失败通知接入运营告警与恢复 | feature | P1 | FRZ-04、PKG-15、PKG-18、PKG-34 | A6 |  |  |  |
| A6-DEVICE-RECEIPT-RETENTION-DOT5 | 锁定停用推送设备后原通知和备用邮件的回执历史 | review | P1 | FRZ-04、FRZ-09、PKG-18、PKG-34 | A6 |  |  |  |
| A6-DIGEST-ROUTING-ISOLATION-QA | 锁定同一成员跨租户询盘摘要的静默、撤销外发与推送回退隔离 | feature | P1 |  | A6 |  |  |  |
| A6-DUAL-PUSH-READ-DOT5 | 锁定发布通知双设备分批送达与站内已读互不干扰 | review | P1 | FRZ-04、PKG-18、PKG-34 | A6 |  |  |  |
| A6-ESCALATION-FORM-PG-DOT5 | 锁定询盘提醒表单保存成功但回执丢失时只读恢复 | review | P1 | FRZ-04、FRZ-09、PKG-18 | A6 |  |  |  |
| A6-ESCALATION-TEAM-REBASE-DOT5 | 锁定店主与管理员分改询盘提醒和升级分钟后的重读接续 | review | P1 | FRZ-04、FRZ-09、PKG-18 | A6 |  |  |  |
| A6-FAILURE-ALERT-INTAKE-DOT5 | 核对全渠道失败计数与运营告警缺口并登记后续 | review | P1 | FRZ-04、PKG-18、PKG-34 | A6 |  |  |  |
| A6-INBOX-EVENT-INTAKE-DOT5 | 核对站内消息中网站发布成功与失败为何都只显示通知 | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18、PKG-34 | A6 |  |  |  |
| A6-INBOX-EVENT-KIND-PG | Dot2：站内消息入库可显式保留可通知事件类型 | feature | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | A6 |  |  |  |
| A6-INBOX-HTTP-REPLAY-DOT5 | 锁定站内信已读后重投仍只留一条且不复亮 | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | A6 |  |  |  |
| A6-INBOX-WINDOW-ACK-DOT5 | 锁定站内信滑出最近五十条后的延迟已读与未读点 | review | P1 | FRZ-04、FRZ-09、PKG-18、PKG-34 | A6 |  |  |  |
| A6-INQUIRY-CLOCK-SPLIT-DOT5 | 锁定商户调整提醒和升级时限不改首响逾期数 | review | P1 | FRZ-04、FRZ-09、PKG-15、PKG-18 | A6 |  |  |  |
| A6-INQUIRY-PREF-VIEW-PG-DOT5 | 锁定设置页两类询盘摘要与个人免打扰的实际回读 | review | P1 | FRZ-04、FRZ-09、PKG-18 | A6 |  |  |  |
| A6-PREF-COMPOSITION-ACCEPT-DOT5 | 独立验收：租户询盘阈值、成员静默与有效偏好读取 | review | P1 | FRZ-04、FRZ-05、PKG-34 | A6 |  |  |  |
| A6-PUSH-DEVICE-PREF-ROUNDTRIP-DOT5 | 锁定停用单台推送设备后的网站发布偏好和站内未读 | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | A6 |  |  |  |
| A7-CHANGELOG-RECALL-DOT5 | 锁定商户刷新已撤回中文更新说明和更正重发后的双语读回 | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18 | A7 |  |  |  |
| A7-FIRST-RELEASE-RETRY-DOT5 | 锁定商户首发上传中断后的自助指引和重试恢复 | review | P1 | PKG-09、PKG-13、PKG-14、PKG-15、PKG-25 | A7 |  |  |  |
| A7-FORM-PROBE-RETRY-DOT5 | 锁定一键诊断表单暂时失败后的指引和重试恢复 | review | P1 | PKG-10、PKG-13、PKG-15 | A7 |  |  |  |
| A7-MERCHANT-TICKET-CREATE-PG | 普通商户工单和本人首条消息一起保存 | feature | P1 | FRZ-04、FRZ-09、PKG-15、PKG-18 | A7 |  |  |  |
| A7-OWN-TICKET-LIST-READ-PG | 商户按当前身份查看本人已提交的普通工单列表 | feature | P1 |  | A7 |  |  |  |
| A7-PLATFORM-DOMAIN-DIAGNOSTIC-FIX | A7-03 平台子域的默认诊断与点名诊断均以本租户已挂接路由为准 | fix | P1 | PKG-03、PKG-04、PKG-09、PKG-13、PKG-15 | A7 |  |  |  |
| A7-RELEASE-FACT-GUIDE-DOT5 | 锁定站点发布受阻后的双语事实指引与修复复查 | review | P1 | FRZ-03、FRZ-04、FRZ-09、PKG-18 | A7 |  |  |  |
| A7-SAME-SUBJECT-LIFECYCLE-DOT5 | 锁定商户同题普通工单和网站工单各自的办结、关闭与重开进度 | review | P1 | FRZ-04、FRZ-09、PKG-15、PKG-18 | A7 |  |  |  |
| A7-SOCIAL-DIAGNOSTIC-EXPIRY-DOT5 | 锁定社媒连接到期和断开后的自助诊断 | review | P1 | PKG-04、PKG-12、PKG-13、PKG-15 | A7 |  |  |  |
| A7-SUPPORT-SNAPSHOT-AUDIT-DOT5 | 锁定工单升级时的分租户诊断快照与审计 | review | P1 | PKG-03、PKG-04、PKG-09、PKG-10、PKG-12、PKG-13 | A7 |  |  |  |
| A7-TICKET-FIRST-DUE-PG | Dot2：按工作日历为普通工单写入首次响应期限 | feature | P1 | FRZ-04、PKG-15、PKG-18 | A7 |  |  |  |
| A7-TICKET-SAVE-INTAKE-DOT5 | 核对商户普通工单与首条消息的保存入口并登记缺口 | review | P1 | FRZ-04、PKG-13、PKG-18 | A7 |  |  |  |
| A7-TICKET-SCREENSHOT-INTAKE-DOT5 | 核对商户普通工单是否能关联已验证的截图 | review | P1 | FRZ-04、FRZ-09、PKG-13、PKG-15、PKG-18 | A7 |  |  |  |
| A7-TICKET-SLA-INTAKE-DOT5 | 核对商户普通工单首响期限的计算与回读来源 | review | P1 | FRZ-04、FRZ-09、PKG-13、PKG-15、PKG-18 | A7 |  |  |  |
| A7-WIZARD-HELP-LOCALES-DOT5 | 锁定商户恢复向导后十一步中英文帮助与单语换版 | review | P1 | FRZ-03、FRZ-04、FRZ-09 | A7 |  |  |  |
| ADM-AI-CONSENT | 商户后台 /settings/ai/consent 数据处理同意书 v1.3 签署阅读门禁、B-010 草案水印拦截、撤回影响矩阵与成员确认进度（UI-DK-23b / P1） | feature | P1 |  | H1 |  |  |  |
| ADM-AI-CONSENT-AUTHORITATIVE-RECEIPT | 签署或撤回 AI 处理同意书后只展示服务端确认结果 | fix | P1 |  | H1 |  |  |  |
| ADM-AI-CONSENT-MEMBER-PROGRESS-AUTHORITY | 商户 AI 同意书成员进度不得把本地操作显示为已确认 | fix | P1 |  | H1 |  |  |  |
| ADM-AI-ROUTING-PREFS | 商户后台：模型路由偏好矩阵、单任务月预算上限与超预算拦截/降级工作台（P1） | feature | P1 |  | H1 |  |  |  |
| ADM-ANALYTICS-OVERVIEW-LIVE | 商户后台数据分析经营表现总览：每日浏览量时间窗、Top 10 商品排行与桌面转化漏斗（UI-DK-16 / P1） | feature | P1 |  | G1 |  |  |  |
| ADM-ANALYTICS-WEEKLY-UI | 商户后台数据分析趋势、热门商品与周报收件人真接口工作台闭环（UI-DK-16 / P1） | feature | P1 |  |  |  |  |  |
| ADM-ASSET-FILE-PICKER | 桌面素材库按钮打开既有原生文件选择器 | fix | P1 | FRZ-09、ADM-UI | B5 |  |  |  |
| ADM-ASSET-IMAGE-ALT-GET | 商户后台：按开放语种读取本租户单张图片的已存替代文本 | feature | P1 | FRZ-09、PKG-18、PKG-34 | B5 |  |  |  |
| ADM-ASSET-STORAGE-USAGE | 商户后台：从素材页查看素材与派生文件的逻辑存储用量 | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B5 |  |  |  |
| ADM-ASSET-STORAGE-USAGE-GET | 商户后台：只读查询本租户素材与派生文件的逻辑存储字节数 | feature | P1 | FRZ-09、PKG-04、PKG-08 | B5 |  |  |  |
| ADM-ASSET-UNCONNECTED-STATES | 桌面素材库未读目录时不再误报零项、空库或零引用 | fix | P1 | FRZ-09、ADM-UI | B5 |  |  |  |
| ADM-ASSET-UPLOAD-LIVE | 商户后台：素材签名直传进度入库、失败单条重试、多语种替代文本弹窗与实拍位硬边界专页（UI-DK-13a / P1） | feature | P1 |  | B5 |  |  |  |
| ADM-ASSETS-STORAGE-LIVE | 素材工作台直连存储用量 API、上传预检去重、失败重试与分组筛选闭环（UI-CT-05a / P1） | feature | P1 |  | B5 |  |  |  |
| ADM-AUDIT-LOG-UI | 商户后台 /settings/audit 审计日志多维筛选、403 无权态与二次验证导出工作台（UI-MB-08 / P1） | feature | P1 |  | A2 |  |  |  |
| ADM-AUTOMATION-APPROVALS-UI | 商户后台 /automation/approvals 自动化授权与审批中心（UI-DK-15 / P1） | feature | P1 |  | G1 |  |  |  |
| ADM-AUTOMATION-GRANTS | 商户后台：常设自动化授权签署续签撤销、四档自主度分级升级评估与工作流人工审批工作台（UI-DK-15 / P1） | feature | P1 |  | H6 |  |  |  |
| ADM-AUTOMATION-KILL-SWITCH | 商户后台：一键暂停全部或社媒自动化、失败防误报已暂停、顶栏常驻暂停横幅与二次确认恢复专页（P1） | feature | P1 |  | H6 |  |  |  |
| ADM-AUTOMATION-PAUSE-API | 自动化一键暂停读写接口 GET/PUT /api/automation/pause | feature | P1 |  |  |  |  |  |
| ADM-COMMAND-PALETTE-WORKBENCH | 商户后台：全局快捷搜索命令面板、键盘上下键焦点闭环与跨模块直达专页（P1） | feature | P1 |  | I3 |  |  |  |
| ADM-COMPANY-STORY-TRADETERMS-UI | 企业故事乐观基线、国际贸易条款与收款方式及数字事实待同步页面工作台（UI-DK-19 / P1） | feature | P1 |  | B3 |  |  |  |
| ADM-CONTENT-F04-STATES | 补齐商户内容工作台与 F04 询盘通知恢复状态画框 | fix | P1 |  |  |  |  |  |
| ADM-COST-CAP-DIALOG | 额度 1.5x 成本上限确认弹窗、暂停/恢复与放行回执（UI-OV-11a / P1） | feature | P1 |  | A5 |  |  |  |
| ADM-CRM-CONTACT-IMPORT | 商户在客户页选择 CSV 并填写来源后明确导入联系人 | feature | P1 | FRZ-09、ADM-UI、PKG-10 | D4 |  |  |  |
| ADM-CRM-CONTACTS-LIVE | 商户后台客户名录分页检索、详情抽屉、隐私二次验证导出删除、导入失败行下载与跟进移交专页 | feature | P1 |  | D3 |  |  |  |
| ADM-CRM-DEAL-BASELINES | 商户按页读取本人未关闭商机的跟进日期和预计金额编辑基线 | feature | P1 | FRZ-09、PKG-04、PKG-10、PKG-34 | D4 |  |  |  |
| ADM-CRM-DEAL-RESCHEDULE | 商户为本人未关闭商机显式调整跟进日期 | feature | P1 | FRZ-09、ADM-UI、PKG-18 | D4 |  |  |  |
| ADM-CRM-DRAWER-FOCUS | 桌面客户列表关闭新增说明与详情抽屉时归焦至本次触发按钮 | fix | P1 | FRZ-09、ADM-UI | D4 |  |  |  |
| ADM-CRM-DUE-FOLLOWUPS | D4 商户端读取本人截至指定日期最早到期的商机跟进 | feature | P1 | FRZ-09、PKG-04、PKG-10、PKG-34 | D4 |  |  |  |
| ADM-CRM-DUE-FOLLOWUPS-VIEW | D4 在客户页按所选截止日查看本人最早到期的商机跟进 | feature | P1 | FRZ-09、ADM-UI | D4 |  |  |  |
| ADM-CRM-IMPORT-PREVIEW | 客户 CSV 导入前 20 行预览、列映射、逐行结果与失败行单独重试专页工作台（UI-MB-11a） | feature | P1 |  | D4 |  |  |  |
| ADM-CRM-OPEN-DEALS | 客户页按需查看本人未关闭商机、跟进日和内部预计金额 | feature | P1 | FRZ-09、ADM-UI、PKG-10 | D4 |  |  |  |
| ADM-CUSTOMERS-CRM-LIVE | 客户工作台直连 CRM 随访与商机基线 API、详情抽屉与隐私导出删除确认闭环（UI-DK-03 / P1） | feature | P1 |  | D4 |  |  |  |
| ADM-DELIVERY-RECEIPTS | 站点交付冒烟回执、历史只读质检报告抽屉与手机发布质检归档页（UI-OV-12 / MOBILE-QA-ARCHIVE） | feature | P1 |  | C6 |  |  |  |
| ADM-DIALOGS-EXPORT-SPAM-PRODUCT | 客户数据导出隐私脱敏、垃圾询盘归档/永久拉黑、新建产品与商品上下架/归档/删除生命周期确认工作台（UI-OV-09a） | feature | P1 |  | G6 |  |  |  |
| ADM-DISPUTE-BANKSLIP | 拒付举证、水单流水匹配与退款授权检查工作台（UI-MB-13b / P1） | feature | P1 |  | E4 |  |  |  |
| ADM-EDITOR-AI-SANDBOX-HINT | 修复英文编辑器开发模式下沙盒指令提示误显示为翻译键 | fix | P1 | FRZ-09、ADM-UI、C3-PUCK-C | C3 |  |  |  |
| ADM-EDITOR-AI-STALE-PROPOSAL | 编辑器应用 AI 提案前核对草稿，避免覆盖后续手工修改 | fix | P1 | FRZ-09、ADM-UI、C3-PUCK-C | C3 |  |  |  |
| ADM-EDITOR-AUTOSAVE-PENDING | 编辑器自动保存回执不得把仍在排队的更新显示为已保存 | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  |  |  |
| ADM-EDITOR-BLOCK-PROPS-I18N-UI | 站点可视化编辑器区块属性面板、事实选择器绑定与多语种预览对比闭环（P1） | feature | P1 |  | C3 |  |  |  |
| ADM-EDITOR-CREATE-FORM | 编辑器新建页面未成功时保留输入并拦截重复提交 | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  |  |  |
| ADM-EDITOR-CUSTOM-DRAFT | 编辑器可保存已选择的自定义页现有语种草稿 | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  |  |  |
| ADM-EDITOR-FORM-DESIGNER | 商户后台编辑器：询价表单字段设计器、三语标签校验与 390 买家实时预览专页（P1） | feature | P1 |  | C3 |  |  |  |
| ADM-EDITOR-FORM-INVENTORY | 编辑器按需核对当前页已存草稿的询价表单可选字段 | feature | P1 | FRZ-09、ADM-UI、C3-PUCK-B | C3 |  |  |  |
| ADM-EDITOR-HISTORY-READ-STATE | 编辑器读取版本历史失败时撤下旧列表并提示重新展开 | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  |  |  |
| ADM-EDITOR-LOCALE-COVERAGE | 商户首页编辑器：只读核对已存英简繁草稿与翻译状态 | feature | P1 | FRZ-09、ADM-UI、C3-PUCK-B | C5 |  |  |  |
| ADM-EDITOR-MISSING-PAGE | 编辑器按指定页面读取为空时不再改开首页 | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  |  |  |
| ADM-EDITOR-MOVE-FEEDBACK | 简易编辑器仅在区块确实重排时播报移动成功 | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  |  |  |
| ADM-EDITOR-NEUTRAL-COPY | 编辑器未接站点数据时改用面向商户的中性措辞（离线草稿 / 示例图片） | fix | P1 | FRZ-09、ADM-UI | C3 |  |  |  |
| ADM-EDITOR-PAGES-READ-STATE | 编辑器页面清单读取失败时不伪造单页数量、类型和操作 | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  |  |  |
| ADM-EDITOR-RENAME-RECEIPT | 编辑器改路由保留失败输入并按实际回执显示 301 结果 | fix | P1 | FRZ-09、ADM-UI | C3 |  |  |  |
| ADM-EDITOR-SAVE-FEEDBACK | 编辑器继续修改草稿后不误报当前内容已保存 | fix | P1 | FRZ-09、ADM-UI、C3-PUCK-B | C3 |  |  |  |
| ADM-EDITOR-SAVED-VERSIONS | 商户编辑器：只读展示当前首页已保存的草稿版本列表 | feature | P1 | FRZ-09、ADM-UI、C3-PUCK-B | C3 |  |  |  |
| ADM-EDITOR-SITE-BASE-THEME | 编辑画布按当前页面所属站点读取已保存基础主题 | fix | P1 | FRZ-09、ADM-UI、PKG-18 | C3 |  |  |  |
| ADM-EDITOR-STALE-DIFF | 编辑器版本对比仅保留当前选择的差异或错误 | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  |  |  |
| ADM-EDITOR-STALE-PREVIEW | 编辑器当前内容预览不再弹出已过期的结果或错误 | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  |  |  |
| ADM-EDITOR-STATE-FRAMES | 编辑器补齐 Figma 116:254 状态画框（editConflict / mobSaved / editSave） | fix | P1 | FRZ-09、ADM-UI | C3 |  |  |  |
| ADM-EDITOR-THEME-SAVE-BARRIER | 编辑器样式保存等待当前颜色校验，防止旧结果误清新输入 | fix | P1 | FRZ-09、ADM-UI、C3-PUCK-C | C3 |  |  |  |
| ADM-EDITOR-UNSAVED-LEAVE-GUARD | 页面编辑器未保存离开守卫与共用确认弹窗接线（UI-OV-01） | feature | P1 | ADM-OVERLAY-CONFIRM-DIALOG | C3 |  |  |  |
| ADM-EDITOR-VERSION-SCOPE | 编辑器双语保存历史范围与当前选中页面一致 | fix | P1 | FRZ-09、ADM-UI、C3-PUCK-B | C3 |  |  |  |
| ADM-FACT-COMPANY-PORTS | 在常用贸易术语查看态按需读取企业档案中的常用港口原文 | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B3 |  |  |  |
| ADM-FACT-DNT-INVENTORY | 商户在事实账本按语言对查看禁译词清单 | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B7 |  |  |  |
| ADM-FACT-INCOTERMS | 商户后台：查看和按选择顺序调整企业档案中的常用贸易术语 | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B3 |  |  |  |
| ADM-FACT-INTAKE-SELECTION | D10 资料进件抽屉区分本地选择与进件状态并在关闭时清空数量 | fix | P1 | FRZ-09、ADM-UI | B1 |  |  |  |
| ADM-FACT-PENDING-SESSION | 资料与事实页重新取得会话后从首页刷新待同步草稿 | fix | P1 | FRZ-09、ADM-UI、PKG-04 | B3 |  |  |  |
| ADM-FACT-REVIEW-QUEUE-UI | D36 事实复核队列工作台：按风险与到期日排序、原生二次确认、驳回枚举、证书范围与临期影响 | feature | P1 |  | B2 |  |  |  |
| ADM-FACT-SOURCE-ADJUDICATE | 商户后台事实来源对照与冲突裁决：来源 A/B 左右并排核验、原产地高风险强制证据门禁与确认回读一致性（UI-OV-09b / P1） | feature | P1 |  | B2 |  |  |  |
| ADM-FACT-STORY-BASELINE | 商户后台：企业故事编辑者只读核对同一快照的原文和版本 | feature | P1 | FRZ-09、PKG-30、PKG-34 | B3 |  |  |  |
| ADM-FACT-STORY-VIEW | 商户后台：企业档案编辑者按需查看已存公司故事的各语言原文 | feature | P1 | FRZ-09、ADM-UI | B3 |  |  |  |
| ADM-FACT-TRADE-POLICIES | 商户按需查看企业样品、质保和售后条款原文 | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B3 |  |  |  |
| ADM-FACT-UNCONNECTED-STATES | 资料与事实：进件、待人工确认与即将到期证书三项缺数据时不报空或零 | fix | P1 | FRZ-09、ADM-UI |  |  |  |  |
| ADM-FACTS-INTAKE-PARSE | 商户后台：资料进件解析预览、列映射修正重提、批量候选复核与唯一证据影响专页（P1） | feature | P1 |  | B2 |  |  |  |
| ADM-FINANCE-RECON-EXPORTS | 财务日结月结对账报表预览、无损 BigInt 金额汇总、五态导出回执与财务角色门禁专页 | feature | P1 |  | D4 |  |  |  |
| ADM-GLOBAL-OVERLAYS-CMDK | 商户后台全局弹层（原生 dialog ⌘K 命令面板与快捷分享弹层） | feature | P1 |  | B1 |  |  |  |
| ADM-GLOSSARY-PARSEJOBS-UI | 专有名词禁译表管理与文档资料解析任务诊断重试工作台（UI-DX-11 / UI-DK-12, P1） | feature | P1 |  | B7 |  |  |  |
| ADM-HELP-CHANGELOG-SUPPORT-UI | 商户后台帮助中心指南检索、产品更新日志流与支持工单进度追踪工作台（UI-DK-21 + UI-AU-12 / P1） | feature | P1 |  | A7 |  |  |  |
| ADM-HELP-DRAWER-TICKETS | 帮助中心抽屉、回答反馈、D48 自动脱敏预览与 /settings/tickets 工单跟踪（UI-AU-12） | feature | P1 |  | A7 |  |  |  |
| ADM-HOME-SUMMARY-API | 商户首页汇总接口 GET /api/merchant/home/summary | feature | P1 |  |  |  |  |  |
| ADM-HOME-SUMMARY-COUNTS | 商户后台：经营概览五类实时待办动态计数、七天经营统计诚实未接入态与单卡容错重试专页（P1） | feature | P1 |  | I3 |  |  |  |
| ADM-HOME-UNCONNECTED-STATES | 商户首页对未接入的自动化、网站与询盘不再误报空状态 | fix | P1 | FRZ-09、ADM-UI |  |  |  |  |
| ADM-INQ-DRAWER-FOCUS | 桌面询盘抽屉关闭后回到实际触发按钮 | fix | P1 | FRZ-09、ADM-UI | D2 |  |  |  |
| ADM-INQ-OWN-ASSIGNED-PAGE | 把商户询盘页的「仅看我的」接到真实分页（Dot4） | feature | P1 | FRZ-09、ADM-UI、PKG-10、PKG-18 | D2 |  |  |  |
| ADM-INQ-OWN-MESSAGE-PAGE | 商户询盘页按需查看本人接单的询盘原文（Dot4） | feature | P1 | FRZ-09、ADM-UI、PKG-10、PKG-18 | D2 |  |  |  |
| ADM-INQ-OWN-STATUS-FILTER | Dot4：桌面询盘仅看我的按状态筛选与同态分页 | feature | P1 | FRZ-09、ADM-UI、PKG-10、PKG-18 | D2 |  |  |  |
| ADM-INQ-QUARANTINE-SOURCE-GUARD | 询盘隔离箱只展示已被后端确认为隔离的记录 | fix | P1 |  | D2 |  |  |  |
| ADM-INQ-REPLY-TEMPLATES | D3 在原询盘页按需查看本商户回复模板清单 | feature | P1 | FRZ-09、ADM-UI | D3 |  |  |  |
| ADM-INQ-RULES | 商户后台：询盘隔离箱、地区/品类自动分配规则与退信抑制名单工作台（UI-DK-26 / D49） | feature | P1 |  | D2 |  |  |  |
| ADM-INQUIRY-ESCALATION | 商户后台：从询盘页查看和调整本企业未读提醒与未处理升级时限 | feature | P1 | FRZ-09、ADM-UI、PKG-10 | A6 |  |  |  |
| ADM-INQUIRY-ESCALATION-GET | 商户后台：读取本租户生效的询盘未读提醒和未处理升级时限 | feature | P1 | FRZ-09、PKG-04、PKG-10 | A6 |  |  |  |
| ADM-INQUIRY-FORM-SAVE-QA | 商户询价表单：核对保存草稿、盘点与本地编译预览字段一致 | review | P1 | FRZ-09、C3-PUCK-B、C3-PUCK-C | D1 |  |  |  |
| ADM-KYB-CASE-SCREENS | 企业验证 KYB 专页五阶段状态与 T0/T1/T2 能力对照工作台（UI-AU-11） | feature | P1 |  | A4 |  |  |  |
| ADM-KYB-SUBMIT-PAGE | 商户后台企业验证 KYB 专页、T0/T1 进度清单与材料提交补件闭环（UI-AU-11 / P1） | feature | P1 |  | A4 |  |  |  |
| ADM-LOGIN-LIMITED-TIMEOUT | 商户后台登录限次锁定倒计时、会话过期横幅与短信降级状态（UI-AU-01 / P1） | feature | P1 |  | I1 |  |  |  |
| ADM-MEMBER-OFFBOARD-UI | 商户后台：成员离任交接、未完询盘原首次响应截止时间防重置保护与活跃登录会话即时吊销专页（UI-DX-12 / P1） | feature | P1 |  | A2 |  |  |  |
| ADM-MEMBERS-INVITE-UI | 商户成员名录、角色邀请弹窗与邀请接受五态工作台（UI-AU-07 / P1） | feature | P1 |  | A2 |  |  |  |
| ADM-MOBILE-ANALYTICS-WIRE | 商户移动端转化漏斗与经营指标专页接真工作台（UI-MB-05a / P1） | feature | P1 |  | G1 |  |  |  |
| ADM-MOBILE-CHAT-PREVIEW | M07 本地回复预览与发送区分，新输入不沿用上条成功提示 | fix | P1 | FRZ-09、ADM-UI | D5 |  |  |  |
| ADM-MOBILE-DRAFT-CONSENT | M08 本地草稿修改展会区块可见性后清除先前的预览确认 | fix | P1 | FRZ-09、ADM-UI | C3 |  |  |  |
| ADM-MOBILE-LISTS-WIRE | 商户移动端客户 / 产品 / 素材三栏名录接真、原生客户交接弹窗与到期商机跟进工作台（UI-MB-03 / P1） | feature | P1 |  | D4 |  |  |  |
| ADM-MOBILE-M06-M13 | 补齐手机后台 M06 更多分组卡片、M10–M13 页面与 M02 三态 | feature | P1 | FRZ-09 |  |  |  |  |
| ADM-MOBILE-QUOTE-SEND | 手机报价审批、OS02 发送确认弹层、无权角色原因与版本修订草稿闭环（UI-MB-04 / P1） | feature | P1 |  | E1 |  |  |  |
| ADM-MOBILE-SEO-ONBOARDING | 商户后台 SEO 工作台 + 开通向导 + 数据概览升级 + 手机核心页切片 | feature | P1 | FRZ-09 | ADM |  |  |  |
| ADM-MOBILE-SHEETS-ONBOARDING-WIRE | 手机更多导航 /content 入口、OG08/OG09 移动底部弹层挂载与开通向导真库接口贯通 | feature | P1 |  |  |  |  |  |
| ADM-MODEL-CONSENT-UI | 商户后台：境内数据处理同意书签署、版本升级重签门禁、成员只读视角与撤回影响清单专页（UI-DX-05 / P1） | feature | P1 |  | H1 |  |  |  |
| ADM-MODEL-ROUTING-OVERVIEW-UI | 商户后台 /settings/model 模型路由只读总览、版本化价目表、境内处理同意书门禁与供应商资格 A-D 卡片（UI-DX-06a + UI-DX-05 / P1） | feature | P1 |  | H1 |  |  |  |
| ADM-MODEL-ROUTING-TASK-EDIT-UI | 商户后台 /settings/model/routing 七类任务模型路由编辑矩阵（UI-DX-06b / P1） | feature | P1 |  |  |  |  |  |
| ADM-NOTIFICATION-DRAWER | 商户后台通知中心抽屉与顶栏未读铃铛（UI-OV-03 / OG01） | feature | P1 |  | A6 |  |  |  |
| ADM-NOTIFY-PREFS-MOBILE | 个人通知偏好矩阵编辑、免打扰时区窗口与 iPhone 主屏幕网页推送四步引导专页工作台（UI-MB-09） | feature | P1 |  | A6 |  |  |  |
| ADM-NOTIFY-PREFS-PUT-API | 通知偏好按事件类型保存接口 PUT /api/notifications/preferences/[eventType] | feature | P1 |  |  |  |  |  |
| ADM-ONBOARDING-CONFIRM-INDUSTRY | 开通向导显式保存已发布行业和业务类型 | feature | P1 | FRZ-09、ADM-UI、PKG-13、PKG-18 | A3 |  |  |  |
| ADM-ONBOARDING-ERROR-FOCUS | 开通向导点击下一步受阻时定位到站点语言或旧址错误字段 | fix | P1 | FRZ-09、ADM-UI | A3 |  |  |  |
| ADM-ONBOARDING-FIRST-FUND | 开通向导费用预估、首充币种锁定与对公转账待核对工作台（UI-AU-16） | feature | P1 |  | A3 |  |  |  |
| ADM-ONBOARDING-INDUSTRY-DIRECTORY | 开通向导首步按需查看已启用且有发布版的行业目录 | feature | P1 | FRZ-09、ADM-UI | A3 |  |  |  |
| ADM-ONBOARDING-PLAN-ESTIMATE | 商户后台 /onboarding/plan-estimate 建站向导汇总条、B-005 标准费率费用预估与 RD42 候选事实风险分级门禁（UI-DK-22a / P1） | feature | P1 |  | A3 |  |  |  |
| ADM-ONBOARDING-PREFLIGHT-DONE | 开通向导询盘渠道选择、发布前四项检查与阻断修复及发布后待办工作台（UI-AU-17b） | feature | P1 |  | A3 |  |  |  |
| ADM-ONBOARDING-RESUME | 开通向导：显式开始或续读并显示服务端断点 | feature | P1 | FRZ-09、ADM-UI、PKG-13 | A3 |  |  |  |
| ADM-ORG-SWITCH-MENU | 商户后台：多租户工作区切换、会话权限即时重载、跨租户前端残留清零与账号安全菜单专页（UI-AU-09 / P1） | feature | P1 |  | A2 |  |  |  |
| ADM-OWNERSHIP-SUPPORT-GRANT | 所有权转让 24 小时冷静期与客服临时只读授权工作台（UI-AU-10） | feature | P1 |  | A2 |  |  |  |
| ADM-PAYMENT-REFUND-DIALOGS | 收款原路退款、OX01 6位TOTP二次验证门禁、线下水单二步对账、24h冷静期与PSP诚实态工作台（UI-OV-09c） | feature | P1 |  | E3 |  |  |  |
| ADM-PAYMENT-REQUEST-DETAIL | 商户 D26 收款单详情、6×4=24 操作态矩阵、角色/OX01 二次验证门禁与 RD26/B-008 诚实态工作台（UI-PAY-07 / UI-DK-04b） | feature | P1 |  | E3 |  |  |  |
| ADM-PRIVACY-DSAR-UI | 商户后台：数据主体请求 DSAR（查阅 / 可携带导出 / 资料更正 / 账户删除）、二次验证与法律保留阻断专页（UI-DX-04 / P1） | feature | P1 |  | I5 |  |  |  |
| ADM-PROD-ASSET-LINKS | 商户后台：按商品分页读取已关联的媒体与文件 | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B4 |  |  |  |
| ADM-PROD-ATTRIBUTE-ENTRY | 产品桌面工作台直达既有自定义属性页并按固定来源返回 | feature | P1 | FRZ-09、ADM-UI | B6 |  |  |  |
| ADM-PROD-COPY-GET | 商户后台按商品编号及指定语言读取已存文案 | feature | P1 | FRZ-09、PKG-04、PKG-08、PKG-34 | B4 |  |  |  |
| ADM-PROD-COPY-PUT | 商户后台：按已读基线保存草稿商品单种语言文案的 PUT 接口 | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B4 |  |  |  |
| ADM-PROD-CUSTOM-ATTRIBUTE | 商户后台：从 M11 进入并确认创建商品和变体的自定义属性定义 | feature | P1 | FRZ-09、ADM-UI、PKG-01 | B6 |  |  |  |
| ADM-PROD-DETAIL-GET | 商户后台：按商品编号读取本租户单件商品的七项主数据 | feature | P1 | FRZ-09、PKG-18、PKG-34 | B4 |  |  |  |
| ADM-PROD-DRAFT-SAVE-GUARD | 目录新建产品抽屉未接草稿保存时不能用关闭假代保存 | fix | P1 | FRZ-09、ADM-UI | B4 |  |  |  |
| ADM-PROD-IMPORT-SELECTION | 产品目录导入抽屉只显示本次选取数量，关闭再开不沿用旧选择 | fix | P1 | FRZ-09、ADM-UI | B4 |  |  |  |
| ADM-PROD-PACK-PREVIEW | 产品页只读查看行业包锁定版本及候选品类差异 | feature | P1 | FRZ-09、ADM-UI | B6 |  |  |  |
| ADM-PROD-PACK-SESSION | 商品页重新取得会话并生成视图后不沿用旧行业包预览 | fix | P1 | FRZ-09、ADM-UI、PKG-04 | B6 |  |  |  |
| ADM-PROD-RELATION-SWITCH-QA | 商户后台：锁定同账号切换租户后商品关联的读写权限 | review | P1 | FRZ-09、PKG-04、PKG-08 | B4 |  |  |  |
| ADM-PROD-VARIANT-ASSET-QA | 商户商品规格与素材关联的独立分页联验 | review | P1 | FRZ-09、PKG-18 | B4 |  |  |  |
| ADM-PRODUCT-CONTENT-STATES | 商户后台商品内容来源核验、包装规格、有效期到期、不公开隔离与版本对比专页 | feature | P1 |  | B2 |  |  |  |
| ADM-PSP-ONBOARDING | 收款渠道只写掩码凭据、沙箱 Webhook 完整性诊断、RD45 三项门禁与 OX01 切正式工作台（UI-DK-06） | feature | P1 |  | E3 |  |  |  |
| ADM-PUSH-DEVICES-ESCALATION-UI | 推送设备管理、询盘超时升级路由与个人免打扰设置专页闭环（UI-MB-09 + UI-DK-26 / P1） | feature | P1 |  | A6 |  |  |  |
| ADM-QUOTE-DISPUTE-EVIDENCE | 商户报价与收款：中英文只读核对已记录的争议举证清单及截止时间 | feature | P1 | ADM-UI、PKG-11 | E4 |  |  |  |
| ADM-RECON-REFUNDS | 对账流水主工作台、水单核销三态、无损 BigInt 退款上限校验、OX01 二次验证与机构回执时间线（UI-DK-05） | feature | P1 |  | E3 |  |  |  |
| ADM-RECONCILE-REFUND-DISPUTE | 商户水单核销财务门禁、二次验证全额部分退款与争议举证倒计时三回执专页 | feature | P1 |  | E3 |  |  |  |
| ADM-RELEASE-QA-ROLLBACK-UI | 商户后台版本质检四维差距检视与原生 <dialog> 安全回滚工作台（UI-DK-09 + UI-OV-12 / P1） | feature | P1 |  | C6 |  |  |  |
| ADM-ROLES-DEVICES-UI | 角色权限矩阵、全局无权说明与移除成员会话吊销工作台（UI-AU-08） | feature | P1 |  | A2 |  |  |  |
| ADM-ROUTE-STATE-BOUNDARIES | 商户后台通用路由加载/出错边界原语（RouteSkeleton / RouteError）及 6 核心路由分段挂载 | feature | P1 |  | I3 |  |  |  |
| ADM-SELF-DIAGNOSTICS-UI | 商户后台 /help/diagnostics 一键自助诊断工作台（UI-AU-13 / P1） | feature | P1 |  | A7 |  |  |  |
| ADM-SEO-LOCALIZED-META | SEO 逐页编辑按页面与语种隔离本地标题、描述及预览反馈 | fix | P1 | FRZ-09、ADM-UI | C9 |  |  |  |
| ADM-SEO-META-REDIRECT-API | SEO 逐页 meta 与 301 重定向读写接口 | feature | P1 |  |  |  |  |  |
| ADM-SEO-PAGE-META | 页面级 SEO Meta 与站点标题模板配置专页工作台（UI-SEO-01） | feature | P1 |  | C9 |  |  |  |
| ADM-SEO-REDIRECT-CHAINS | SEO 工作台手填 301 草稿阻止多跳成环并预览最终目标 | fix | P1 | FRZ-09、ADM-UI | C9 |  |  |  |
| ADM-SEO-REDIRECTS | 301/302 重定向规则配置、有向图环路校验、批量 CSV 预检与在线路径解析模拟器工作台（UI-SEO-02） | feature | P1 |  | C9 |  |  |  |
| ADM-SEO-STATE-FRAMES | 补齐 SEO 工作台状态画框与校验反馈 | fix | P1 |  | C9 |  |  |  |
| ADM-SEO-TABS-KEYBOARD | SEO 工作台四个横排标签支持左右键循环切换与单个 Tab 停靠点 | fix | P1 | FRZ-09、ADM-UI | C9 |  |  |  |
| ADM-SETTINGS-CHANGELOG | A7 商户在设置中查看当前后台语言的已发布更新日志 | feature | P1 | FRZ-09、ADM-UI | A7 |  |  |  |
| ADM-SETTINGS-COMPANY-NUMBERS | Dot4：公司资料显示已确认的员工人数 | fix | P1 | FRZ-04、FRZ-09、ADM-UI | B3 |  |  |  |
| ADM-SETTINGS-INBOX | 设置页按需只读本人的最近站内消息摘要 | feature | P1 | FRZ-09、ADM-UI | A6 |  |  |  |
| ADM-SETTINGS-INQUIRY-PREFS | A6 商户在设置中按需查看本人两类询盘的摘要和免打扰偏好 | feature | P1 | FRZ-09、ADM-UI | A6 |  |  |  |
| ADM-SETTINGS-KYB-STATUS | Dot4：设置页企业验证进度与店主查询结果一致 | fix | P1 | FRZ-04、FRZ-09、ADM-UI | A4 |  |  |  |
| ADM-SETTINGS-LOGO-PREFLIGHT | 商户设置按需预检当前品牌标志的像素尺寸与派生记录 | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B3 |  |  |  |
| ADM-SETTINGS-MEMBERS-AUDIT | 商户后台成员与权限管理、企业验证提交与审计日志受控导出专页 | feature | P1 |  | A1 |  |  |  |
| ADM-SETTINGS-PROFILE-SAVE | 商户端设置：企业基本资料保存四态、通知偏好矩阵与免打扰窗口、品牌色对比度硬门禁与自托管字体专页（UI-DK-19 / P1） | feature | P1 |  | B3 |  |  |  |
| ADM-SETTINGS-SECURITY | 商户后台登录设备会话管理、通行密钥（WebAuthn）能力降级与一键全脱敏自助诊断工单专页 | feature | P1 |  | A1 |  |  |  |
| ADM-SHARE-PREVIEW-WEEKLY | 商户后台：网站限时预览分享链接生成吊销与经营周报收件人发送专页（P1） | feature | P1 |  | C1 |  |  |  |
| ADM-SITE-MAINTENANCE-CONSOLE-UI | 商户后台站点维护台：运行交付总览、单页语种覆盖检视与已保存版本差异对比工作台（UI-DK-07 / P1） | feature | P1 |  | C3 |  |  |  |
| ADM-SITE-PAGE-SLOT-GUARD | 站点页面管理：防止静态页面槽位的去编辑误开首页 | fix | P1 | FRZ-09、ADM-UI | C3 |  |  |  |
| ADM-SITE-PAGES-LIVE | 商户后台：站点真实页面清单、主题深链、页面级 Meta 乐观锁保存与隐私同意统计联动工作台（UI-DK-07 / P1） | feature | P1 |  | C3 |  |  |  |
| ADM-SITE-TEMPLATE-CENTER | 商户后台：站点模板中心十行业 × 明暗双维筛选、询盘强调配色切换、八页套件预览与原生 dialog 换用草稿确认专页（P1） | feature | P1 |  | C1 |  |  |  |
| ADM-SUPPORT-TICKET-PROGRESS | Dot4：从普通工单回执手动刷新本人处理进展 | feature | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-15、PKG-18 | A7 |  |  |  |
| ADM-SUPPORT-TICKET-PROGRESS-INTAKE-DOT5 | 核对商户能否从工单回执按原编号刷新进展 | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-15、PKG-18 | A7 |  |  |  |
| ADM-SUPPORT-TICKET-RECEIPT-TIMEOUT | Dot4：普通工单的提交等待时限覆盖回执正文读取 | fix | P1 | FRZ-09、ADM-UI、PKG-18 | A7 |  |  |  |
| ADM-SUPPORT-TICKET-SUBMIT | 商户后台提交普通工单并显示真实回执 | feature | P1 | FRZ-09、ADM-UI、PKG-18 | A7 |  |  |  |
| ADM-TEAM-ROLES-INVITE | 商户后台：团队成员角色权限矩阵、最后一位所有者防锁定硬保护与邮箱邀请撤销重发工作台（UI-DK-10 / P1） | feature | P1 |  | A2 |  |  |  |
| ADM-THEMES-EDITGUARD | 后台主题接入 T03-T10 与编辑器实拍位素材守卫 | feature | P1 |  |  |  |  |  |
| ADM-TOKENS-A11Y-FIX | 编辑器 Tokens v2 色值变量统一、Button 触控目标 >=44px 与官网事件详情 404 状态码核验 | fix | P1 |  |  |  |  |  |
| ADM-UI-FORM-PROGRESS | 补齐 radix-ui 通用表单原语与四态 Progress（UI-DS-02） | feature | P1 |  | C5 |  |  |  |
| ADM-UI-MOUNT-CLOSEOUT | 未挂载 UI 组件收口：编辑器区块属性面板、手机询盘更多底部弹层与内容工作台入口 | feature | P1 |  |  |  |  |  |
| ADM-WALLET-BILLING-INVOICES-UI | 商户后台 /wallet/billing 钱包账单明细、发票历史与样票核对工作台（UI-DK-17 / P1） | feature | P1 |  | A5 |  |  |  |
| ADM-WALLET-BUDGET-INVOICE | 月度预算上限与零余额提醒联动、自动充值阈值与支付未接入诚实守卫、税务开票抬头与版本价目表工作台（UI-OV-06b） | feature | P1 |  | A5 |  |  |  |
| ADM-WALLET-BUDGET-OVERRUN-UI | 商户后台：钱包总分项预算、超额停顿二次确认续跑、任务前八态估价与自动充值工作台（P1） | feature | P1 |  | A5 |  |  |  |
| ADM-WALLET-INVOICE-UNCONNECTED | 钱包账单页区分未读取历史与真实空表，开票入口仅显示说明 | fix | P1 | FRZ-09、ADM-UI | A5 |  |  |  |
| ADM-WALLET-LIVE | 商户钱包用量流水分页单笔详情、零余额可用功能引导、开票税号校验申请与账单争议调整分录专页 | feature | P1 |  | A5 |  |  |  |
| ADM-WALLET-REFUND-DISPUTE | 钱包未用余额原路退回、单笔消耗账单争议、任务超额授权与高敏二次验证工作台（UI-OV-06c） | feature | P1 |  | A5 |  |  |  |
| ADM-WALLET-REFUND-INVOICE-API | 钱包退款、争议与开票接口 | feature | P1 |  |  |  |  |  |
| ADM-WALLET-REFUND-INVOICE-UI | 未用余额退款、单笔消耗争议回执、开票申请与已开具样票安全预览工作台 | feature | P1 |  | A5 |  |  |  |
| ADM-WALLET-TOPUP | 钱包充值支付全状态工作台、对公银行转账水单核对队列、待到账余额隔离与 B-007 诚实守卫（UI-OV-06a） | feature | P1 |  | A5 |  |  |  |
| ADM-WALLET-TRANSFER-BUDGET-UI | 商户后台钱包转账水单凭证预检、月度预算冻结阈值与超额授权闭环（UI-DX-01..02 / P1） | feature | P1 |  | A5 |  |  |  |
| ADM-WALLET-TRANSFER-SLIP-UI | 商户后台：钱包概览未连接诚实展示、对公转账凭证三态回执与版本化价目表专页（P1） | feature | P1 |  | A5 |  |  |  |
| B1-APPLIANCE-CSV-QA-DOT5 | 锁定家电目录 CSV 导入规范化与来源保留 | review | P1 | PKG-01、PKG-07 | B1 |  |  |  |
| B1-CSV-ENUM-OPTION | 产品表按行业包中英文选项还原灯具安装方式 | fix | P1 | FRZ-05、PKG-01、PKG-07 | B1 |  |  |  |
| B1-CSV-ENUM-OPTION-INTAKE-DOT5 | 核验并登记商品表安装方式中英文枚举导入缺口 | review | P1 | FRZ-05、PKG-01、PKG-07 | B1 |  |  |  |
| B1-CSV-LEAD-TIME-INTAKE-DOT5 | 核验并登记商品表标准交期区间丢失周天单位 | review | P1 | FRZ-05、PKG-01、PKG-07 | B1 |  |  |  |
| B1-CSV-LEAD-TIME-RANGE | 商品表导入时将以周或天表示的交期区间统一为天 | fix | P1 | FRZ-05、PKG-01、PKG-07 | B1 |  |  |  |
| B1-LEAD-TIME-BUYER-DOT5 | 验收同名交期表只改周天表头后来源与买家承诺同步换版 | review | P1 | FRZ-04、FRZ-05、PKG-01、PKG-03、PKG-07、PKG-09、PKG-13、PKG-14、PKG-16、PKG-18、PKG-34 | B1 |  |  |  |
| B1-MIXED-SOURCE-REPLY-DOT5 | 验收同款灯具从旧站与商户导出表各选一项参数后，询盘草稿只引用已确认版本 | review | P1 | PKG-04、PKG-07、PKG-08、PKG-10、PKG-13、PKG-15、PKG-27 | B1 |  |  |  |
| B1-MODEL-SPEC-PUBLISH-DOT5 | 锁定表格型号文本从向导到买家规格页 | review | P1 | FRZ-05、PKG-07、PKG-08、PKG-13、PKG-14、PKG-16、PKG-22、PKG-25 | B1 |  |  |  |
| B1-MULTIMODEL-SOURCE-INTAKE-DOT5 | 核验同一外部资料内两款商品的型号、功率与起订量归属 | review | P1 | PKG-07 | B1 |  |  |  |
| B1-MULTIMODEL-SOURCE-SCOPE | 外部资料按显式型号分段归属商品候选事实 | fix | P1 | PKG-07 | B1 |  |  |  |
| B1-OEM-BOOLEAN | 商品表区分支持定制、不支持和待确认 | fix | P1 | FRZ-05、PKG-01、PKG-07 | B1 |  |  |  |
| B1-OEM-BOOLEAN-INTAKE-DOT5 | 核对产品表中定制能力的肯定、否定与待确认值 | review | P1 | FRZ-05、PKG-01、PKG-07 | B1 |  |  |  |
| B1-WIZARD-CANDIDATE-IDENTITY-FIX | B1-15 向导导入候选过滤后按原始行绑定事实主体 | fix | P1 | PKG-07、PKG-08、PKG-13 | B1 |  |  |  |
| B1-WIZARD-ROW-TRACE | 向导导入后保留同文件候选的原始条目位置 | fix | P1 | FRZ-05、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B1 |  |  |  |
| B1-WIZARD-ROW-TRACE-INTAKE-DOT5 | 核验同一导出表内材质冲突的原始条目定位能否随商户确认保留 | review | P1 | FRZ-05、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B1 |  |  |  |
| B2-CERT-EDITOR-EXPIRY-ACCEPT-DOT5 | 独立验收：证书到期联动已确认事实和编辑器预检 | review | P1 | FRZ-04、FRZ-05、PKG-08、PKG-34 | B2 |  |  |  |
| B2-CERT-LIVE-WITHDRAW | 巡检后自动撤下已发布的过期证书徽章并重发 | fix | P1 | FRZ-05、PKG-08、PKG-09、PKG-12、PKG-13、PKG-14、PKG-16、PKG-19、PKG-22、PKG-25 | B2 |  |  |  |
| B2-CERT-LIVE-WITHDRAW-INTAKE-DOT5 | 核验已发布证书到期巡检后买家徽章能否自动撤下 | review | P1 | FRZ-05、PKG-08、PKG-09、PKG-12、PKG-13、PKG-14、PKG-16、PKG-19、PKG-22、PKG-25 | B2 |  |  |  |
| B2-CSV-SPEC-HANDOFF-DOT5 | 验收灯具原始 CSV 规格换算、商户确认与买家页交接 | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-07、PKG-08、PKG-09、PKG-13、PKG-15、PKG-16、PKG-22、PKG-25 | B2 |  |  |  |
| B2-FOUNDING-EVIDENCE-READBACK-DOT5 | 验收成立年份更正时登记证据、商户确认与企业档案读回一致 | review | P1 | FRZ-04、FRZ-05、PKG-18 | B2 |  |  |  |
| B2-HOLDER-STATEMENT-RPC-DOT5 | 锁定自持与代工证书的声明口径从登记到事实导出 | review | P1 | PKG-04、PKG-08、PKG-15、PKG-27 | B2 |  |  |  |
| B2-IMPORT-CHOICE-RPC-DOT5 | 锁定两款商品冲突规格按来源分别确认与导出 | review | P1 | FRZ-05、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B2 |  |  |  |
| B2-MOQ-UNIT-CONSENSUS-DOT5 | 验收起订量只改单位时保留已确认箱规和其他商品 | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B2 |  |  |  |
| B2-MOUNTING-CONSENSUS-DOT5 | 核验双语目录中同义安装方式不误报冲突、异义仅归对应型号 | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B2 |  |  |  |
| B2-ORIGIN-EVIDENCE-REVISION-DOT5 | 验收同批两款商品仅一款修订原产地时证据与确认历史逐版留存 | review | P1 | PKG-04、PKG-08、PKG-15、PKG-27 | B2 |  |  |  |
| B2-PRODUCT-IMPACT-RELEASE-DOT5 | 验收家电净重修订的引用清单与双语买家实际变更对账 | review | P1 | FRZ-05、PKG-01、PKG-03、PKG-07、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | B2 |  |  |  |
| B2-RANGE-RECEIPT-PUBLISH-DOT5 | 验收商品区间与日期从确认回执到双语买家详情和站内索引 | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-08、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | B2 |  |  |  |
| B2-WIZARD-REIMPORT-QA-DOT5 | 锁定向导二次导入事实需要确认才生效 | review | P1 | PKG-08、PKG-13 | B2 |  |  |  |
| B2-WIZARD-SPEC-PUBLISH-QA-DOT5 | 锁定商品确认事实替换时旧发布保留、修复引用后再切换 | review | P1 | FRZ-05、PKG-07、PKG-08、PKG-13、PKG-14、PKG-16、PKG-22、PKG-25 | B2 |  |  |  |
| B3-AFTERSALES-RECEIPT-DOT5 | 验收质保与售后审计失败时整对回滚、重试后商户读回一致 | review | P1 | FRZ-04、PKG-18、ADM-UI | B3 |  |  |  |
| B3-BILINGUAL-PENDING-RETIRE-DOT5 | 锁定中英首页逐语种撤下过期资料后待同步清单才清零 | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18、PKG-30 | B3 |  |  |  |
| B3-FACTORY-GALLERY-RELEASE-DOT5 | 验收工厂实拍重新分组后双语买家图集的发布边界 | review | P1 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-30 | B3 |  |  |  |
| B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4 | 独立验收：企业数字替代确认联动档案、待同步清单和编辑器预检 | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-08、PKG-34 | B3 |  |  |  |
| B3-PALETTE-FONT-HANDOFF-DOT5 | 验收品牌配色校正后编辑选字体不回退对比度 | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-34 | B3 |  |  |  |
| B3-PHONE-DISCLOSURE-RELEASE-DOT5 | 验收向导确认的业务电话按商户逐项公开选择进入和退出双语页脚 | review | P1 | FRZ-04、FRZ-05、PKG-03、PKG-04、PKG-07、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-18、PKG-34 | B3 |  |  |  |
| B3-PROFILE-STORY-FRESHNESS-DOT5 | 验收企业数字更正经确认后才进入三语公司故事草稿 | review | P1 | FRZ-05、PKG-01、PKG-08、PKG-30 | B3 |  |  |  |
| B3-TERMS-CROSS-EDIT-DOT5 | 锁定企业贸易术语和付款方式交替保存后的整档回读 | review | P1 | FRZ-04、FRZ-05、PKG-30、PKG-34 | B3 |  |  |  |
| B4-ARCHIVE-CATALOG-RESTORE-DOT5 | 验收归档恢复后的商品目录、变体和双语规格书沿用最新确认事实 | review | P1 | FRZ-05、PKG-01、PKG-08、PKG-30 | B4 |  |  |  |
| B4-CARTON-COUNT | 整柜预估在容积整除时不漏掉最后一箱 | fix | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  |  |  |
| B4-CARTON-COUNT-INTAKE-DOT5 | 核验外箱体积恰好整除时的整柜预估件数 | review | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  |  |  |
| B4-CATALOG-200-HANDOFF-DOT5 | 验收两百款商品表显式入库后批量移类不串型号、货号与来源 | review | P1 | PKG-01、PKG-07、PKG-08、PKG-30 | B4 |  |  |  |
| B4-CATEGORY-COPY-SNAPSHOT-DOT5 | 验收三级商品分类译名与草稿文案交错保存后的归属和版本 | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-18、PKG-34 | B4 |  |  |  |
| B4-COPY-REVISION-HANDOFF-DOT5 | 验收双人分语言交接商品文案并保留主数据和主图 | review | P1 | FRZ-04、FRZ-05、FRZ-09、ADM-UI、PKG-04、PKG-08、PKG-18、PKG-34 | B4 |  |  |  |
| B4-IMAGE-PRESERVE-RPC-DOT5 | 锁定修改商品型号不清除原主图和就绪状态 | review | P1 | FRZ-05、PKG-04、PKG-08、PKG-13、PKG-15、PKG-27 | B4 |  |  |  |
| B4-LADDER-EXPIRY-PUBLISH-DOT5 | 验收阶梯价单档到期阻断及换价后双语发布 | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-08、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | B4 |  |  |  |
| B4-LOCALE-REFRESH-DATASHEET-DOT5 | 验收商品中文改名后英繁文案分批采纳与双语规格书逐版读回 | review | P1 | PKG-08、PKG-30 | B4 |  |  |  |
| B4-PG-SPEC-PRECISION-DOT5 | 验收商品功率因数末位修订从数据库到规格表和站内索引不被舍入 | review | P1 | FRZ-04、FRZ-05、PKG-01、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-18、PKG-34 | B4 |  |  |  |
| B4-PHOTO-READINESS-QA-DOT5 | 锁定商品实拍变更后建站向导就绪状态 | review | P1 | PKG-04、PKG-08、PKG-13、PKG-15、PKG-27 | B4 |  |  |  |
| B4-PRICE-CURRENCY-EXPONENT | 目录阶梯起价和区间两端按各币种最小单位展示 | fix | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  |  |  |
| B4-PRICE-DISPLAY-INTAKE-DOT5 | 核验商品阶梯价和区间价按币种展示的金额 | review | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  |  |  |
| B4-PRODUCT-VARIANTS-ARRAY-SHAPE-RPC | 商品保存入口拒绝显式非数组的变体清单，避免清空旧规格（Dot3） | fix | P1 |  | B4 |  |  |  |
| B4-RESTORE-PHOTO | 恢复商品历史版本时保持在架状态与主图完整度一致 | fix | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  |  |  |
| B4-RESTORE-PHOTO-INTAKE-DOT5 | 核验旧主图清理后恢复在架商品版本的目录与完整度 | review | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  |  |  |
| B4-RESTORE-SKU | 恢复商品历史版本前校验同店变体货号占用 | fix | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  |  |  |
| B4-RESTORE-SKU-INTAKE-DOT5 | 核验商品恢复历史版本时已转用的货号能否保持唯一 | review | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  |  |  |
| B4-SHARED-ACCESSORY-ID-DOT5 | 验收两款商品共用配件改号后原关联不误指复用旧号的新件 | review | P1 | FRZ-04、FRZ-09、PKG-18、PKG-34 | B4 |  |  |  |
| B4-SHEET-FACT-INTAKE-DOT5 | 核验产品规格书同一参数的旧父属性与最新确认值是否并列 | review | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  |  |  |
| B4-SHEET-FACT-PRECEDENCE | 规格书同名参数只采用当前已确认的产品事实 | fix | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  |  |  |
| B4-SKU-SELECTOR-RELEASE-DOT5 | 验收同页两款灯具的 SKU 功率选项与重发切换 | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-08、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | B4 |  |  |  |
| B4-VARIANT-PAGE-REVISION-DOT5 | 验收商户跨页规格与商品文案留版快照一致 | review | P1 | FRZ-04、FRZ-05、FRZ-09、ADM-UI、PKG-04、PKG-08、PKG-18、PKG-34 | B4 |  |  |  |
| B5-PG-PHOTO-ROLE-READBACK-DOT5 | 验收同店两款商品共用图片时单款主图与图集换位后的关联和图注 | review | P1 | FRZ-04、FRZ-09、PKG-18、PKG-34 | B5 |  |  |  |
| B5-PHOTO-DIGEST-ALT-DOT5 | 验收同图改名重传复用双语说明，换图重发不沿用旧说明 | review | P1 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-26、PKG-30 | B5 |  |  |  |
| B5-PREVIEW-ALT-QA-DOT5 | 锁定多语言素材替代文本的真实预览和撤销重做 | review | P1 | FRZ-05、PKG-16、PKG-22 | B5 |  |  |  |
| B5-SHARED-PHOTO-RETIRE-DOT5 | 验收两款在架商品共享实拍主图的换图与清理 | review | P1 | FRZ-05、PKG-01、PKG-08、PKG-30 | B5 |  |  |  |
| B6-APPLIANCE-SPEC-PUBLISH-DOT5 | 锁定小家电规格分级确认及买家页分次发布 | review | P1 | FRZ-05、PKG-01、PKG-07、PKG-08、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | B6 |  |  |  |
| B6-APPLIANCE-SUCTION-INTAKE-DOT5 | 核验清洁电器导入表的吸力数值、单位和逐行出处 | review | P1 | FRZ-05、PKG-01、PKG-07 | B6 |  |  |  |
| B6-APPLIANCE-SUCTION-UNIT | 清洁电器吸力导入区分 Pa、kPa 与 AW | fix | P1 | FRZ-05、PKG-01、PKG-07 | B6 |  |  |  |
| B6-APPLIANCE-VOLUME-INTAKE-DOT5 | 核验家电产品表容量单位与候选值的千倍偏差 | review | P1 | FRZ-05、PKG-01、PKG-07 | B6 |  |  |  |
| B6-APPLIANCE-VOLUME-UNIT | 按家电行业包识别容量表头并双向换算升与毫升 | fix | P1 | FRZ-05、PKG-01、PKG-07 | B6 |  |  |  |
| B6-CUSTOM-FACT-READBACK-DOT5 | 验收商户自定义参数从后台建档到商品与两种规格各自确认修订 | review | P1 | FRZ-04、FRZ-05、PKG-01、PKG-18、PKG-30、PKG-34 | B6 |  |  |  |
| B6-EIGHT-INDUSTRY-PACKS | 补齐 packages/industry-packs 缺失的 8 个外贸行业包并纳入默认注册表 | feature | P1 |  | B6 |  |  |  |
| B6-KITCHEN-VARIANT-REVIEW-DOT5 | 验收同款不同货号的主体材质与食品接触材质分开更正和确认 | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B6 |  |  |  |
| B6-SUCTION-THREE-SOURCE-REVIEW-DOT5 | 核验同款吸力三份来源在商户选源前后的读回 | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B6 |  |  |  |
| B7-DNT-CURSOR-RECLASSIFY-DOT5 | 锁定禁译术语游标词重分类前后的真实续页与刷新 | review | P1 | FRZ-04、PKG-18、ADM-UI | B7 |  |  |  |
| B7-DNT-PACK-ROUNDTRIP-QA-DOT5 | 独立验收：行业包术语的禁译锁定和解锁联动 | review | P1 | FRZ-04、PKG-18 | B7 |  |  |  |
| B7-GLOSSARY-PUBLISH-DOT5 | 锁定禁译品牌与标准译法进入双语买家标题 | review | P1 | FRZ-05、PKG-08、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | B7 |  |  |  |
| B7-PG-TM-RELEASE-DOT5 | 验收同一商品句段在两页复用翻译记忆，重发时只更新已改语种 | review | P1 | FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-18、PKG-34 | B7 |  |  |  |
| B7-TERM-REVISION-PREVIEW-DOT5 | 验收商品术语更正后旧译文复核与编辑器预览 | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-08、PKG-13、PKG-15、PKG-16、PKG-22、PKG-27 | B7 |  |  |  |
| B7-TERM-UPGRADE-READBACK-DOT5 | 验收旧版中文商品术语带数据升级后按语言对更正与回读 | review | P1 | FRZ-04、PKG-18、PKG-34 | B7 |  |  |  |
| BUYER-BASKET-FLOW-STATES | 买家站询盘车多品五态状态机、5 秒无障碍删除撤销、同品去重原生对话框确认与来源型号归因链路独立渲染模块 | feature | P1 |  | C5 |  |  |  |
| BUYER-COOKIE-CONSENT-PANEL | 买家站：一方 Cookie 偏好横幅、原生 dialog 偏好设置弹窗、拒绝零追踪守卫、隐私中心状态与三语页脚合规导航独立渲染模块（P1） | feature | P1 |  | I5 |  |  |  |
| BUYER-PAGES-REAL-DATA | 买家站：供应商信息页 /supplier、空态路由与 Sitemap 自动裁剪、三语 QC/OEM 文案与 OEM 三步复核回执模块化渲染器（P1） | feature | P1 |  | C2 |  |  |  |
| BUYER-SITE-TEMPLATES-SLICE | 买家站点三套主题模板、全页面切片与移动端响应式（apps/renderer） | feature | P1 | FRZ-04 | C1 |  |  |  |
| BUYER-ZH-DEMO-WORDING | 买家站简中页面去掉“演示”字样并经 agents:manual 同步更新 3 份锁定测试（所有者已批准） | fix | P1 |  |  |  |  |  |
| C1-ARTICLE-PUBLISH-CUTOVER-QA-DOT5 | C1 已发布文章正文只在重新发布后切换的独立验收 | review | P1 | FRZ-04、PKG-14、PKG-16、PKG-22、PKG-25 | C1 |  |  |  |
| C1-BLK2 | 按设计稿补齐区块与样式：社媒、订阅、公告条、价格与合作、案例、功能页等新类型，各区块样式扩到设计稿数量 | feature | P1 | C1-VAR | C1 |  |  |  |
| C1-BUYER-ZHTW-COVERAGE | 补齐买家站繁体中文（zh-TW）文案覆盖 | feature | P1 | FRZ-05 | C1 |  |  |  |
| C1-CATALOG-RESET-DETAIL-QA-DOT5 | 验收双语筛选侧栏重置到目录及反序商品行逐项落点 | review | P1 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16 | C1 |  |  |  |
| C1-CERT-SELECTION-PUBLISH-DOT5 | 锁定商户证书墙多证书选取与更换后的买家可见范围 | review | P1 | FRZ-05、PKG-08、PKG-13、PKG-14、PKG-16、PKG-22、PKG-25 | C1 |  |  |  |
| C1-FEATURED-PRODUCT-SWAP-QA-DOT5 | 验收首页主推商品切换后新旧型号与规格各归其页 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16 | C1 |  |  |  |
| C1-HEADER-INQUIRY-INTAKE-DOT5 | 核对并登记无表单页页头询盘按钮空跳转 | review | P1 | FRZ-05、PKG-16 | C1 |  |  |  |
| C1-HEADER-INQUIRY-TARGET | 让无表单页的页头询盘按钮指向同语种可达表单 | fix | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C1 |  |  |  |
| C1-MOTION-LAYER | 买家站动效层（C1-MOTION 交付）：Site Motion 变量、8 大动效预设、减少动态效果兜底与 C7-08 120KB 延迟预算 | feature | P1 | C1-VAR | C1 |  |  |  |
| C1-QUICK-VIEW-OPTIONS-QA-DOT5 | 验收买家在同页快览两款样品时，起订量与选项互不串用 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16 | C1 |  |  |  |
| C1-TABS-PRODUCT-WORKER-QA-DOT5 | 验收买家产品页两组选项卡独立切换及重发后的说明顺序 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C1 |  |  |  |
| C1-TPL-T03-T10-THEMES | 补齐 T03–T10 八个行业内置主题与 8 页模板组合（对齐 Figma 112:254） | feature | P1 | DSN-BLK、C1-VAR | C1 |  |  |  |
| C1-WHATSAPP-FALLBACK-RELEASE-QA-DOT5 | 验收商户更替联系号码时双语买家页保留询盘入口 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C1 |  |  |  |
| C10-ANALYTICS-REMOVAL-QA-DOT5 | 验收分步停用第三方统计时买家页同意横幅与脚本同步切换 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C10 |  |  |  |
| C10-CONSENT-RUNTIME-ACCEPT-DOT5 | C10 已编译站点同意或拒绝后的统计脚本独立验收 | review | P1 | FRZ-05、PKG-16、PKG-31 | C10 |  |  |  |
| C10-REPORT-ENTRY | 让买家从页脚打开本站同语种的举报说明并能返回 | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C10 |  |  |  |
| C10-REPORT-ENTRY-INTAKE-DOT5 | 复核买家页脚举报链接能否打开本站说明页 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C10 |  |  |  |
| C2-FACTORY-PRESET-WORKER-QA-DOT5 | 验收制造商采用工厂模板后导航和已确认产线数据随独立发布更新 | review | P1 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C2 |  |  |  |
| C2-PRODUCT-SLOT-WORKER-DOT5 | 验收商品实拍缺口不冒用图库或生成图，补图重发后买家可见 | review | P1 | FRZ-05、PKG-01、PKG-03、PKG-04、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C2 |  |  |  |
| C3-ABOUT-COPY-PUBLISH-QA-DOT5 | 验收已发布双语企业介绍复制成展厅页，独立改稿后保留同语联系入口 | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  |  |  |
| C3-BLOCK-ORDER-RELEASE-QA-DOT5 | 验收桌面拖拽和手机移动区块后的预览与买家阅读顺序 | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  |  |  |
| C3-CAMPAIGN-REMOVAL-QA-DOT5 | 验收撤下英文活动专区后询价入口与双语目录摘要 | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  |  |  |
| C3-EDITOR-HANDOFF-DOT5 | 验收店主交接首页编辑后，两人改动在草稿与逐版差异中各自保留 | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、C3-PUCK-C、PKG-04 | C3 |  |  |  |
| C3-EDITOR-LIFECYCLE-WIRE | 统一挂载编辑器生命周期套件（2 秒自动保存、编辑锁、版本差异回滚与多页切换）到可视化画布外壳 | feature | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  |  |  |
| C3-FORM-SETTINGS-INTAKE-DOT5 | 核对询价表单设置能否进入双语预览和已发布页面 | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  |  |  |
| C3-HISTORY-REPUBLISH-QA-DOT5 | 验收恢复从未上线的中间草稿时预览、撤销栈与独立再发布 | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  |  |  |
| C3-INLINE-PROPOSAL-RELEASE-QA-DOT5 | 验收行内缩短提案的采纳、撤销与双语重发 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  |  |  |
| C3-INQUIRY-RPC-REVISION-DOT5 | 锁定询价表单经管理 RPC 二次调整后双语预览与重发结果 | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  |  |  |
| C3-INQUIRY-SETTINGS-PG | 持久化商户询价表单必填设置并供预览和发布编译共用 | feature | P1 | FRZ-03、FRZ-04、FRZ-05、FRZ-09、C3-PUCK-B、PKG-16、PKG-18、PKG-22 | C3 |  |  |  |
| C3-INQUIRY-SETTINGS-PG-INTAKE-DOT5 | 复核商户后台询价表单必填配置的持久化与预览、发布编译路径 | review | P1 | FRZ-03、FRZ-04、FRZ-05、FRZ-09、C3-PUCK-B、PKG-16、PKG-18、PKG-22 | C3 |  |  |  |
| C3-INQUIRY-SETTINGS-PUBLISH | 让询价表单设置进入双语预览和发布快照 | fix | P1 | FRZ-05、PKG-14、PKG-16、PKG-22、PKG-25 | C3 |  |  |  |
| C3-MOBILE-AUTOSAVE-READBACK-DOT5 | 验收手机编辑首屏标题不失焦自动保存后重开草稿与版本读回 | review | P1 | FRZ-04、FRZ-05、FRZ-09、ADM-UI、C3-PUCK-B、C3-PUCK-C、PKG-04、PKG-18 | C3 |  |  |  |
| C3-NESTED-CARDS-RELEASE-QA-DOT5 | 验收双语嵌套导购卡片独立编辑与发布后跳转 | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  |  |  |
| C3-OEM-DRAFT-REPLACE-QA-DOT5 | 验收商户撤掉从未发布的 OEM 草稿后，同址新页只展示正式流程 | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  |  |  |
| C3-PHOTO-SLOT-PUBLISH-QA-DOT5 | 验收手机编辑单个实拍图位后的预览和发布 | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  |  |  |
| C3-PREVIEW-RENEW-BRAND-QA-DOT5 | 验收七天预览到期重开后新品牌样式与双语买家页显式发布一致 | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  |  |  |
| C3-PREVIEW-SITE-LOCALES | 首页整页预览按主站语言列表和默认语言生成切换入口 | fix | P1 | FRZ-04、FRZ-05、C3-PUCK-B、C3-PUCK-C、PKG-16、PKG-18、PKG-31 | C3 |  |  |  |
| C3-PREVIEW-SITE-LOCALES-INTAKE-DOT5 | 核对主站首页整页预览的语种入口与默认语言路径 | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、C3-PUCK-C、PKG-16、PKG-18、PKG-31 | C3 |  |  |  |
| C3-PUCK-DND-CANVAS | 可视化编辑器组件化拖拽排版画布：真区块所见即所得、嵌套插槽守卫、可视化样式卡片与复杂字段编辑器 | feature | P1 | C3-PUCK、C3-PUCK-C | C3 |  |  |  |
| C3-ROUTE-RETURN-INTAKE-DOT5 | 核对商户把已发布页面改回原址时买家能否打开 | review | P1 | FRZ-05、PKG-09、PKG-14、PKG-22、PKG-25 | C3 |  |  |  |
| C3-ROUTE-RETURN-REDIRECT | 页面改回原址后不再被旧 301 规则挡住 | fix | P1 | FRZ-05、PKG-09、PKG-14、PKG-22、PKG-25 | C3 |  |  |  |
| C3-ROUTE-RETURN-WORKER-QA | 复测商户将地址改回后发布的页面和旧址跳转 | review | P1 | FRZ-05、PKG-09、PKG-14、PKG-22、PKG-25 |  |  |  |  |
| C3-THEME-PREVIEW-BASE | 整页预览使用站点基础主题而非演示主题 | fix | P1 | FRZ-04、FRZ-05、PKG-16、PKG-18、C3-PUCK-C | C3 |  |  |  |
| C3-THEME-PREVIEW-BASE-INTAKE-DOT5 | 核对编辑器整页预览与站点已保存主题 | review | P1 | FRZ-04、FRZ-05、PKG-16、PKG-18、C3-PUCK-C | C3 |  |  |  |
| C4-BATCH-COPY-PUBLISH-QA-DOT5 | 验收多页英文文案整批确认与独立发布 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-36 | C4 |  |  |  |
| C4-SPEC-LABEL-WORKER-QA-DOT5 | 验收对话补丁改双语规格标签时保留已确认事实且不自动发布 | review | P1 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16 | C4 |  |  |  |
| C5-BUYER-LOCALE-RETURN | 让买家模板的语言切换器能回到同页默认语种 | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C5 |  |  |  |
| C5-BUYER-LOCALE-RETURN-INTAKE-DOT5 | 核验买家从繁中工程方案页切回英文时仍停在原语种 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C5 |  |  |  |
| C5-CASE-SEARCH-HANDOFF-QA-DOT5 | 验收繁中案例调序后，三语静态索引、摘要和详情落点一致 | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C5 |  |  |  |
| C5-EDITOR-LOCALE-COVERAGE-DOT5 | 独立验收：同页保存与三语覆盖状态读回 | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-04 | C5 |  |  |  |
| C5-EMPTY-CATALOG-ROLLBACK-QA-DOT5 | 验收空目录建议词和替代选型入口随默认语切换及回滚恢复 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C5 |  |  |  |
| C5-TERMS-PUBLISHED-LINK-QA-DOT5 | C5 买家站条款链接跨语言别名可达验收 | review | P1 | PKG-14、PKG-16、PKG-22、PKG-25 | C5 |  |  |  |
| C5-TRADITIONAL-NAV-ROUNDTRIP-QA-DOT5 | 验收默认繁中站点从首页进入深层指南后切换语言仍在同页 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C5 |  |  |  |
| C5-TRILINGUAL-WORKER-ALTERNATES-DOT5 | 锁定三语买家联系页语言互链与发布档位 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-14、PKG-16、PKG-31 | C5 |  |  |  |
| C6-COLD-START-CUTOVER-REVIEW-DOT5 | 复核商户发布冷启动接线与买家版本切换顺序 | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-14、PKG-15、PKG-16、PKG-18、PKG-31 | C6 |  |  |  |
| C6-EDITOR-LOCALE-SNAPSHOT | 编辑器换语发布时保留其他已发布的有效首页语言 | fix | P1 | FRZ-04、FRZ-05、PKG-18、C3-PUCK-B | C6 |  |  |  |
| C6-EDITOR-LOCALE-SNAPSHOT-INTAKE-DOT5 | 核对编辑器跨语言发布后的当前首页快照 | review | P1 | FRZ-04、FRZ-05、PKG-18、C3-PUCK-B | C6 |  |  |  |
| C6-FACT-QA-LOCATION-PG | 受控发布时将未确认事实阻断项定位到候选页、语言和文档位置 | fix | P1 | FRZ-03、FRZ-04、FRZ-05、FRZ-09、PKG-18 | C6 |  |  |  |
| C6-FACTORY-ROUTE-HANDOFF-DOT5 | 验收工厂开放日专页接管模板原址、撤下及历史恢复 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C6 |  |  |  |
| C6-LIVE-DIFF-WORKER-QA-DOT5 | 核对发布前差异清单与买家实际增删改页面一致 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C6 |  |  |  |
| C6-MANUAL-PDF-ROLLBACK-QA-DOT5 | 验收站点回滚后英简同名 PDF 说明书与下载链接一起复原 | review | P1 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-30、PKG-31 | C6 |  |  |  |
| C6-MERCHANT-PUBLISH-PG | 接通商户显式发布与买家同版读回 | feature | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-14、PKG-15、PKG-16、PKG-18、PKG-31 | C6 |  |  |  |
| C6-MERCHANT-PUBLISH-PG-INTAKE-DOT5 | 登记显式商户发布到买家同版本读回的验收缺口 | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-14、PKG-15、PKG-16、PKG-18、PKG-31 | C6 |  |  |  |
| C6-PG-PUBLISH-CONTRACT-INTAKE-DOT5 | 登记全量 PostgreSQL 发布仓储的旧接口合同缺口 | review | P1 | FRZ-04、PKG-04、PKG-08、PKG-16 | C6 |  |  |  |
| C6-PRODUCT-COPY-RELEASE-DOT5 | 验收商户补存单款商品译文后买家目录、详情与搜索随发布切换 | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-14、PKG-16、PKG-18、PKG-31、PKG-34 | C6 |  |  |  |
| C6-PRODUCT-MAIN-PHOTO | 显式发布时为自动生成的商品目录和详情绑定合格主图 | feature | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-14、PKG-15、PKG-16、PKG-18、PKG-31、PKG-34 | C6 |  |  |  |
| C6-PRODUCT-MAIN-PHOTO-INTAKE-DOT5 | 核对商户发布时在架商品主图是否进入买家目录与详情 | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-14、PKG-15、PKG-16、PKG-18、PKG-31、PKG-34 | C6 |  |  |  |
| C6-PUBLISH-EXPIRY-ACCEPT-DOT5 | C6 证书到期拒绝发布时保留买家原版本的独立验收 | review | P1 | FRZ-05、PKG-08、PKG-14、PKG-16、PKG-22、PKG-25 | C6 |  |  |  |
| C6-ROUTE-DEPENDENTS-WORKER-QA-DOT5 | 验收内页改址后的增量发布与双语买家入口 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C6 |  |  |  |
| C6-STALE-REPORT-INTAKE-DOT5 | 登记过期译文到同版候选质检报告的接线缺口 | review | P1 | FRZ-04、FRZ-05、PKG-18 | C6 |  |  |  |
| C6-STALE-TRANSLATION-FINDING-PG | 冻结候选页时将过期译文写入同版本质检警告 | feature | P1 | FRZ-04、FRZ-05、PKG-01、PKG-18、C3-PUCK-B | C6 |  |  |  |
| C6-UPLOAD-INTERRUPT-QA-DOT5 | 验收二次发布上传中断后买家仍读完整旧版并可显式重试 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C6 |  |  |  |
| C6-WORKER-REDIRECT-ROLLBACK-DOT5 | 锁定买家旧链接随发布历史回滚恢复 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C6 |  |  |  |
| C7-CAROUSEL-CYCLE-DOT5 | 验收买家翻看主视觉到首尾时双向循环且当前图片与说明一致 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-CATALOG-FILTER-DETAIL-DOT5 | 验收买家在商品目录组合筛选后进入对应型号的规格与询价位置 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-CATEGORY-MATCH | 买家筛选分类按所属分支匹配，不按商品标题匹配 | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-30 | C7 |  |  |  |
| C7-CATEGORY-MATCH-INTAKE-DOT5 | 核验商品标题含灯具分类名时配件是否混入灯具分类 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-30 | C7 |  |  |  |
| C7-COMPARE-CATALOG-CUTOVER-DOT5 | 验收买家对比表、反序目录与两款详情的起订量同步切换 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C7 |  |  |  |
| C7-DOWNLOAD-FILE | 让技术下载页返回同版公开资料而非询价网页 | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-DOWNLOAD-FILE-INTAKE-DOT5 | 核验买家技术下载按钮能否取回同版配光文件 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-FREEZE-INBOX-CONTINUITY-DOT5 | 锁定站点冻结前已收询盘、在途表单与另一商户的连续性 | review | P1 | PKG-09、PKG-10、PKG-12、PKG-14、PKG-15、PKG-25 | C7 |  |  |  |
| C7-HERO-PRIORITY-WORKER-QA-DOT5 | 验收三套内置照明主题换首图后的买家图片优先级与脚本预算 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-IES-DOWNLOAD-REVISION-DOT5 | 验收双语下载中心替换灯具光度资料后，买家取得正确版本 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C7 |  |  |  |
| C7-INQUIRY-REVIEW-EDIT-DOT5 | 验收买家询盘预览前的校验恢复与返回修改 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-MISSING-CONTACT-PATH-QA-DOT5 | 验收买家从多语言缺页找回联系表单 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-MOTION-LOADER-WORKER-QA-DOT5 | 验收减少动画偏好不加载动效包及重发后的延迟加载 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-OFFLINE-RESUME-WORKER-DOT5 | 锁定买家站点临时下线与恢复的 Worker 验收 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-PRODUCT-GRID | 首页手选商品网格按同版公开目录显示商品和可达入口 | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-PRODUCT-GRID-INTAKE-DOT5 | 核验首页手选商品网格缺少商品卡与询盘入口 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-PRODUCT-SPEC | 按商品绑定的规格表展示该商品已确认的公开参数 | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-PRODUCT-SPEC-INTAKE-DOT5 | 核验按商品绑定的规格表丢失已确认功率 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-PUBLISHED-ASSET-CACHE-DOT5 | 锁定两套主题发布切换的买家静态资源指纹与缓存 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-SEARCH-WORKER-ACCEPT-DOT5 | 独立验收：买家搜索索引、目标页与按语言停止索引 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-14 | C7 |  |  |  |
| C7-SUBDOMAIN-ROLLBACK-QA-DOT5 | 验收回滚到仅平台子域版时，买家页面与收录指令一同恢复 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C7 |  |  |  |
| C7-VIDEO-ENTRY | 为买家主视觉和正文视频接入已有的点击播放控件 | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-VIDEO-ENTRY-INTAKE-DOT5 | 核验买家主视觉与正文视频是否提供可操作的播放入口 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C8-DUAL-PRIMARY-HANDOFF-QA-DOT5 | 验收已发布双自定义域往返切换时两站买家入口与版本一致 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-16、PKG-36 | C8 |  |  |  |
| C8-LEGACY-BOOKMARK-WORKER-QA-DOT5 | 验收旧站目录书签迁移后相近型号与联系页准确落地 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-36 | C8 |  |  |  |
| C8-TXT-WORKER-CUTOVER-ACCEPT-DOT5 | 独立验收：TXT 验证前后买家 Worker 切换与网站收尾 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14 | C8 |  |  |  |
| C9-CATALOG-TRAIL-ROLLBACK-QA-DOT5 | 验收产品目录退出索引及回滚时，型号页面包屑仍可往返且只标注可索引路径 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C9 |  |  |  |
| C9-FAQ-FACT-RELEASE-QA-DOT5 | 验收双语 FAQ 使用已确认事实后买家问答、结构化标注和站内搜索一致 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-05、PKG-08、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C9 |  |  |  |
| C9-LOCALE-SHARE-META-QA-DOT5 | 验收逐页分享摘要撤销后仅该语言恢复站点默认 | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25、PKG-31 | C9 |  |  |  |
| C9-PRIMARY-SITEMAP-WORKER-DOT5 | 锁定首选域名、旧链接和站点地图的一致性 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-36 | C9 |  |  |  |
| C9-RENAME-MARKET-RELEASE-QA-DOT5 | 验收英文指南改址并新增简繁版后旧书签与三语入口同步切换 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-05、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C9 |  |  |  |
| CT-ASSET-UPLOAD-FOLDERS | 素材上传、内容指纹去重、单条失败重试、分组归类与 B5-01 来源标记工作台（UI-CT-05a） | feature | P1 |  | B5 |  |  |  |
| CT-BRAND-PROFILE-VISIBILITY | 企业与品牌档案、公开范围与品牌变更复核工作台（UI-CT-04a / P1） | feature | P1 |  | B3 |  |  |  |
| CT-NEW-SKU-BATCH-GATE | 新建产品完整度评分门禁、批量预检过滤与三语文案编辑专页工作台（UI-CT-03） | feature | P1 |  | B4 |  |  |  |
| CT-VARIANT-PRICE-VALIDITY | 按型号核对规格来源、公开价格有效期与跨品类样例工作台（UI-CT-02b / P1） | feature | P1 |  | B4 |  |  |  |
| CT-WORKBENCH-SHELL | 商户内容工作台 /content 总览壳与 4 张诚实入口卡（UI-CT-01） | feature | P1 |  | B4 |  |  |  |
| D1-BUYER-COMPANY-CRM | 保留买家明填的公司名供商户按询盘号查阅（Dot3） | fix | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  |  |  |
| D1-BUYER-COMPANY-INTAKE-DOT5 | 核对买家明填公司名能否随同号询盘交给商户 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  |  |  |
| D1-CART-LINK-HANDOFF-DOT5 | 锁定买家从双语商品链接组建询盘车后的商户收件与摘要 | review | P1 | PKG-08、PKG-09、PKG-10、PKG-13、PKG-14、PKG-16、PKG-32 | D1 |  |  |  |
| D1-COMPANY-SUPPLEMENT-DOT5 | 核验同一买家补填公司名后按询盘分别读回，下一次询价不沿用旧名 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  |  |  |
| D1-CONTACT-FIRST-TOUCH-INTAKE-DOT5 | 核对先联系后选品的询盘首次推广来源 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  |  |  |
| D1-D2-ASSIGN-INBOX-ACCEPT-DOT5 | 独立验收：买家询盘入库、自动分配与商户销售收件箱 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  |  |  |
| D1-D2-CSV-HANDOFF-DOT5 | 锁定买家询盘合并到商户收件箱和导出 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-13、PKG-14、PKG-15、PKG-25 | D2 |  |  |  |
| D1-D2-OPEN-WINDOW-RPC-DOT5 | 锁定买家首笔询盘合并边界与新会话的产品归属 | review | P1 | PKG-10、PKG-14、PKG-15、PKG-25 | D2 |  |  |  |
| D1-D3-FACT-REFRESH-RPC-DOT5 | 锁定买家询盘在产品规格更正后重新起草的事实版本 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-14、PKG-15、PKG-25 | D3 |  |  |  |
| D1-D3-MERGED-TERMS-DOT5 | 锁定买家同号补选第二款后重新起草不混用单价与交期 | review | P1 | FRZ-05、PKG-01、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-14、PKG-15、PKG-25 | D3 |  |  |  |
| D1-DETAIL-PRODUCT-INTAKE-DOT5 | 核对买家从商品详情询价后商户能否辨认所询商品 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-10、PKG-14、PKG-15、PKG-16、PKG-18 | D1 |  |  |  |
| D1-DURABLE-RECEIPT-CONTRACT-INTAKE-DOT5 | 核对三步询盘页与持久化受理的回执契约 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-10、PKG-14、PKG-16、PKG-18 | D1 |  |  |  |
| D1-E1-DRAFT-RETENTION-DOT5 | 锁定关联报价草稿后的询盘留存预览 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-11、PKG-18、PKG-34 | D1 |  |  |  |
| D1-FORM-QUANTITY-CONTEXT-CRM | 单独保留未选品联系表单的采购数量 | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-10、PKG-14、PKG-15、PKG-16、PKG-25 | D1 |  |  |  |
| D1-FORM-QUANTITY-CONTEXT-INTAKE-DOT5 | 核对未选品联系表单的明填采购数量是否可回读 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-10、PKG-14、PKG-15、PKG-16、PKG-25 | D1 |  |  |  |
| D1-INQUIRY-FLOW-RECEIPT-UI | 三步询盘仅在服务端回执可核实时显示已送出（Dot3） | fix | P1 | FRZ-05、PKG-14、PKG-16 | D1 |  |  |  |
| D1-PLAIN-FORM-RECEIPT-UI | 普通买家询盘表单按可核实回执展示受理状态 | fix | P1 |  | D1 |  |  |  |
| D1-PUBLIC-INQUIRY-INSERT-PG | 为已验证买家表单提供仅写的持久询盘仓储（Dot3） | feature | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-18 | D1 |  |  |  |
| D1-PUBLIC-INQUIRY-TARGET-READ-PG | 校验公开询盘请求对应的已发布站点 | feature | P1 | FRZ-04、FRZ-05、PKG-18 | D1 |  |  |  |
| D1-PUBLIC-OWNER-INBOX-DOT5 | 锁定公开询盘受理后店主收件箱新增与正常重试不重记 | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D1 |  |  |  |
| D1-QUOTE-ATTRIBUTION-REPLAY-QA | 锁定单品询价数量与推广归因从 Worker 到商户收件箱的联合重放 | chain | P1 |  |  |  |  |  |
| D1-QUOTE-SCOPE-MERGE-QA | 锁定补充询价从单款到多款时商户收件箱的数量归属 | chain | P1 |  |  |  |  |  |
| D1-RECEIPT-SUPPRESSION-ACCEPT-DOT5 | 独立验收：买家回执受抑制时仍保留商户询盘 | review | P1 | FRZ-04、FRZ-05、PKG-10、PKG-32 | D1 |  |  |  |
| D1-SKU-QUANTITY-CRM | 保留单品询价的结构化数量供商户跟进 | fix | P1 | PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  |  |  |
| D1-SKU-QUANTITY-INTAKE-DOT5 | 核对单品询价数量从买家表单到商户收件箱的传递 | review | P1 | PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  |  |  |
| D1-SOURCE-FIELDS-INTAKE-DOT5 | 核对并登记买家商品询盘的推广来源与落地页传递 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  |  |  |
| D1-STOREFRONT-FORM-TRANSPORT | 对齐买家站普通联系表单与 Worker 的安全提交格式（Dot3） | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-14、PKG-15 | D1 |  |  |  |
| D2-ASSIGNED-INBOX-COUNTRY-PG | D2 本人已分配询盘按买家国家与状态组合分页筛选 | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D2 |  |  |  |
| D2-ASSIGNED-INBOX-STATUS-PG | D2 本人已分配询盘按状态有界分页筛选 | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D2 |  |  |  |
| D2-CATEGORY-DESK-HANDOFF-DOT5 | 锁定混合品类询盘按完整选品分给专员并读回命中明细 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  |  |  |
| D2-CLOSED-RETURN-ACCEPT-DOT5 | 锁定已成交或流失的客户再次询盘独立分配 | review | P1 | PKG-10 | D2 |  |  |  |
| D2-D3-BILINGUAL-NOTE-HANDOFF-DOT5 | 锁定买家补充询盘后内部协作备注与双语草拟的交接 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-32 | D3 |  |  |  |
| D2-D3-UNIT-DRAFT-RETURN-DOT5 | 锁定销售放弃一单最新回复后按原单位恢复两单手稿 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D3 |  |  |  |
| D2-D4-RETURN-CASEBOOK-DOT5 | 锁定老买家再次询盘时销售从联系人历史找回原单协作记录 | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  |  |  |
| D2-E1-ASSIGNED-RECEIPTS-DOT5 | 锁定同一买家两次询盘交给不同销售时各自的内部报价草稿回执 | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-11、PKG-18、PKG-34 | E1 |  |  |  |
| D2-E1-LAST-LINK-PREVIEW-DOT5 | 锁定两份报价草稿分次改挂时的询盘留存预览 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-11、PKG-18、PKG-34 | D2 |  |  |  |
| D2-GROUPED-QTY-INTAKE-DOT5 | 核对高意向询盘摘要是否截短买家明确数量 | review | P1 | FRZ-05、PKG-04、PKG-10、PKG-13、PKG-32 | D2 |  |  |  |
| D2-GROUPED-QTY-SUMMARY | 询盘摘要保留带分组符的完整数量和原单位（Dot3） | fix | P1 | FRZ-05、PKG-04、PKG-10、PKG-13、PKG-32 | D2 |  |  |  |
| D2-INBOX-ARRIVAL-CURSOR-DOT5 | 锁定两名销售翻页间新到询盘的续页与刷新归属 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  |  |  |
| D2-INQUIRY-LAST-ACTIVITY-RETENTION | 按买家最后一次有效补充计算合并询盘保留期 | fix | P1 | PKG-10、PKG-14、PKG-15、PKG-19、PKG-25 | D2 |  |  |  |
| D2-MEMBER-INBOX-ASSIGNED-CURSOR-PG | 为商户收件箱提供分配给本人的有界分页查询（Dot3） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D2 |  |  |  |
| D2-MEMBER-INBOX-PG | D2 成员询盘收件箱：按 PostgreSQL 权限与分配范围读取最小摘要 | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D2 |  |  |  |
| D2-NEGOTIATING-RETURN-RPC-DOT5 | 锁定流失询盘由原销售重开洽谈后买家补充的归属与首响 | review | P1 | PKG-10、PKG-14、PKG-15、PKG-25 | D2 |  |  |  |
| D2-OWN-INQUIRY-FORM-QUANTITY-READ-PG | 商户询盘详情读回未选品联系表单的采购数量 | feature | P1 |  | D2 |  |  |  |
| D2-OWN-INQUIRY-ITEMS-PG | D2：按本人已分配询盘分页读回买家明确选择的产品与数量（Dot3） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D2 |  |  |  |
| D2-OWN-INQUIRY-MESSAGE-PG | D2：按已分配询盘编号读回本人待回复的原文（Dot3） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D2 |  |  |  |
| D2-OWN-INQUIRY-NOTES-PG | 持久化本人当前接单询盘的内部备注并按事件编号读回 | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | M-D2 |  |  |  |
| D2-REGION-ROUTING-TIMELINE-DOT5 | 锁定询盘地区规则调整前后的归属、收件箱与分配时间线 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  |  |  |
| D2-REPLY-SLA-ROUNDTRIP-DOT5 | 锁定已确认的首次回复写入和逾期预览之间的数据库往返 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  |  |  |
| D2-RESTORE-SLA-RETENTION-DOT5 | 锁定商户捞回误标询盘后的首响计时与留存 | review | P1 | FRZ-05、PKG-03、PKG-10 | D2 |  |  |  |
| D2-ZH-GROUPED-QTY-REGRESSION | Dot3：修复中文紧贴分组数量时询盘摘要截尾或漏项 | fix | P1 | FRZ-05、PKG-04、PKG-10、PKG-13、PKG-32 | D2 |  |  |  |
| D2-ZH-GROUPED-QTY-REGRESSION-INTAKE-DOT5 | 复核中文询盘紧贴分组数量时摘要丢单位或截尾 | review | P1 | FRZ-05、PKG-04、PKG-10、PKG-13、PKG-32 | D2 |  |  |  |
| D3-BILINGUAL-ATTACHMENT-RECHECK | D3 双语草稿重拟时剔除失效附件并核对审计 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-32 | D3 |  |  |  |
| D3-BILINGUAL-FACT-LOCALE | D3 双语回复草稿按实际买家语言无损格式化已核实事实 | fix | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-32 | D3 |  |  |  |
| D3-BILINGUAL-PREVIEW-RPC | Dot2 商户 RPC 接入 Dot3 现有双语询盘草稿预览 | feature | P1 | FRZ-05、PKG-01、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-15、PKG-32 | D3 |  |  |  |
| D3-BILINGUAL-PREVIEW-RPC-INTAKE-DOT5 | 核对商户起草入口能否显式选择买家语言并取得中文对照 | review | P1 | FRZ-05、PKG-01、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-15、PKG-32 | D3 |  |  |  |
| D3-BILINGUAL-TRADITIONAL-ZH | 双语回复草稿的繁中买家正文与选定语言一致 | fix | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-32 | D3 |  |  |  |
| D3-DAY14-FOLLOWUP | 为无后续的报价补齐第十四天跟进草稿 | fix | P1 | FRZ-05、PKG-03、PKG-10、PKG-32 | D3 |  |  |  |
| D3-DAY14-FOLLOWUP-INTAKE-DOT5 | 核对报价跟进草稿第十四天的独立提醒阶段 | review | P1 | FRZ-05、PKG-03、PKG-10、PKG-32 | D3 |  |  |  |
| D3-DRAFT-COMMERCIAL-PENDING | D3 询盘草稿将无依据的英文商业承诺替换为明确待填项 | fix | P1 | FRZ-05、PKG-01、PKG-04、PKG-08、PKG-10、PKG-13、PKG-15、PKG-32 | D3 |  |  |  |
| D3-E1-DUAL-DRAFT-DOT5 | 锁定同一询盘的手写回复与内部报价草稿独立恢复和放弃 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-11、PKG-18 | D3 |  |  |  |
| D3-LATEST-REPLY-HANDOFF-DOT5 | 锁定同一询盘两次回复的最新投递与首次响应 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D3-OWN-MANUAL-DRAFT-CONTEXT-PG | D3 同一快照核对本人指定手写草稿与当前接单询盘原文 | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D3-OWN-MANUAL-DRAFT-READ-PG | 读取本人当前接单询盘的手写未发送回复草稿（Dot3） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D3-OWN-MANUAL-DRAFT-RESUME-PG | D3 按本人接单的询盘恢复最近一份未发手写草稿 | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D3-OWN-MANUAL-DRAFT-SAVE-PG | 为本人接单的询盘保存一份手写未发送回复草稿（Dot3） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D3-REPLY-FAILED-HANDOFF-DOT5 | 锁定销售与店主两次回复失败时各自的交接回执和询盘首响 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D3-REPLY-TEMPLATE-CREATE-PG | D3 管理员创建租户共享回复模板并原子审计 | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D3-REPLY-TEMPLATE-ROUNDTRIP-DOT5 | 锁定管理员创建及改名后销售端回复模板清单读回 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D3-TEMPLATE-REUSE-DRAFT-DOT5 | 锁定回复模板旧名复用后销售草稿的原始归属 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D3-TEMPLATE-SPLIT-EDIT-DOT5 | 锁定店主改名与管理员修文后销售所见仍对应同一回复模板 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D4-BASELINE-CURSOR-HANDOFF-QA | D4 商机编辑基线续页按当前改派、角色和租户重新授权 | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34 | D4 |  |  |  |
| D4-COMPANY-PRETAG-HANDOFF-DOT5 | 锁定已分级企业联系人首次询盘后的公司视图与历史原文 | review | P1 | PKG-10、PKG-13、PKG-14、PKG-32 | D4 |  |  |  |
| D4-CONTACT-INQUIRY-HISTORY-CURSOR-PG | D4 从可见询盘续读同一联系人的其他可见询盘摘要 | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D4 |  |  |  |
| D4-DEAL-DUAL-EDIT-REPLAY-DOT5 | 锁定销售从同一商机快照分别改期和改预计金额后的重放 | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34 | D4 |  |  |  |
| D4-DEAL-RESCHEDULE-CALENDAR-DAY | 商机改期按原始日历日比较现值、目标和重试 | fix | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  |  |  |
| D4-DUE-INFLIGHT-SNAPSHOT-DOT5 | 锁定商机改期过程中旧快照晚到不覆盖新清单 | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34、ADM-UI | D4 |  |  |  |
| D4-DUE-WINDOW-REFILL-DOT5 | 锁定销售清除与恢复跟进日期时到期清单第 50 位的补位 | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34 | D4 |  |  |  |
| D4-FORECAST-READBACK-DOT5 | 锁定销售更正两笔相邻大额商机后清空与零值的真实刷新 | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34、ADM-UI | D4 |  |  |  |
| D4-HISTORY-SPAM-REFILL-QA | D4 联系人最近历史在询盘标垃圾后按可见范围补位 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  |  |  |
| D4-IMPORT-COMMIT-RECEIPT-DOT5 | 锁定联系人导入已提交却丢回执时的核实提示与补录 | review | P1 | FRZ-04、FRZ-09、PKG-10、PKG-18、PKG-32 | D4 |  |  |  |
| D4-INQUIRY-CSV-PROVENANCE-QA-DOT5 | D4 首次询盘建联系人和 CSV 导入来源保留的独立验收 | review | P1 | FRZ-04、PKG-10、PKG-18、PKG-32 | D4 |  |  |  |
| D4-INQUIRY-HISTORY-ROUNDTRIP-DOT5 | 锁定同一买家跨渠道询盘与联系人历史回读 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  |  |  |
| D4-OWN-DEAL-EDIT-BASELINES-PG | D4 本人未关闭商机的跟进日期与预计金额编辑基线分页读取 | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  |  |  |
| D4-OWN-DEAL-FOLLOWUP-ROUNDTRIP-DOT5 | 独立验收：销售本人商机的跟进日期读取、修改与换负责人 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-34 | D4 |  |  |  |
| D4-REOPEN-DUE-HANDOFF-DOT5 | 锁定商机成交或流失后退出待跟进、重开后按原日期恢复并可改期 | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34 | D4 |  |  |  |
| D4-TIER-EXPORT-RECONCILE-DOT5 | 锁定采购联系人换岗后企业视图与分级导出名单同步 | review | P1 | PKG-10、PKG-32 | D4 |  |  |  |
| D5-BUYER-CHAT-WIDGET | 买家站 Chat 站内 AI 客服区块与浮窗（对接 /_api/chat 与 /_api/inquiry，三语与 D5-01 披露） | feature | P1 |  |  |  |  |  |
| D5-CHAT-EN-HOW-MUCH | 识别英语买家 How much for 批量询价并引导留资 | fix | P1 | FRZ-05、PKG-10、PKG-14 | D5 |  |  |  |
| D5-CHAT-EXPLICIT-MODEL-MATCH | D5 客服明确单一型号时不以普通词重合引用其他型号的规格 | fix | P1 | FRZ-05、PKG-10、PKG-14 | D5 |  |  |  |
| D5-CHAT-HANDOFF-INBOX-ACCEPT-DOT5 | 独立验收：买家聊天显式转询盘与商户收件箱 | review | P1 | PKG-10、PKG-13、PKG-14 | D5 |  |  |  |
| D5-CHAT-INCREMENTAL | 按客服开关刷新增量页面和资源 | fix | P1 | FRZ-05、PKG-09、PKG-16、PKG-31 | D5 |  |  |  |
| D5-CHAT-INCREMENTAL-INTAKE-DOT5 | 核验客服浮窗开关切换后的增量页面和同版静态资源 | review | P1 | FRZ-05、PKG-09、PKG-16、PKG-31 | D5 |  |  |  |
| D5-CHAT-MESSAGE-ROUTING-DOT5 | 锁定英文咨询转留言后两名销售的收件箱轮派 | review | P1 | PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D5 |  |  |  |
| D5-CHAT-MODEL-SUFFIX | 客服明确单一后缀型号时不混答同系列其他款（Dot3） | fix | P1 | FRZ-05、PKG-10、PKG-13、PKG-14 | D5 |  |  |  |
| D5-CHAT-MODEL-SUFFIX-INTAKE-DOT5 | 核对客服按同系列不同后缀型号回答商品规格 | review | P1 | FRZ-05、PKG-10、PKG-13、PKG-14 | D5 |  |  |  |
| D5-CHAT-WIDGET-LEAD-BRIDGE | 接通客服浮窗明确同意留资后的询盘受理与回执 | fix | P1 | PKG-03、PKG-10、PKG-13、PKG-14、PKG-16 | D5 |  |  |  |
| D5-CHAT-WIDGET-LEAD-INTAKE-DOT5 | 核对客服浮窗明确同意留资后的询盘受理回执 | review | P1 | PKG-03、PKG-10、PKG-13、PKG-14、PKG-16 | D5 |  |  |  |
| D5-HOW-MUCH-INTAKE-DOT5 | 核对英文买家直接问总价时能否进入留资引导 | review | P1 | FRZ-05、PKG-10、PKG-14 | D5 |  |  |  |
| DOCS-UI-GAP-AUDIT | 前端 UI 遗漏核查报告（对照 #1237 197 WP 与 main 源码） | ops | P1 |  |  |  |  |  |
| DOCS-UI-LAUNCH-DISPATCH | 前端 UI 上线派工清单：记录所有者 2026-12-15 裁定并按工位拆分待领任务 | feature | P1 |  |  |  |  |  |
| DS-DESIGN-TOKENS-PKG | 新建 packages/design-tokens 统一 admin、www、ops 三端设计令牌（UI-DS-01，所有者已批准） | feature | P1 |  |  |  |  |  |
| DSN-AUTO | Figma：自动化配方库与流程画布、询价表单字段设计器 | feature | P1 |  | H6 |  |  |  |
| E1-BUYER-AMEND-DRAFT-DOT5 | 锁定买家两次变更需求后的报价草稿修订链 | review | P1 | PKG-10、PKG-11、PKG-14、PKG-15、PKG-25 | E1 |  |  |  |
| E1-D1-RELIST-SNAPSHOT-DOT5 | 锁定商品换代复用原链接名后询盘与未发报价的历史快照 | review | P1 | FRZ-04、PKG-18、PKG-34 | E1 |  |  |  |
| E1-DRAFT-UNIT-ROUNDTRIP-DOT5 | 锁定报价草稿混合计量、逐行舍入与备注包装回读 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-11 | E1 |  |  |  |
| E1-E2-BUYER-INVOICE-READ-DOT5 | 锁定买家已审报价到形式发票收款信息核验 | review | P1 | FRZ-05、PKG-03、PKG-11、PKG-28 | E1 |  |  |  |
| E1-EQUAL-TOTAL-DRAFT-PREVIEW-DOT5 | 锁定同额换行报价草稿修订后的双语量价预览 | review | P1 | FRZ-05、PKG-03、PKG-11、PKG-28 | E1 |  |  |  |
| E1-OWN-INQUIRY-QUOTE-DRAFT-CREATE-PG | 为本人当前接单询盘保存内部报价草稿 | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-11、PKG-18 | E1 |  |  |  |
| E1-OWN-INQUIRY-QUOTE-DRAFT-HTTP | 为本人接单的询盘提供内部报价草稿接口 | feature | P1 | FRZ-04、FRZ-09、PKG-18 | E1 |  |  |  |
| E1-OWN-INQUIRY-QUOTE-DRAFT-READ-PG | 商户按询盘和报价编号读取本人未发送草稿 | feature | P1 |  | E1 |  |  |  |
| E1-PROFORMA-TAX-LOCALE-INTAKE-DOT5 | 核对并登记英文形式发票默认税费提示的语言缺口 | review | P1 | FRZ-05、PKG-03、PKG-11、PKG-28 | E1 |  |  |  |
| E1-QUOTE-DRAFT-SESSION-RETRY-QA | 锁定同一商户成员重新登录后重试只保留一份内部报价草稿 | review | P1 | FRZ-04、FRZ-09、PKG-18 | E1 |  |  |  |
| E1-QUOTE-INCOTERMS | E1 报价草稿支持企业档案中的其余六个贸易术语并提供双语进口责任提示 | fix | P1 | FRZ-04、FRZ-05、PKG-03、PKG-11、PKG-15、PKG-28 | E1 |  |  |  |
| E1-QUOTE-LINE-UNIT | E1 报价草稿、修订和双语单据逐行保留计量单位 | fix | P1 | FRZ-04、FRZ-05、PKG-11、PKG-15、PKG-28 | E1 |  |  |  |
| E1-QUOTE-PLACE-INTAKE-DOT5 | 核对未发报价草稿能否保留贸易术语指定地点 | review | P1 | FRZ-04、FRZ-05、PKG-03、PKG-11、PKG-15、PKG-28 | E1 |  |  |  |
| E1-QUOTE-REVISION-TOTAL-ACCEPT-DOT5 | 独立验收：报价修订合计边界与买家审批快照 | review | P1 | FRZ-04、FRZ-05、PKG-11、PKG-15 | E1 |  |  |  |
| E1-RESTORED-CATALOG-PREFILL-DOT5 | 核对旧商品版本恢复后报价预填不复活到期价 | review | P1 | FRZ-05、PKG-01、PKG-08、PKG-30 | E1 |  |  |  |
| E1-SALES-OWNER-REVIEW-DOT5 | 锁定销售接单起草、店主逐版确认与买家重复查看的角色交接 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-11、PKG-13、PKG-14、PKG-15、PKG-25 | E1 |  |  |  |
| E1-SAMPLE-FREIGHT-DRAFT-DOT5 | 锁定样品草稿运费修改、回滚、重加后的总额 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-11 | E1 |  |  |  |
| E1-YEAR-TURN-QUOTE-RPC-DOT5 | 锁定跨年重试报价草稿后买家看到的原单与新年度连续编号 | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-11、PKG-13、PKG-14、PKG-15、PKG-25 | E1 |  |  |  |
| E2-E3-DISPUTE-READ-QA-DOT5 | 独立验收：TEST 支付记录、商户状态与待举证队列的一致读回 | review | P1 | FRZ-04、PKG-11、PKG-18 | E3 |  |  |  |
| E4-EVIDENCE-REFRESH-DOT5 | 锁定商户按争议编号刷新截止顺序与同类证据准备进度 | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-11、PKG-18、ADM-UI | E4 |  |  |  |
| ENG-18-LEGACY-STATUS-NOTE-DOT5 | 为 ENG-18 主线旧阻塞补登记 Git-v2 生效及未结评审证据 | review | P1 | FIX-ENG-18、XR-FIX-ENG-18 | ENG |  |  |  |
| ENG-CONNECTOR-INBOX-DOCS | 统一连接器普通交付与根工位的分片和自动合并说明 | fix | P1 | ENG-09、ENG-15 | ENG |  |  |  |
| ENG-CONNECTOR-INBOX-DOCS-INTAKE-DOT5 | 核对连接器工位的旧交付指令并交总控统一 | review | P1 | ENG-09、ENG-15 | ENG |  |  |  |
| F1-DISCONNECT-METRIC-HISTORY-DOT5 | 锁定社媒断开只撤待发帖、已发指标仍可查 | review | P1 | FRZ-04、FRZ-05、PKG-18 | F1 |  |  |  |
| F2-CERT-SWEEP-REPLAN-DOT5 | 核对证书分批到期后双平台新排期仅引用有效来源 | review | P1 | PKG-08、PKG-12、PKG-19、PKG-27 | F2 |  |  |  |
| F2-FACT-PLAN-RPC-DOT5 | 锁定内容计划只引用当前已确认的商品事实 | review | P1 | PKG-04、PKG-08、PKG-12、PKG-13、PKG-15、PKG-27 | F2 |  |  |  |
| F2-MEDIA-REPLAN-DOT5 | 锁定商品主图更换后四周排期与补拍清单同步变化 | review | P1 | PKG-08、PKG-12、PKG-13、PKG-33 | F2 |  |  |  |
| F2-PLAN-FACT-VALIDITY | F2 生成社媒周计划时不再引用当天已失效的事实 | fix | P1 | FRZ-05、PKG-08、PKG-12、PKG-13、PKG-15、PKG-27 | F2 |  |  |  |
| F2-PLAN-RPC-IDEMPOTENCY | F2 社媒周计划带幂等键重试时复用已成功的创建回执 | fix | P1 | FRZ-04、FRZ-05、PKG-12、PKG-13、PKG-15、PKG-27 | F2 |  |  |  |
| F2-PLAN-TIME-BUDGET-DOT5 | 锁定跨夏令时调频后四周排期与首周双语预算预告 | review | P1 | PKG-04、PKG-05、PKG-08、PKG-12、PKG-13、PKG-15、PKG-33 | F2 |  |  |  |
| F2-SHOT-ACK-RECOVERY-DOT5 | 锁定拍摄任务标记不拍遇相同错误后的重连判定和重试 | review | P1 | FRZ-04、FRZ-05、PKG-18 | F2 |  |  |  |
| F2-UTM-CUTOVER-WORKER-DOT5 | 验收主域切换后四周社媒计划逐槽直达正确商品并保留追踪 | review | P1 | PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-33 | F2 |  |  |  |
| F3-LOCALE-REPLACEMENT-DOT5 | 核验双语营销计划只换一份文案时的复核记录与事实版本 | review | P1 | FRZ-04、FRZ-05、PKG-18 | F3 |  |  |  |
| F3-PHOTO-DRAFT-REVIEW-DOT5 | 验收营销草稿补齐实拍派生图后仍需商户确认 | review | P1 | PKG-01、PKG-08、PKG-12、PKG-13、PKG-30 | F3 |  |  |  |
| F3-SLOT-FACT-EXPIRY-DOT5 | 锁定跨越规格到期日的社媒排期复核与更正影响清单 | review | P1 | PKG-01、PKG-08、PKG-12、PKG-13 | F3 |  |  |  |
| F4-CARD-FACT-TEXT-DOT5 | 锁定四比例社媒卡片与已确认商品事实逐字一致 | review | P1 | FRZ-05、PKG-04、PKG-08、PKG-13、PKG-37 | F4 |  |  |  |
| F4-CAROUSEL-TIMELINE-DOT5 | 锁定商品轮播图重排后的已确认字幕与竖版分镜逐帧一致 | review | P1 | PKG-08、PKG-13、PKG-37 | F4 |  |  |  |
| FIX-DB-ENTRY | 修 connectFromEnv 未传入口参数：生产进程的 Db 入口守卫退化为 all，admin/ops/edge 进程也能开程序会话与 asSystem | fix | P1 |  | A1 |  |  |  |
| FIX-ENG-22-ROLLUP-ATOMICITY | 修复 inbox-rollup 多操作分片半写入未回滚与工作流提交前缺 verify（XR-ENG-22） | infra | P1 |  |  |  |  |  |
| FIX-INBOX-C3-PUCK-DND | 清理 .eng/inbox-rejected/C3-PUCK-DND-CANVAS.json 残留、补登变更记录并拦截分片台账越级 task_set passed | fix | P1 |  | J2 |  |  |  |
| FIX-INBOX-D1-FORM-TRANSPORT | 清理 .eng/inbox-rejected/D1-STOREFRONT-FORM-TRANSPORT.json 残留、补登变更记录并拦截分片非法 task_set 状态流转 | fix | P1 |  | J2 |  |  |  |
| FIX-M-J3-C | FIX-M-J3-B 余项：模型评估未验证时 modelEvalPassed 与 passed 不得为 true（需所有者批准并贴 agents:manual 替换锁定 m-j3 第 6 条）；注入门禁的留出攻击与正常语料由非实现方编写并锁定；正则对改写攻击泛化差，接模型分类器或回放评估；隐藏标签里的中文载荷检出（先由非实现方补锁定测试） | fix | P1 | FIX-M-J3-B |  |  |  |  |
| FIX-M-J5-E | J5-05 14 天闸门改用有来源的上游发布时间、锁定时间由数据库记录（需要 9 个上游版本的发布页与发布时间）（释放历史无锁 in_progress 状态回 ready） | fix | P1 | FIX-M-J5-B |  |  |  |  |
| FIX-POLICY-CONCURRENCY | 为 agents-policy.yml 按 PR 编号配置 concurrency 并发去重，消除同 PR 重复排队 | fix | P1 |  | J2 |  |  |  |
| FRZ09-UI-SMS-ERROR | 手机短信验证码失效后留在同一验证流程 | fix | P1 | FRZ-09 |  |  |  |  |
| G1-BUYER-BEACON-INTAKE-DOT5 | 核对买家页访问汇总的第一方接线 | review | P1 | PKG-12、PKG-14、PKG-15、PKG-16、PKG-25、PKG-31 | G1 |  |  |  |
| G1-BUYER-PAGEVIEW-BEACON | 规划合规的买家页匿名汇总接线 | feature | P1 | FRZ-04、FRZ-05、FRZ-06、M-C7 | G1 |  |  |  |
| G1-PAID-EVENT-REPLAY-DOT5 | 锁定推广浏览重放不虚增商户来源统计 | review | P1 | FRZ-04、FRZ-05、PKG-18 | G1 |  |  |  |
| G1-PRODUCT-SUCCESSOR-RANK-DOT5 | 锁定旧款下架并关联替代型号后，商品榜不转移历史浏览 | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | G1 |  |  |  |
| G1-SOURCE-LOCALE-READBACK-DOT5 | 锁定商户流量来源换语言重读后不被旧空响应覆盖 | review | P1 | FRZ-04、FRZ-05、PKG-18、ADM-UI、PKG-33 | G1 |  |  |  |
| G1-UTC-LEAP-READBACK-DOT5 | 锁定跨闰月浏览日表的缺日、真零与三十日滚出 | review | P1 | FRZ-04、FRZ-05、PKG-18 | G1 |  |  |  |
| G1-VISITS-DIGEST-RPC-DOT5 | 验收买家站浏览上报进入本租户后台周报 | review | P1 | PKG-12、PKG-14、PKG-15、PKG-25 | G1 |  |  |  |
| G2-CRM-TOUCH-WINDOW-DOT5 | 锁定商户询盘按提交时刻回看三十天首末来源 | review | P1 | PKG-04、PKG-10、PKG-13、PKG-15、PKG-33 | G2 |  |  |  |
| G2-FORM-DROPOFF-INBOX-DOT5 | 核对合并询盘的表单提交次数与流失提醒阈值 | review | P1 | PKG-10、PKG-13、PKG-15、PKG-33、PKG-37 | G2 |  |  |  |
| G2-TRAFFIC-PRODUCT-RECONCILE-DOT5 | 锁定迟到浏览事件对来源统计、商品排行和日表的影响 | review | P1 | FRZ-04、FRZ-05、PKG-18 | G2 |  |  |  |
| G3-HISTORY-CUTOFF-BACKFILL-DOT5 | 锁定社媒快照跨月补录与更正时商户最近三十条历史的进出边界 | review | P1 | FRZ-04、FRZ-05、PKG-18 | G3 |  |  |  |
| G3-INQUIRY-DIGEST-BRIDGE | 把买家站新增有效询盘及社媒来源计入商户经营周报 | fix | P1 | PKG-10、PKG-12、PKG-14、PKG-15、PKG-25 | G3 |  |  |  |
| G3-INQUIRY-DIGEST-INTAKE-DOT5 | 核对买家站首条有效社媒询盘是否进入商户周报 | review | P1 | PKG-10、PKG-12、PKG-14、PKG-15、PKG-25 | G3 |  |  |  |
| G3-PILLAR-INBOX-WEIGHTS-DOT5 | 锁定合并询盘交给下周内容支柱权重时不按提交次数重复计数 | review | P1 | PKG-01、PKG-04、PKG-08、PKG-10、PKG-12、PKG-13、PKG-15、PKG-37 | G3 |  |  |  |
| G3-SNAPSHOT-GAP-REPORT-DOT5 | 验收双平台已存点击更正后对比报告只撤回对应的缺数说明 | review | P1 | FRZ-04、PKG-18、PKG-37 | G3 |  |  |  |
| G3-SNAPSHOT-HISTORY-QA-DOT5 | 锁定社媒指标入库到后台历史的实际读写往返 | review | P1 | FRZ-04、FRZ-05、PKG-18 | G3 |  |  |  |
| G3-WORKER-STDIN-CORRECTION-DOT5 | 锁定分段输入的社媒更正从工作进程到商户历史 | review | P1 | FRZ-04、FRZ-05、PKG-18 | G3 |  |  |  |
| G4-DIGEST-LOCALE-RPC-DOT5 | 锁定中英越三语周报预览与后台七日统计一致 | review | P1 | PKG-04、PKG-12、PKG-13、PKG-15、PKG-35、PKG-37 | G4 |  |  |  |
| G4-RECIPIENT-ACK-RECOVERY-DOT5 | 锁定周报收件人保存回执丢失后的查询与重试 | review | P1 | FRZ-04、FRZ-05、PKG-18 | G4 |  |  |  |
| G4-RECIPIENT-CURSOR-EDIT-DOT5 | 锁定周报收件人翻页途中增删后按原游标续读与刷新对账 | review | P1 | FRZ-04、FRZ-05、PKG-18 | G4 |  |  |  |
| G4-RECIPIENT-REJOIN-DOT5 | 锁定成员离开再加入后周报收件人须重新登记 | review | P1 | FRZ-04、FRZ-05、PKG-18 | G4 |  |  |  |
| G4-REPORT-RETRY-READBACK-DOT5 | 锁定周报生成重试期间所有者与登记成员读回同一完整周次 | review | P1 | FRZ-04、FRZ-05、PKG-18 | G4 |  |  |  |
| G4-RETURNING-BUYER-ATTRIBUTION-DOT5 | 锁定同一买家直访与社媒两笔询盘在周报滚动时的来源归属 | review | P1 | PKG-10、PKG-12、PKG-14、PKG-15、PKG-25 | G4 |  |  |  |
| H1-POLICY-ROUTE-KEY | 恢复平台公开文案策略在全迁移库的登记与更新 | fix | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | H1 |  |  |  |
| H1-POLICY-ROUTE-KEY-INTAKE-DOT5 | 核对全迁移后平台公开文案路由策略的登记兼容性 | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | H1 |  |  |  |
| H1-RETRY-WALLET-RPC-DOT5 | 锁定结构化文案重试失败及后续成功的商户余额与审计一致 | review | P1 | PKG-02、PKG-05、PKG-12、PKG-13、PKG-15、PKG-25 | H1 |  |  |  |
| H2-APPROVAL-ATOMIC-RETRY-DOT5 | 锁定资料确认审批在提交前中断后的原子回滚与重试 | review | P1 | FRZ-04、PKG-18、PKG-34 | H2 |  |  |  |
| H2-APPROVAL-STEP-LINK | 审批请求持久化所挂的人工步骤编号 | fix | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | H2 |  |  |  |
| H2-APPROVAL-STEP-LINK-INTAKE-DOT5 | 核对资料确认请求与工作流挂起步骤能否直接关联 | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | H2 |  |  |  |
| H2-DRAFT-APPROVAL-REOPEN-DOT5 | 锁定同一询盘另存新稿后原待审批任务仍指向送审稿 | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | H2 |  |  |  |
| H2-PUBLISH-APPROVAL-RESUME-DOT5 | 锁定发布审批后中断续跑只推进原获批版本 | review | P1 | PKG-02、PKG-12、PKG-33 | H2 |  |  |  |
| H2-STEP-RETRY-MIRROR-DOT5 | 锁定建站步骤重试与待审批状态的数据库回读 | review | P1 | FRZ-04、PKG-18、PKG-34 | H2 |  |  |  |
| H2-WEEKLY-INQUIRY-QUEUE-DOT5 | 锁定周报运行中到达的询盘优先于排队周报且不阻塞另一商户 | review | P1 | PKG-02、PKG-12、PKG-33 | H2 |  |  |  |
| H3-HELP-FEEDBACK-TRACE-DOT5 | 核对帮助答案修订后原反馈的追踪和审计归属 | review | P1 | PKG-03、PKG-04、PKG-12、PKG-13 | H3 |  |  |  |
| H3-PROMPT-SCORE-TRACE-DOT5 | 锁定提示词候选漏写商品单位时版本评分与本地追踪可区分 | review | P1 | PKG-03、PKG-06、PKG-08、PKG-13 | H3 |  |  |  |
| H3-QA-CANARY-DELTA-DOT5 | 锁定发布前质检警告与阻断对灰度建议的不同影响 | review | P1 | FRZ-05、PKG-01、PKG-06、PKG-13 | H3 |  |  |  |
| H4-CHUNK-REVISION-IDENTITY | 区分同页原位改稿前后的知识片段引用 | fix | P1 | FRZ-04、PKG-06、PKG-13 | H4 |  |  |  |
| H4-CITATION-REVISION-INTAKE-DOT5 | 核对同页改稿后新旧知识引用能否区分 | review | P1 | FRZ-04、PKG-06、PKG-13 | H4 |  |  |  |
| H4-FACT-REVISION-ACCEPT-DOT5 | 锁定知识检索随已确认参数更正更新 | review | P1 | PKG-04、PKG-06、PKG-08、PKG-13 | H4 |  |  |  |
| H4-OCR-PAGE-RECOVERY-DOT5 | 验收混合目录缺页重试后商户知识检索补齐原页码且不重复 | review | P1 | PKG-06、PKG-13、PKG-36 | H4 |  |  |  |
| H4-VARIANT-DRAFT-PROVENANCE-DOT5 | 锁定同系列不同灯头的知识查询与手写回复草稿逐条溯源 | review | P1 | FRZ-04、FRZ-05、PKG-06、PKG-18、PKG-21 | H4 |  |  |  |
| H7-ASSISTANT-INQUIRY-RPC-DOT5 | 锁定经营助手区分本周归因和当前可见询盘 | review | P1 | PKG-04、PKG-10、PKG-12、PKG-13、PKG-15 | H7 |  |  |  |
| H7-EDIT-CARD-PREVIEW-DOT5 | 锁定经营助手两份改站提案中仅选定卡片交给编辑器后预览可撤回 | review | P1 | PKG-04、PKG-12、PKG-13、PKG-15、PKG-22、PKG-25 | H7 |  |  |  |
| H7-QA-FACT-REASONS-DOT5 | 锁定经营助手只解释本轮质检尚未确认的商品规格 | review | P1 | PKG-01、PKG-04、PKG-08、PKG-13、PKG-15、PKG-25 | H7 |  |  |  |
| H7-QUOTE-REVISION-CARD-DOT5 | 锁定经营助手区分报价草稿预览与逐版待确认卡 | review | P1 | PKG-04、PKG-10、PKG-11、PKG-12、PKG-13、PKG-15 | H7 |  |  |  |
| I1-KYB-QUEUE-ROLLBACK-DOT5 | 核对企业验证例外待办与商户补件进度在提交中断后的同步恢复 | review | P1 | FRZ-04、FRZ-09、PKG-18 | I1 |  |  |  |
| I1-PACK-RETIRE-CUTBACK-DOT5 | 核对行业包新版退役后三批商户的版本选择与术语读回 | review | P1 | FRZ-04、FRZ-09、PKG-18 | I1 |  |  |  |
| I1-PAUSE-REMAINING-SLOTS-DOT5 | 验收商户先撤单渠道排期后，运营暂停只计余量且旧回执不恢复排期 | review | P1 | PKG-12、PKG-13、PKG-15、PKG-27 | I1 |  |  |  |
| I1-TICKET-QUEUE-HANDOFF-DOT5 | 核对普通工单转交与重新入队时的首响和运营审计 | review | P1 | FRZ-04 | I1 |  |  |  |
| I1-TICKET-REPLY-READBACK-DOT5 | 验收商户提交工单后跨会话读回运营首响与同号重放 | review | P1 | FRZ-04、FRZ-09、PKG-15、PKG-18 | I1 |  |  |  |
| I2-FOOTER-DISMISS-REPLAY-DOT5 | 核对页脚反馈结案后的重复提交与运营审计 | review | P1 | FRZ-04、PKG-18 | I2 |  |  |  |
| I2-FOOTER-REPORT-INTAKE-PG | 页脚举报入库第一步：在已解析的本站上下文幂等登记一条最小举报 | feature | P1 | FRZ-04、PKG-18 | I2 |  |  |  |
| I3-BILLING-BUNDLE-AUDIT-DOT5 | 核对两店合成账单导出包与最小审计摘要逐次对应 | review | P1 | PKG-05、PKG-12、PKG-15、PKG-23、PKG-27 | I3 |  |  |  |
| I3-EDITOR-PUBLISHER-RECEIPT-DOT5 | 核对编辑保存、店主显式发布与后续草稿的署名和版本边界 | review | P1 | FRZ-03、FRZ-04、FRZ-05、FRZ-09、PKG-18、C3-PUCK-B | I3 |  |  |  |
| I3-RELEASE-AUDIT-CUTOVER-DOT5 | 验收发布审计落库失败时，质检、主站和路由不出现部分切换 | review | P1 | FRZ-03、FRZ-04、FRZ-09、PKG-18 | I3 |  |  |  |
| I3-REVIEW-TICKET-AUDIT-DOT5 | 锁定双商户企业复核的案件审计与运营工单对账 | review | P1 | PKG-04、PKG-12、PKG-27 | I3 |  |  |  |
| I3-TEMPLATE-DIGEST-READ-DOT5 | 核对同一店主切换两店后的模板审计与平台日摘要 | review | P1 | FRZ-04、PKG-18 | I3 |  |  |  |
| I4-USAGE-DAY-AUDIT-DOT5 | 核对跨月补录用量的分租户日汇总与运营审计 | review | P1 | FRZ-04、PKG-18、PKG-34 | I4 |  |  |  |
| I5-DSR-CLOCK-AUDIT-DOT5 | 锁定同一请求人跨商户数据工单的到期时间与完成审计 | review | P1 | PKG-12、PKG-15、PKG-27 | I5 |  |  |  |
| I5-INQUIRY-LAST-ACTIVITY-INTAKE-DOT5 | 核验买家追加询盘后保留期是否从最后一次往来起算 | review | P1 | PKG-10、PKG-14、PKG-15、PKG-19、PKG-25 | I5 |  |  |  |
| I5-LEAP-INQUIRY-RETENTION-DOT5 | 验收闰日询盘到期清理后商户收件箱、导出与运营计数一致 | review | P1 | PKG-10、PKG-14、PKG-15、PKG-19、PKG-25 | I5 |  |  |  |
| I6-DRILL-HISTORY-AUDIT-DOT5 | 锁定季度恢复演练补录顺序、失败留痕与逐笔审计 | review | P1 | FRZ-04、PKG-12 | I6 |  |  |  |
| I6-HOMEPAGE-404-INTAKE-DOT5 | 核验已发布站点首页持续缺页时运营巡检是否误报健康 | review | P1 | PKG-09、PKG-10、PKG-12、PKG-13、PKG-19 | I6 |  |  |  |
| I6-HOMEPAGE-404-SLO | 已发布站点的指定首页合成探针收到 404 时计入可用性错误 | fix | P1 | PKG-09、PKG-10、PKG-12、PKG-13、PKG-19 | I6 |  |  |  |
| I6-PDF-RECEIPTS-DOT5 | 核对 #108 评审后 #116 实际受测版本与主线继承 | review | P1 | XR-FIX-M-I6-C、FRZ-04 | I6 |  |  |  |
| I6-PROBE-RECOVERY-RPC-DOT5 | 区分买家首页恢复和运营巡检累计错误率 | review | P1 | PKG-09、PKG-12、PKG-19、PKG-27 | I6 |  |  |  |
| I6-PROBE-SALES-ROTATION-DOT5 | 锁定合成巡检不抢占买家询盘轮派名额或混入导出 | review | P1 | PKG-10、PKG-19、PKG-25 | I6 |  |  |  |
| I6-SCHEDULER-DIAGNOSTIC-MINIMIZATION | 巡检任务失败诊断在结果、死信和审计入口统一最小化 | fix | P1 | PKG-19、PKG-12 | I6 |  |  |  |
| I6-SCHEDULER-FAILURE-ISOLATION | 巡检任务异常不可读取时仍隔离、记录死信并执行其余任务 | fix | P1 | PKG-19、PKG-12 | I6 |  |  |  |
| I6-SCHEDULER-HOST-LOOKUP-ISOLATION | 合成巡检按租户隔离站点指针解析异常并统一脱敏告警 | fix | P1 | PKG-19、PKG-12 | I6 |  |  |  |
| I6-SCHEDULER-INQUIRY-RECEIPT | 合成巡检只采信本租户且有有效询盘编号的自测回执 | fix | P1 | PKG-19、PKG-12、PKG-10 | I6 |  |  |  |
| I6-SCHEDULER-LEASE-GENERATION | I6 巡检任务旧执行结束不得释放同名持有者的新租约 | fix | P1 | PKG-19、PKG-12 | I6 |  |  |  |
| I6-SCHEDULER-PROBE-ISOLATION | I6 合成巡检隔离单租户首页请求异常，保留询盘和后续租户采样 | fix | P1 | PKG-19、PKG-12 |  |  |  |  |
| I6-SCHEDULER-PUBLISHED-ENROLLMENT | 本地全量巡检自动覆盖成功发布且仍可服务的合成站点 | fix | P1 | PKG-19、PKG-25 | I6 |  |  |  |
| I6-SCHEDULER-PUBLISHED-HOST | I6 合成巡检覆盖已发布的非默认主机 | fix | P1 | PKG-19、PKG-25 | I6 |  |  |  |
| I6-SWEEP-INBOX-ISOLATION-DOT5 | 锁定例行合成巡检不会写入商户询盘 | review | P1 | PKG-25、FRZ-05 | I6 |  |  |  |
| I7-FIRST-TOUCH-FUNNEL-DOT5 | 核对官网访客换渠道回访后运营漏斗的首访归因 | review | P1 | PKG-12、PKG-23、PKG-25、PKG-27 | I7 |  |  |  |
| I7-WWW-SIGNUP-HANDOFF | 自举官网中英开户入口交接到可用流程 | fix | P1 | FRZ-05、FRZ-09、PKG-23、PKG-25 | I7 |  |  |  |
| I7-WWW-SIGNUP-HANDOFF-INTAKE-DOT5 | 登记自举官网中英开户表单提交后没有可继续的开通入口 | review | P1 | FRZ-05、FRZ-09、PKG-23、PKG-25 | I7 |  |  |  |
| INQ-NOTIFICATION-RECOVERY-MOUNT | 商户后台：询盘通知投递失败恢复、一键重发与切换备用收件邮箱专页（P1） | feature | P1 |  | D2 |  |  |  |
| J3-CERT-SWEEP-HANDOFF-DOT5 | 锁定巡检跨日接手后到期证书只结转一次 | review | P1 | PKG-08、PKG-12、PKG-13、PKG-19 | J3 |  |  |  |
| J3-FACT-QA-LOCATION-INTAKE-DOT5 | 核对两页各有未确认事实时发布报告能否指明页面和文档位置 | review | P1 | FRZ-03、FRZ-04、FRZ-05、FRZ-09、PKG-18 | J3 |  |  |  |
| J3-FIRST-ROLLBACK-WIZARD-INTAKE-DOT5 | 核对首次发布冒烟回滚后的向导版本与两次提醒资格 | review | P1 | PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-16、PKG-19、PKG-25、PKG-31 | J3 |  |  |  |
| J3-INQUIRY-SLA-SWEEP-DOT5 | 锁定买家补充询盘后两小时首响巡检仍从原提交计时 | review | P1 | PKG-10、PKG-14、PKG-19、PKG-25 | J3 |  |  |  |
| J3-OPS-DIGEST-CUTOVER-DOT5 | 锁定运营巡检跨日后摘要只计当日且保留前序故障 | review | P1 | PKG-12、PKG-13、PKG-15、PKG-19、PKG-27 | J3 |  |  |  |
| J3-SMOKE-ROLLBACK-WORKER-DOT5 | 锁定本地发布冒烟失败后的买家页面自动恢复 | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-12、PKG-13、PKG-14、PKG-16、PKG-31 | J3 |  |  |  |
| J4-1012-LIVE-HANDOFF-DOT5 | 验收旧站升级 1012 后首发切换保留原版质检与站点指向 | review | P1 | FRZ-03、FRZ-04、FRZ-05、FRZ-09、PKG-18、C3-PUCK-B | J4 |  |  |  |
| J4-ADMIN-HEALTH-RECOVERY-DOT5 | 锁定商户后台健康探针在本地数据库恢复后恢复服务 | review | P1 | FRZ-09、FIX-M-J4-BOOT-B | J4 |  |  |  |
| J4-ADMIN-STAGED-ARTIFACT-BUILD | 在隔离目录构建候选后台并保留上一版可启动产物 | infra | P1 | FRZ-03、FRZ-09 | J4 |  |  |  |
| J4-AUTOMERGE-DEPLOY-HANDOFF-INTAKE-DOT5 | 登记自动合并后的测试服部署衔接，由总控接手 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-AUTOMERGE-DEPLOY-RECEIPT-QA-DOT5 | 区分自动合并、台账归并与测试服部署回执 | ops | P1 |  | J4 |  |  |  |
| J4-B014-XR-EVIDENCE-DOT5 | 核实 B-014 四份历史交叉评审与未登记批次的证据边界 | review | P1 | FRZ-08、ENG-12、ENG-13、ENG-15 | J4 |  |  |  |
| J4-CANARY-INVALID-TELEMETRY-AUDIT | 金丝雀演练拒绝缺失或非对象的整包遥测且不误记回滚 | fix | P1 | FRZ-04、PKG-24 | J4 |  |  |  |
| J4-CANARY-STAGE-ORDER | J4 金丝雀阶梯必须先小流量、严格递增且终止于全量 | fix | P1 | PKG-24、FIX-M-J4-BOOT-B | J4 |  |  |  |
| J4-CHANGE-EMPTY-STATEMENT | 三步变更计划不能用纯注释或空语句充当正向与回退 SQL | fix | P1 | FIX-M-J4、PKG-24 | J4 |  |  |  |
| J4-CHANGE-RESTORE-INTAKE-DOT5 | 拆分 #102 双写阶段修复与按变更可追溯的恢复证明 | review | P1 | FRZ-04、PKG-24 | J4 |  |  |  |
| J4-CHANGE-RESTORE-PROOF | 按变更核对已验证的备份与恢复记录 | fix | P1 | FRZ-04、PKG-24 | J4 |  |  |  |
| J4-DEPLOY-RELEASE-MANIFEST | 测试服恢复准备：离线生成并核对候选后台构建指纹清单 | infra | P1 | FRZ-03、FRZ-09 |  |  |  |  |
| J4-DUAL-WRITE-PHASE-GUARD | J4 双写阶段保留旧结构，统一两个变更计划校验入口 | fix | P1 | FIX-M-J4、PKG-24 |  |  |  |  |
| J4-ENV-KEY-DIAGNOSTIC | 启动与治理服务拒绝未知环境键时不回显原值 | fix | P1 | PKG-24、FIX-M-J4-BOOT-B | J4 |  |  |  |
| J4-FIRST-TEST-DEPLOY-SUCCESS-DOT5 | 核对 63592231 后首次测试服部署成功的版本与健康回执 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-FLAG-ROLLBACK-COHORT-DOT5 | 锁定灰度切回后的同批商户和开关覆盖 | review | P1 | PKG-24、FRZ-04 | J4 |  |  |  |
| J4-LAUNCH-EVIDENCE-WINDOW-DOT5 | 复盘：20 条主线 PR 的上线证据与三条关键路径 | review | P1 |  | J4 |  |  |  |
| J4-LEGACY-LEASE-AUDIT-INTAKE-DOT5 | 登记 Git-v2 切换遗留任务与工位状态对账 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-LOCAL-CONTROL-HOSTS | 本地联调集群启动时校验四个控制面主机名互不重叠 | fix | P1 | PKG-25、FIX-FRZ-06-B | J4 |  |  |  |
| J4-MANIFEST-PREFLIGHT-MATRIX-DOT5 | 核对离线候选构建指纹与迁移历史的双向兼容边界 | review | P1 | FRZ-03、FRZ-09 | J4 |  |  |  |
| J4-MATRIX-ASSET-ISOLATION | 离线默认构建不应把迁移审计包入口源码当作静态资源 | fix | P1 | FIX-M-J4-BOOT-B、PKG-24、FRZ-09 | J4 |  |  |  |
| J4-OVERRIDE-AUDIT-RETRY-DOT5 | 锁定单店灰度调整与审计同事务回退及恢复重试 | review | P1 | PKG-24、FRZ-04 | J4 |  |  |  |
| J4-POST074893F5-LAUNCH-RECEIPTS-DOT5 | 复核 074893f5 后主线验收、测试服档位与上线回执界线 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POST381-LAUNCH-RECEIPTS-DOT5 | J4 上一轮复盘后 21 个实际合入的验收与部署证据 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POST3F8BD320-LAUNCH-RECEIPTS-DOT5 | 复核新一批主线合并、测试锁与上线回执 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POST4B5C4741-LAUNCH-RECEIPTS-DOT5 | 复盘 4b5c4741 后 21 项实质改动的测试与部署证据 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POST4D509E13-LAUNCH-RECEIPTS-DOT5 | 复核 4d509e13 至 79524eda 的主线成果和上线证据 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POST63592231-LAUNCH-RECEIPTS-DOT5 | 复核 63592231 后编辑器、导入及测试服部署的业务验收缺口 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POST6EBAA614-LAUNCH-RECEIPTS-DOT5 | 复核 6ebaa614 后主线锁测与三条上线链路 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POST79524EDA-LAUNCH-RECEIPTS-DOT5 | 复核后续主线合并、锁测与上线证据 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POST83C481DC-LAUNCH-RECEIPTS-DOT5 | 复盘 83c481dc 后主线验收与失败的部署回执 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POST8D3C8B61-LAUNCH-RECEIPTS-DOT5 | 核对 8d3c8b61 之后的主线改动与三条上线路径 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POST952E0880-LAUNCH-RECEIPTS-DOT5 | 复核 952e0880 后主线验收、部署触发与实际前置失败界线 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POSTA5C441EE-LAUNCH-RECEIPTS-DOT5 | 复核 a5c441ee 后的真库验收、发布合同与测试服证据 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POSTAB382973-LAUNCH-RECEIPTS-DOT5 | 复核 ab382973 后的主线合并、测试锁与部署证据 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POSTE05E90AA-LAUNCH-RECEIPTS-DOT5 | 复核 e05e90aa 后的主线合并、测试锁与部署证据 | review | P1 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-RECHECK-READBACK-DOT5 | 锁定后台健康恢复不把重检中的候选版本读成上次通过 | review | P1 | FRZ-04、FRZ-09、FIX-M-J4-BOOT-B | J4 |  |  |  |
| J4-SELFHOSTED-RECEIPT-TRACE-DOT5 | 核对 #104/#105 合并报告与九系统验收台账的差异 | review | P1 | PKG-17、FRZ-04 | J4 |  |  |  |
| J4-STAFF-AUDIT-UPGRADE-INTAKE-DOT5 | 核对早期基线保留员工审计时的升级边界 | review | P1 | FRZ-03、FRZ-04、PKG-34 | J4 |  |  |  |
| J4-STAFF-AUDIT-UPGRADE-PLAN | 给含早期员工审计的保留库制定升级前判定与保护方案 | review | P1 | FRZ-03、FRZ-04、PKG-34 | J4 |  |  |  |
| J4-STAGING-PARITY | 预发启动矩阵必须明确声明与生产同构 | fix | P1 | PKG-24、FIX-M-J4-BOOT-B | J4 |  |  |  |
| J4-STAGING-SYNTHETIC-ONLY | 预发启动矩阵必须使用合成数据，不能沿用生产数据策略 | fix | P1 | PKG-24、FIX-M-J4-BOOT-B | J4 |  |  |  |
| J4-STORY-UPGRADE-BOOT-DOT5 | 验收后台旧库升级后保留多语公司故事的确认状态与独立版本 | review | P1 | FRZ-03、FRZ-04、FRZ-09、PKG-18 | J4 |  |  |  |
| J5-EXPORT-EVIDENCE-DOT5 | 核对 #103 租户导出评审与后续主线的证据边界 | review | P1 | FIX-M-J5-B、XR-FIX-M-J5-B | J5 |  |  |  |
| J5-PARTIAL-RECONCILE-HANDOFF-DOT5 | 核对开户回执中断后八项对账与九项齐备的交接边界 | review | P1 | FRZ-03、FRZ-04、PKG-03、PKG-17 | J5 |  |  |  |
| J5-QUARTERLY-REVIEW-HANDOFF-DOT5 | 验收开源组件季度复查在中断、换班重试与目录重建后的交接 | review | P1 | FRZ-04、PKG-03、PKG-17 | J5 |  |  |  |
| M-A6 | 模块 A6 通知中心（R1，13 个功能点） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-A2 | A6 |  |  |  |
| M-D1 | 模块 D1 询盘入口（R1，12 个功能点） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-C7 | D1 |  |  |  |
| M-G1 | 模块 G1 站点统计（R1，8 个功能点） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-C7 | G1 |  |  |  |
| M-I1 | 模块 I1 平台运营台（R1，9 个功能点） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-A2、M-I3 | I1 |  |  |  |
| M-I7 | 模块 I7 平台官网与获客（R1，4 个功能点） | module | P1 | FRZ-04、FRZ-05、FRZ-06、FRZ-09 | I7 |  |  |  |
| OPS-APPEAL-REVIEW-WORKBENCH | 运营台申诉复核工作台 O31、原处置人回避拦截与恢复站点回执闭环（UI-OP-07 / P1） | feature | P1 |  | I2 |  |  |  |
| OPS-AUTOMATION-PAUSE-RESUME | 平台运营台：三层自动化紧急暂停、恢复前资格核对、已撤排期防复活与延时恢复事后复查工作台（UI-OP-09 / P1） | feature | P1 |  | I1 |  |  |  |
| OPS-CHARGEBACK-CASE | 平台运营台拒付专案三项举证清单、截止时间阻断、重复回调幂等归并、双人收款限制复核与沙箱回执工作台 | feature | P1 |  | E4 |  |  |  |
| OPS-COMPLIANCE-REGISTRY | 运营台：五维合规数据地图、子处理方 30 天提前公告硬门禁、财务税务核定与条款同意登记册工作台 | feature | P1 |  | I5 |  |  |  |
| OPS-DISPUTE-EVIDENCE-PG | O32 拒付证据清单 PG 仓储：优先复用 dispute.evidence_checklist（M3） | infra | P1 |  |  |  |  |  |
| OPS-DSAR-CASE-WORKFLOW | 平台运营台：数据主体请求责任角色辨析、身份核验硬门禁、四类处置与跨子系统部分失败容错工作台（P1） | feature | P1 |  | I5 |  |  |  |
| OPS-DSAR-OFFBOARDING-NOTICES-UI | 运营台数据主体请求（DSAR）、租户停用跨系统清理与平台双语通知编排三大工作台闭环（UI-OP-07 / UI-OP-08 / P1） | feature | P1 |  | I5 |  |  |  |
| OPS-ENFORCEMENT-ACTIONS | 平台运营台：举报分拣、四级合规处置、高危双人复核闸门与强制双关联结案工作台（UI-OP-06 / O03·O16·O21·O26） | feature | P1 |  | I2 |  |  |  |
| OPS-ENFORCEMENT-KYB-CONFLICT-UI | 运营台四级渐进违规处置台与企业验证乐观锁 409 版本冲突消解器闭环（UI-OP-06 + UI-OP-03 / P1） | feature | P1 |  | I2 |  |  |  |
| OPS-FULL-CONSOLE-SLICE | 平台运营台 12 屏真实业务切片（O01–O44 双语工作台与受控抽屉） | feature | P1 | FRZ-04 |  |  |  |  |
| OPS-KYB-REVIEW-VERSIONED | 平台运营台：企业验证例外复核、乐观并发版本 409 比对与未接入筛查高风险拦截工作台（UI-OP-03 / O06·O20·O45·F07） | feature | P1 |  | I1 |  |  |  |
| OPS-LEGAL-TAKEDOWN-COMPLIANCE-MAP-UI | 运营台知识产权下架与官方来函受限证据流及五维合规数据地图登记册专页闭环（UI-OP-10 + UI-OP-12a / P1） | feature | P1 |  | I5 |  |  |  |
| OPS-MIG-KYB-CASE-VERSION | kyb_case 新增 version 乐观锁列及仓储并发冲突返回（M4） | infra | P1 |  |  |  |  |  |
| OPS-MIG-PROCESSING-ACTIVITY | O30 数据地图 processing_activity 新表迁移与平台只读仓储（M2） | infra | P1 |  |  |  |  |  |
| OPS-NAV-CURRENT-VISIBILITY | 运营台窄屏横向导航只在当前项被裁切时将其显示出来 | fix | P1 | FRZ-09 | I1 |  |  |  |
| OPS-NAV-FIGMA-ALIGN | 运营台导航 Figma O 编号权威对齐、44px 点击区与仅本机 O00 研发验收页（UI-OP-17） | feature | P1 |  | I1 |  |  |  |
| OPS-NOTICE-AUTHORITY-FLOW | 平台运营台：侵权通知与反通知原单关联、监管来函来源范围核验及受限披露商户审计屏蔽工作台（P1） | feature | P1 |  | I2 |  |  |  |
| OPS-O05-O43-DETAILS | 运营台 O05/O27 租户 360 详情页与 O43 商户支持工单详情页 | feature | P1 |  |  |  |  |  |
| OPS-TENANT-OFFBOARD-WORKFLOW | 平台运营台：停用租户五子系统删除联动、法律保全互斥硬拦截与只读数据保留策略专页（P1） | feature | P1 |  | I5 |  |  |  |
| OPS-UI-RETRY-STATE | 运营台错误面板原路重试不再直接判为空态 | fix | P1 | FRZ-09 | I1 |  |  |  |
| OPS-UI-TRISTATE | 补齐平台运营台核心页面外壳与加载/空/出错三态 | feature | P1 | FRZ-09 |  |  |  |  |
| OPS-WALLET-ADJUST-METERING | 平台运营台：钱包人工调账、冲正、补偿额度与每日计量对账工作台（UI-OP-13 / O13·O22·O37·O38） | feature | P1 |  | I1 |  |  |  |
| QUOTE-PAY-AC-CHECKOUT-STATES | 买家付款段：托管跳付离站确认、防诈收款核验三态、水单预览与失败保留附言、外部白名单链接守卫（UI-PAY-02） | feature | P1 |  | E3 |  |  |  |
| QUOTE-PAY-AC-OUTCOME-STATES | 买家结果与链接失效段：7 态结果模板、processing 无障碍轮询不自动跳转、收据 PDF 下载与三失效态隐私防重付守卫（UI-PAY-03） | feature | P1 |  | E3 |  |  |  |
| QUOTE-PAY-AC-QUOTE-STATES | 买家报价段：报价/接受/修订/历史取代/过期与撤回隐私保护/样品单/A4打印多状态模板（UI-PAY-01） | feature | P1 |  | E1 |  |  |  |
| REFERRAL-SPEC | 开放注册与商户推荐返利：规格、ADR-0009 与裁定 R-145 ~ R-153（所有者 2026-12-18 决定） | module | P1 |  | I7 |  |  |  |
| RENDERER-BUYER-RTL-THEME-QA | 买家站多行业模板、阿拉伯语 RTL 镜像排版与主题对比度全链路视觉回归锁测（P1） | feature | P1 |  | C1 |  |  |  |
| SEC-B017-PROD-PROFILE-FAIL-CLOSED | 全入口 NODE_ENV=production 未显式设置 APP_PROFILE 失败关闭启动守卫（B-017 / P1） | fix | P1 |  | J4 |  |  |  |
| SEO-PAGE-META-PERSIST | 商户后台：逐页多语标题与描述服务端持久化、站点级标题模板与未核实声明搜索摘要守卫专页（P1） | feature | P1 |  | C9 |  |  |  |
| SEO-REDIRECT-PERSIST | 站点 301 重定向规则服务端读写持久化、成环双向阻断、失败保稿重试与只读结构化数据规则专页 | feature | P1 |  | C9 |  |  |  |
| SITE-DELIVERY-SCHEDULE-UI | 站点交付 D08 定时发布排期工作台叠加集成至 /site/releases | feature | P1 | LAUNCH-P0-ADMIN-CORE-WIRING、UX-FIX-NAV-CLEANUP-P1P2 | C6 |  |  |  |
| SITE-DOMAIN-TLS-ROLLBACK-PG | 站点自定义域名绑定校验与历史版本一键原子静态路由回滚（P1） | feature | P1 |  | C6 |  |  |  |
| TPL-T01-LIGHTING-8P | 买家站 T01 灯饰 8 页三语内置模板与 DL-12 型号询盘上下文（UI-BY-07a / P1） | feature | P1 |  | C1 |  |  |  |
| TPL-T02-APPLIANCE-8P | 买家站 T02 小家电 8 页三语内置模板与条款预览（UI-BY-07b / P1） | feature | P1 |  | C1 |  |  |  |
| TXDOC-RECEIPT-REFUND-ZHTW | 交易单据扩展：RC- 付款收据、RF- 退款确认单与 en/zh-CN/zh-TW 三语繁简可打印渲染器（P1） | feature | P1 |  | E1 |  |  |  |
| WWW-DRAWER-BREAKPOINT | 官网窄屏导航切到桌面断点时关闭原生抽屉并释放模态 | fix | P1 | FRZ-09 | I7 |  |  |  |
| WWW-FULL-PAGES-SLICE | 平台官网完整多页切片（/features /pricing /rates /cases /templates /help /status） | feature | P1 | FRZ-04 | I7 |  |  |  |
| WWW-HOME-REDESIGN | 官网首页改版：真实买家站截图、免费注册入口、精简顶栏与信任分区（所有者 2026-12-18） | feature | P1 |  | I7 |  |  |  |
| WWW-JOIN-PRECHECK-STATE | 官网开户表单编辑时撤销已过时的本地格式反馈 | fix | P1 | FRZ-09 | I7 |  |  |  |
| WWW-MARKETING-SIGNUP-PLANS-UI | 营销官网 apps/www 套餐对比、透明费率、案例与入驻向导平滑交接闭环（UI-WW-01/02/04 / P1） | feature | P1 |  | I7 |  |  |  |
| WWW-STATUS-404-CODE | 官网未知事件详情真实 HTTP 404 路由边界与组件 Tokens v2 色值变量收口（P1） | fix | P1 |  | I7 |  |  |  |
| WWW-STATUS-INCIDENTS | 官网 /status 公开状态页历史演练/维护公告列表与 /status/incidents/[id] 时间线详情页 | feature | P1 |  | I7 |  |  |  |
| WWW-TEMPLATES-HELP-DETAIL-UI | 官网动态行业模板详情页（/templates/[slug]）与独立帮助指南详情页（/help/[slug]）（UI-WW-04 / P1） | feature | P1 |  | I7 |  |  |  |
| WWW-UI-HERO-FUNNEL | 补齐平台官网 W01 首屏与邀请码开户/登录注册漏斗 | feature | P1 | FRZ-09 |  |  |  |  |
| WWW-W08-ACTION-LEGAL | 官网 W08 签名短链确认页与 F01 法律文档页（apps/www） | feature | P1 | FRZ-09 | I7 |  |  |  |
| WWW-W08-ACTION-ROUTE-RENDER | 修复官网 W08 确认页的 Next.js 服务端渲染边界 | fix | P1 |  | I7 |  |  |  |
| XR-A6-DIGEST-ROUTING-ISOLATION-QA | 独立交叉评审 A6-DIGEST-ROUTING-ISOLATION-QA（实现 codex-dot1 → 评审 gemini-agy4）：同成员双租户静默退订与推送降级汇总隔离 | review | P1 |  | A6 |  |  |  |
| XR-A6-INBOX-MARK-READ | 独立交叉评审 A6-INBOX-MARK-READ | review | P1 |  | A6 |  |  |  |
| XR-A7-OWN-TICKET-LIST-READ-PG | 独立交叉评审 A7-OWN-TICKET-LIST-READ-PG（实现 gemini-agy1 → 评审 gemini-agy6）：GET /api/support/tickets 本人普通工单列表 | review | P1 |  | A7 |  |  |  |
| XR-ADM-AI-CONSENT-AUTHORITATIVE-RECEIPT | 独立交叉评审 ADM-AI-CONSENT-AUTHORITATIVE-RECEIPT（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-AI-CONSENT-MEMBER-PROGRESS-AUTHORITY | 独立交叉评审 ADM-AI-CONSENT-MEMBER-PROGRESS-AUTHORITY（实现 gemini-swarm → 评审 gemini-agy4） | review | P1 |  | I5 |  |  |  |
| XR-ADM-AI-ROUTING-PREFS | 独立交叉评审 ADM-AI-ROUTING-PREFS（PR #1405） | review | P1 |  | H1 |  |  |  |
| XR-ADM-ASSET-UPLOAD-LIVE | 独立交叉评审 ADM-ASSET-UPLOAD-LIVE（PR #1402） | review | P1 |  | B5 |  |  |  |
| XR-ADM-AUDIT-LOG-UI | 独立交叉评审 ADM-AUDIT-LOG-UI（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-AUTOMATION-APPROVALS-UI | 独立交叉评审 ADM-AUTOMATION-APPROVALS-UI（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | G1 |  |  |  |
| XR-ADM-AUTOMATION-GRANTS | 独立交叉评审 ADM-AUTOMATION-GRANTS（PR #1401） | review | P1 |  | H6 |  |  |  |
| XR-ADM-AUTOMATION-KILL-SWITCH | 独立交叉评审 ADM-AUTOMATION-KILL-SWITCH（PR #1409） | review | P1 |  | H6 |  |  |  |
| XR-ADM-AUTOMATION-PAUSE-API | 独立交叉评审 ADM-AUTOMATION-PAUSE-API（实现 gemini-agy2 → 评审 gemini-agy4）：自动化一键暂停读写接口 GET/PUT /api/automation/pause | review | P1 |  | H6 |  |  |  |
| XR-ADM-BUTTON-SM-TOUCH-TARGET | 独立交叉评审 ADM-BUTTON-SM-TOUCH-TARGET（实现 gemini-agy2 → 评审 gemini-agy6）：后台共享按钮与交互控件补齐 >= 44px 触控目标 | review | P1 |  | I3 |  |  |  |
| XR-ADM-COMMAND-PALETTE-WORKBENCH | 独立交叉评审 ADM-COMMAND-PALETTE-WORKBENCH（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | I3 |  |  |  |
| XR-ADM-COST-CAP-DIALOG | 独立交叉评审 ADM-COST-CAP-DIALOG（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-CRM-CONTACTS-LIVE | 独立交叉评审 ADM-CRM-CONTACTS-LIVE（PR #1415） | review | P1 |  | D3 |  |  |  |
| XR-ADM-CRM-IMPORT-PREVIEW | 独立交叉评审 ADM-CRM-IMPORT-PREVIEW（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-DEVICES-PASSKEYS-UI | 独立交叉评审 ADM-DEVICES-PASSKEYS-UI（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | I1 |  |  |  |
| XR-ADM-DIALOGS-EXPORT-SPAM-PRODUCT | 独立交叉评审 ADM-DIALOGS-EXPORT-SPAM-PRODUCT（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-DISPUTE-BANKSLIP | 独立交叉评审 ADM-DISPUTE-BANKSLIP（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-EDITOR-FORM-DESIGNER | 独立交叉评审 ADM-EDITOR-FORM-DESIGNER（PR #1423） | review | P1 |  | C3 |  |  |  |
| XR-ADM-EDITOR-TOKENS-V2 | 独立交叉评审 ADM-EDITOR-TOKENS-V2（实现 gemini-agy2 → 评审 gemini-agy6）：Puck 编辑器覆盖层与画布样式接入 Tokens v2 | review | P1 |  | C3 |  |  |  |
| XR-ADM-FACTS-INTAKE-PARSE | 独立交叉评审 ADM-FACTS-INTAKE-PARSE（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | B2 |  |  |  |
| XR-ADM-FINANCE-RECON-EXPORTS | 独立交叉评审 ADM-FINANCE-RECON-EXPORTS（PR #1425） | review | P1 |  | D4 |  |  |  |
| XR-ADM-HOME-SUMMARY-API | 独立交叉评审 ADM-HOME-SUMMARY-API（实现 gemini-agy2 → 评审 gemini-agy4）：商户首页经营概览汇总接口 GET /api/merchant/home/summary | review | P1 |  | ADM |  |  |  |
| XR-ADM-HOME-SUMMARY-COUNTS | 独立交叉评审 ADM-HOME-SUMMARY-COUNTS（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | I3 |  |  |  |
| XR-ADM-INQ-QUARANTINE-SOURCE-GUARD | 独立交叉评审 ADM-INQ-QUARANTINE-SOURCE-GUARD | review | P1 |  | D2 |  |  |  |
| XR-ADM-INQ-RULES | 独立交叉评审 ADM-INQ-RULES（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-KYB-CASE-SCREENS | 独立交叉评审 ADM-KYB-CASE-SCREENS（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-LOGIN-LIMITED-TIMEOUT | 独立交叉评审 ADM-LOGIN-LIMITED-TIMEOUT（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-MEMBER-OFFBOARD-UI | 独立交叉评审 ADM-MEMBER-OFFBOARD-UI（PR #1403） | review | P1 |  | A2 |  |  |  |
| XR-ADM-MEMBERS-INVITE-UI | 独立交叉评审 ADM-MEMBERS-INVITE-UI（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-MOBILE-ANALYTICS-WIRE | 独立交叉评审 ADM-MOBILE-ANALYTICS-WIRE（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-MOBILE-LISTS-WIRE | 独立交叉评审 ADM-MOBILE-LISTS-WIRE（实现 gemini-agy2 → 评审 gemini-agy4）：商户移动端客户/产品/素材三列网格接真、原生客户交接弹窗与到期跟进工作台 | review | P1 |  | ADM |  |  |  |
| XR-ADM-MOBILE-SHEETS-ONBOARDING-WIRE | 独立交叉评审 ADM-MOBILE-SHEETS-ONBOARDING-WIRE（实现 gemini-agy2 → 评审 gemini-agy4）：手机 /content 入口、OG08/OG09 弹层挂载与向导真库贯通 | review | P1 |  | ADM |  |  |  |
| XR-ADM-MODEL-CONSENT-UI | 独立交叉评审 ADM-MODEL-CONSENT-UI（PR #1400） | review | P1 |  | H1 |  |  |  |
| XR-ADM-MODEL-ROUTING-TASK-EDIT-UI | 独立交叉评审 ADM-MODEL-ROUTING-TASK-EDIT-UI（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-NOTIFY-PREFS-MOBILE | 独立交叉评审 ADM-NOTIFY-PREFS-MOBILE（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-NOTIFY-PREFS-PUT-API | 独立交叉评审 ADM-NOTIFY-PREFS-PUT-API（实现 gemini-agy1 → 评审 gemini-agy6）：PUT /api/notifications/preferences/[eventType] | review | P1 |  | A6 |  |  |  |
| XR-ADM-ONBOARDING-FACT-SWIPE | 独立交叉评审 ADM-ONBOARDING-FACT-SWIPE（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-ONBOARDING-FIRST-FUND | 独立交叉评审 ADM-ONBOARDING-FIRST-FUND（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-ONBOARDING-PREFLIGHT-DONE | 独立交叉评审 ADM-ONBOARDING-PREFLIGHT-DONE（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-ONBOARDING-RESUME-IMPORT | 独立交叉评审 ADM-ONBOARDING-RESUME-IMPORT（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-ONBOARDING-STYLE-PREVIEW | 独立交叉评审 ADM-ONBOARDING-STYLE-PREVIEW（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-ORG-SWITCH-MENU | 独立交叉评审 ADM-ORG-SWITCH-MENU（PR #1387） | review | P1 |  | A2 |  |  |  |
| XR-ADM-OWNERSHIP-SUPPORT-GRANT | 独立交叉评审 ADM-OWNERSHIP-SUPPORT-GRANT（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-PAYMENT-REFUND-DIALOGS | 独立交叉评审 ADM-PAYMENT-REFUND-DIALOGS（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-PAYMENT-REQUEST-DETAIL | 独立交叉评审 ADM-PAYMENT-REQUEST-DETAIL（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-PRIVACY-DSAR-UI | 独立交叉评审 ADM-PRIVACY-DSAR-UI（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-PRODUCT-CONTENT-STATES | 独立交叉评审 ADM-PRODUCT-CONTENT-STATES（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | B2 |  |  |  |
| XR-ADM-PSP-ONBOARDING | 独立交叉评审 ADM-PSP-ONBOARDING（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-RECON-REFUNDS | 独立交叉评审 ADM-RECON-REFUNDS（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-RECONCILE-REFUND-DISPUTE | 独立交叉评审 ADM-RECONCILE-REFUND-DISPUTE（PR #1419） | review | P1 |  | E3 |  |  |  |
| XR-ADM-ROLES-DEVICES-UI | 独立交叉评审 ADM-ROLES-DEVICES-UI（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-SELF-DIAGNOSTICS-UI | 独立交叉评审 ADM-SELF-DIAGNOSTICS-UI（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | A7 |  |  |  |
| XR-ADM-SEO-META-REDIRECT-API | 独立交叉评审 ADM-SEO-META-REDIRECT-API（实现 gemini-agy2 → 评审 gemini-agy4）：逐页 SEO 元数据与站内 301 重定向接口 | review | P1 |  | ADM |  |  |  |
| XR-ADM-SEO-PAGE-META | 独立交叉评审 ADM-SEO-PAGE-META（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-SEO-REDIRECTS | 独立交叉评审 ADM-SEO-REDIRECTS（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-SETTINGS-MEMBERS-AUDIT | 独立交叉评审 ADM-SETTINGS-MEMBERS-AUDIT（PR #1422） | review | P1 |  | A1 |  |  |  |
| XR-ADM-SETTINGS-PROFILE-SAVE | 独立交叉评审 ADM-SETTINGS-PROFILE-SAVE（PR #1404） | review | P1 |  | B3 |  |  |  |
| XR-ADM-SETTINGS-SECURITY | 独立交叉评审 ADM-SETTINGS-SECURITY（PR #1424） | review | P1 |  | A1 |  |  |  |
| XR-ADM-SHARE-PREVIEW-WEEKLY | 独立交叉评审 ADM-SHARE-PREVIEW-WEEKLY（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | C1 |  |  |  |
| XR-ADM-SITE-PAGES-LIVE | 独立交叉评审 ADM-SITE-PAGES-LIVE（PR #1397） | review | P1 |  | C3 |  |  |  |
| XR-ADM-SITE-TEMPLATE-CENTER | 独立交叉评审 ADM-SITE-TEMPLATE-CENTER（PR #1426） | review | P1 |  | C1 |  |  |  |
| XR-ADM-TEAM-ROLES-INVITE | 独立交叉评审 ADM-TEAM-ROLES-INVITE（PR #1390） | review | P1 |  | A2 |  |  |  |
| XR-ADM-UI-MOUNT-CLOSEOUT | 独立交叉评审 ADM-UI-MOUNT-CLOSEOUT（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-WALLET-BILLING-INVOICES-UI | 独立交叉评审 ADM-WALLET-BILLING-INVOICES-UI（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | A5 |  |  |  |
| XR-ADM-WALLET-BUDGET-INVOICE | 独立交叉评审 ADM-WALLET-BUDGET-INVOICE（PR #1381） | review | P1 |  | A5 |  |  |  |
| XR-ADM-WALLET-BUDGET-OVERRUN-UI | 独立交叉评审 ADM-WALLET-BUDGET-OVERRUN-UI（PR #1406） | review | P1 |  | A5 |  |  |  |
| XR-ADM-WALLET-LIVE | 独立交叉评审 ADM-WALLET-LIVE（PR #1418） | review | P1 |  | A5 |  |  |  |
| XR-ADM-WALLET-REFUND-DISPUTE | 独立交叉评审 ADM-WALLET-REFUND-DISPUTE（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-WALLET-REFUND-INVOICE-API | 独立交叉评审 ADM-WALLET-REFUND-INVOICE-API | review | P1 |  | A5 |  |  |  |
| XR-ADM-WALLET-REFUND-INVOICE-UI | 独立交叉评审 ADM-WALLET-REFUND-INVOICE-UI（PR #1407） | review | P1 |  | A5 |  |  |  |
| XR-ADM-WALLET-TOPUP | 独立交叉评审 ADM-WALLET-TOPUP（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | ADM |  |  |  |
| XR-ADM-WALLET-TRANSFER-SLIP-UI | 独立交叉评审 ADM-WALLET-TRANSFER-SLIP-UI（PR #1416） | review | P1 |  | A5 |  |  |  |
| XR-B2-FACT-RISK-READ | 独立交叉评审 B2-FACT-RISK-READ | review | P1 |  | B2 |  |  |  |
| XR-B3-BRAND-LOGO-ASSET-KIND-PG | 独立交叉评审 B3-BRAND-LOGO-ASSET-KIND-PG | review | P1 |  | B3 |  |  |  |
| XR-B3-BRAND-VOICE-PG | 独立交叉评审 B3-BRAND-VOICE-PG | review | P1 |  | B3 |  |  |  |
| XR-B3-COMPANY-PORTS-PG | 独立交叉评审 B3-COMPANY-PORTS-PG | review | P1 |  | B3 |  |  |  |
| XR-B3-COMPANY-SAMPLE-POLICY-PG | 独立交叉评审 B3-COMPANY-SAMPLE-POLICY-PG | review | P1 |  | B3 |  |  |  |
| XR-B3-COMPANY-WARRANTY-AFTER-SALES-PG | 独立交叉评审 B3-COMPANY-WARRANTY-AFTER-SALES-PG | review | P1 |  | B3 |  |  |  |
| XR-B3-CONTACTS-PG | 独立交叉评审 B3-CONTACTS-PG | review | P1 |  | B3 |  |  |  |
| XR-B7-DNT-LOOKUP | 独立交叉评审 B7-DNT-LOOKUP | review | P1 |  | B7 |  |  |  |
| XR-B7-GLOSSARY-RPC-VALIDATION | 独立交叉评审 B7-GLOSSARY-RPC-VALIDATION | review | P1 |  | B7 |  |  |  |
| XR-B7-GLOSSARY-TARGET-LOCALE-CASE | 独立交叉评审 B7-GLOSSARY-TARGET-LOCALE-CASE | review | P1 |  | B7 |  |  |  |
| XR-B7-TM-EXACT | 独立交叉评审 B7-TM-EXACT | review | P1 |  | B7 |  |  |  |
| XR-B7-TM-PAIR-RECONFIRM | 独立交叉评审 B7-TM-PAIR-RECONFIRM | review | P1 |  | B7 |  |  |  |
| XR-BUYER-BASKET-FLOW-STATES | 独立交叉评审 BUYER-BASKET-FLOW-STATES（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | C5 |  |  |  |
| XR-BUYER-COOKIE-CONSENT-PANEL | 独立交叉评审 BUYER-COOKIE-CONSENT-PANEL（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | I5 |  |  |  |
| XR-BUYER-PAGES-REAL-DATA | 独立交叉评审 BUYER-PAGES-REAL-DATA（PR #1414） | review | P1 |  | C2 |  |  |  |
| XR-BUYER-ZH-DEMO-WORDING | 独立交叉评审 BUYER-ZH-DEMO-WORDING（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | BUYER |  |  |  |
| XR-C5-BUYER-LOCALE-RETURN | 独立交叉评审 C5-BUYER-LOCALE-RETURN（实现 gemini-agy1 → 评审 gemini-agy4）：买家模板语言切换器回切同页默认语种 | review | P1 |  | C5 |  |  |  |
| XR-C5-HREFLANG-INDEXABLE-SIBLINGS | 独立交叉评审 C5-HREFLANG-INDEXABLE-SIBLINGS | review | P1 |  | C5 |  |  |  |
| XR-C6-FACT-QA-LOCATION-PG | 独立交叉评审 C6-FACT-QA-LOCATION-PG | review | P1 |  | C6 |  |  |  |
| XR-C6-PRODUCT-MAIN-PHOTO | 独立交叉评审 C6-PRODUCT-MAIN-PHOTO（实现 gemini-swarm → 评审 gemini-agy4） | review | P1 |  | C6 |  |  |  |
| XR-C7-CATEGORY-MATCH | 独立交叉评审 C7-CATEGORY-MATCH | review | P1 |  | C7 |  |  |  |
| XR-C7-DOWNLOAD-FILE | 独立交叉评审 C7-DOWNLOAD-FILE（实现 gemini-agy1 → 评审 gemini-agy3） | review | P1 |  | C7 |  |  |  |
| XR-C7-PRODUCT-GRID | 独立交叉评审 C7-PRODUCT-GRID | review | P1 |  | C7 |  |  |  |
| XR-C7-PRODUCT-SPEC | 独立交叉评审 C7-PRODUCT-SPEC（实现 gemini-agy1 → 评审 gemini-agy4）：按商品绑定规格表展示已确认公开参数与增量失效 | review | P1 |  | C7 |  |  |  |
| XR-C7-SEARCH-CERTIFICATE-WALL | 独立交叉评审 C7-SEARCH-CERTIFICATE-WALL | review | P1 |  | C7 |  |  |  |
| XR-C7-SEARCH-EXCERPT-UNICODE | 独立交叉评审 C7-SEARCH-EXCERPT-UNICODE | review | P1 |  | C7 |  |  |  |
| XR-C7-SEARCH-PRICING-CASE-TEXT | 独立交叉评审 C7-SEARCH-PRICING-CASE-TEXT | review | P1 |  | C7 |  |  |  |
| XR-C7-SEARCH-PRODUCT-TABLE-TEXT | 独立交叉评审 C7-SEARCH-PRODUCT-TABLE-TEXT | review | P1 |  | C7 |  |  |  |
| XR-C7-SEARCH-VARIANT-LABELS | 独立交叉评审 C7-SEARCH-VARIANT-LABELS | review | P1 |  | C7 |  |  |  |
| XR-C7-VIDEO-ENTRY | 独立交叉评审 C7-VIDEO-ENTRY | review | P1 |  | C7 |  |  |  |
| XR-CT-NEW-SKU-BATCH-GATE | 独立交叉评审 CT-NEW-SKU-BATCH-GATE（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | CT |  |  |  |
| XR-CT-VARIANT-PRICE-VALIDITY | 独立交叉评审 CT-VARIANT-PRICE-VALIDITY（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | CT |  |  |  |
| XR-D1-PLAIN-FORM-RECEIPT-UI | 独立交叉评审 D1-PLAIN-FORM-RECEIPT-UI | review | P1 |  | D1 |  |  |  |
| XR-D1-PUBLIC-INQUIRY-TARGET-READ-PG | 独立交叉评审 D1-PUBLIC-INQUIRY-TARGET-READ-PG（实现 gemini-swarm → 评审 gemini-agy6）：公开询盘已发布站点归属与 LIVE 版本只读校验 | review | P1 |  | D1 |  |  |  |
| XR-D1-QUOTE-ATTRIBUTION-REPLAY-QA | 独立交叉评审 D1-QUOTE-ATTRIBUTION-REPLAY-QA（实现 codex-dot1 → 评审 gemini-agy4）：单品询价重放保留首次数量与来源 | review | P1 |  | D1 |  |  |  |
| XR-D1-QUOTE-SCOPE-MERGE-QA | 独立交叉评审 D1-QUOTE-SCOPE-MERGE-QA（实现 codex-dot1 → 评审 gemini-agy4）：补充询价合并成多款后移除单款数量标量 | review | P1 |  | D1 |  |  |  |
| XR-D1-SKU-QUANTITY-CRM | 独立交叉评审 D1-SKU-QUANTITY-CRM | review | P1 |  | D1 |  |  |  |
| XR-D1-SOURCE-FIELDS-CRM | 独立交叉评审 D1-SOURCE-FIELDS-CRM | review | P1 |  | D1 |  |  |  |
| XR-D2-ASSIGNED-INBOX-COUNTRY-PG | 独立交叉评审 D2-ASSIGNED-INBOX-COUNTRY-PG | review | P1 |  | D2 |  |  |  |
| XR-D2-ASSIGNED-INBOX-STATUS-PG | 独立交叉评审 D2-ASSIGNED-INBOX-STATUS-PG | review | P1 |  | D2 |  |  |  |
| XR-D2-AUTO-ASSIGN-SQL | 独立交叉评审 D2-AUTO-ASSIGN-SQL | review | P1 |  | D2 |  |  |  |
| XR-D2-MEMBER-INBOX-ASSIGNED-CURSOR-PG | 独立交叉评审 D2-MEMBER-INBOX-ASSIGNED-CURSOR-PG | review | P1 |  | D2 |  |  |  |
| XR-D2-MEMBER-INBOX-PG | 独立交叉评审 D2-MEMBER-INBOX-PG | review | P1 |  | D2 |  |  |  |
| XR-D2-MEMBER-INQUIRY-TIMELINE-PG | 独立交叉评审 D2-MEMBER-INQUIRY-TIMELINE-PG | review | P1 |  | D2 |  |  |  |
| XR-D2-OWN-INQUIRY-ITEMS-PG | 独立交叉评审 D2-OWN-INQUIRY-ITEMS-PG | review | P1 |  | D2 |  |  |  |
| XR-D2-OWN-INQUIRY-MESSAGE-PG | 独立交叉评审 D2-OWN-INQUIRY-MESSAGE-PG | review | P1 |  | D2 |  |  |  |
| XR-D2-OWN-INQUIRY-NOTES-PG | 独立交叉评审 D2-OWN-INQUIRY-NOTES-PG | review | P1 |  | D2 |  |  |  |
| XR-D2-OWN-INQUIRY-TAGS-PG | 独立交叉评审 D2-OWN-INQUIRY-TAGS-PG | review | P1 |  | D2 |  |  |  |
| XR-D2-RETENTION-PREVIEW | 独立交叉评审 D2-RETENTION-PREVIEW | review | P1 |  | D2 |  |  |  |
| XR-D3-BILINGUAL-ATTACHMENT-RECHECK | 独立交叉评审 D3-BILINGUAL-ATTACHMENT-RECHECK | review | P1 |  | D3 |  |  |  |
| XR-D3-BILINGUAL-FACT-LOCALE | 独立交叉评审 D3-BILINGUAL-FACT-LOCALE | review | P1 |  | D3 |  |  |  |
| XR-D3-BILINGUAL-TRADITIONAL-ZH | 独立交叉评审 D3-BILINGUAL-TRADITIONAL-ZH | review | P1 |  | D3 |  |  |  |
| XR-D3-DAY14-FOLLOWUP | 独立交叉评审 D3-DAY14-FOLLOWUP | review | P1 |  | D3 |  |  |  |
| XR-D3-DRAFT-COMMERCIAL-PENDING | 独立交叉评审 D3-DRAFT-COMMERCIAL-PENDING | review | P1 |  | D3 |  |  |  |
| XR-D3-OWN-MANUAL-DRAFT-CONTEXT-PG | 独立交叉评审 D3-OWN-MANUAL-DRAFT-CONTEXT-PG | review | P1 |  | D3 |  |  |  |
| XR-D3-OWN-MANUAL-DRAFT-DISCARD-PG | 独立交叉评审 D3-OWN-MANUAL-DRAFT-DISCARD-PG | review | P1 |  | D3 |  |  |  |
| XR-D3-OWN-MANUAL-DRAFT-READ-PG | 独立交叉评审 D3-OWN-MANUAL-DRAFT-READ-PG | review | P1 |  | D3 |  |  |  |
| XR-D3-OWN-MANUAL-DRAFT-RESUME-PG | 独立交叉评审 D3-OWN-MANUAL-DRAFT-RESUME-PG | review | P1 |  | D3 |  |  |  |
| XR-D3-OWN-MANUAL-DRAFT-SAVE-PG | 独立交叉评审 D3-OWN-MANUAL-DRAFT-SAVE-PG | review | P1 |  | D3 |  |  |  |
| XR-D3-OWN-REPLY-DELIVERY-PG | 独立交叉评审 D3-OWN-REPLY-DELIVERY-PG | review | P1 |  | D3 |  |  |  |
| XR-D3-REPLY-TEMPLATE-CONTENT-PG | 独立交叉评审 D3-REPLY-TEMPLATE-CONTENT-PG | review | P1 |  | D3 |  |  |  |
| XR-D3-REPLY-TEMPLATE-CREATE-PG | 独立交叉评审 D3-REPLY-TEMPLATE-CREATE-PG | review | P1 |  | D3 |  |  |  |
| XR-D3-REPLY-TEMPLATE-RENAME-PG | 独立交叉评审 D3-REPLY-TEMPLATE-RENAME-PG | review | P1 |  | D3 |  |  |  |
| XR-D4-BASELINE-CURSOR-HANDOFF-QA | 独立交叉评审 D4-BASELINE-CURSOR-HANDOFF-QA（实现 codex-dot1 → 评审 gemini-agy4）：商机编辑基线游标改派、降权与跨租户隔离验收 | review | P1 |  | D4 |  |  |  |
| XR-D4-CONTACT-INQUIRY-HISTORY-CURSOR-PG | 独立交叉评审 D4-CONTACT-INQUIRY-HISTORY-CURSOR-PG | review | P1 |  | D4 |  |  |  |
| XR-D4-CONTACT-INQUIRY-HISTORY-PG | 独立交叉评审 D4-CONTACT-INQUIRY-HISTORY-PG | review | P1 |  | D4 |  |  |  |
| XR-D4-DEAL-BASELINE-CALENDAR-DAY | 独立交叉评审 D4-DEAL-BASELINE-CALENDAR-DAY | review | P1 |  | D4 |  |  |  |
| XR-D4-HISTORY-SPAM-REFILL-QA | 独立交叉评审 D4-HISTORY-SPAM-REFILL-QA（实现 codex-dot1 → 评审 gemini-agy4）：联系人历史标垃圾后补位与锚点退役验收 | review | P1 |  | D4 |  |  |  |
| XR-D4-OWN-DEAL-EDIT-BASELINES-PG | 独立交叉评审 D4-OWN-DEAL-EDIT-BASELINES-PG | review | P1 |  | D4 |  |  |  |
| XR-D4-OWN-DEAL-FOLLOWUP-DUE-PG | 独立交叉评审 D4-OWN-DEAL-FOLLOWUP-DUE-PG | review | P1 |  | D4 |  |  |  |
| XR-D4-OWN-DEAL-STAGE-PG | 独立交叉评审 D4-OWN-DEAL-STAGE-PG | review | P1 |  | D4 |  |  |  |
| XR-D5-CHAT-EN-HOW-MUCH | 独立交叉评审 D5-CHAT-EN-HOW-MUCH | review | P1 |  | D5 |  |  |  |
| XR-D5-CHAT-EN-LEAD-VARIANTS | 独立交叉评审 D5-CHAT-EN-LEAD-VARIANTS | review | P1 |  | D5 |  |  |  |
| XR-D5-CHAT-FACT-TOKEN-BOUNDARIES | 独立交叉评审 D5-CHAT-FACT-TOKEN-BOUNDARIES | review | P1 |  | D5 |  |  |  |
| XR-D5-CHAT-INCREMENTAL | 独立交叉评审 D5-CHAT-INCREMENTAL | review | P1 |  | D5 |  |  |  |
| XR-D5-CHAT-WIDGET-LEAD-BRIDGE | 独立交叉评审 D5-CHAT-WIDGET-LEAD-BRIDGE（实现 gemini-agy1 → 评审 gemini-agy3） | review | P1 |  | D5 |  |  |  |
| XR-D5-CHAT-ZH-CN-LEAD-BOUNDARIES | 独立交叉评审 D5-CHAT-ZH-CN-LEAD-BOUNDARIES | review | P1 |  | D5 |  |  |  |
| XR-D5-CHAT-ZH-TW-LEAD-CAPTURE | 独立交叉评审 D5-CHAT-ZH-TW-LEAD-CAPTURE | review | P1 |  | D5 |  |  |  |
| XR-DEPLOY-ACCESS-GATE-PAGE | 独立交叉评审 DEPLOY-ACCESS-GATE-PAGE | review | P1 |  | J4 |  |  |  |
| XR-DS-DESIGN-TOKENS-PKG | 独立交叉评审 DS-DESIGN-TOKENS-PKG（实现 gemini-agy2 → 评审 gemini-agy6）：新建 @platform/design-tokens 统一三端设计令牌 | review | P1 |  | I3 |  |  |  |
| XR-DSN-AUTO | 独立交叉评审 DSN-AUTO（实现 gemini-agy2 → 评审 gemini-agy6）：自动化配方库、三栏授权画布与 390px 三语询盘预览 | review | P1 |  | H6 |  |  |  |
| XR-E1-OWN-INQUIRY-QUOTE-DRAFT-READ-PG | 独立交叉评审 E1-OWN-INQUIRY-QUOTE-DRAFT-READ-PG | review | P1 |  | E1 |  |  |  |
| XR-E1-PROFORMA-EMPTY-LINES | 独立交叉评审 E1-PROFORMA-EMPTY-LINES | review | P1 |  | E1 |  |  |  |
| XR-E1-PROFORMA-EXPIRY-BOUNDARY | 独立交叉评审 E1-PROFORMA-EXPIRY-BOUNDARY | review | P1 |  | E1 |  |  |  |
| XR-E1-PROFORMA-TAX-LOCALE | 独立交叉评审 E1-PROFORMA-TAX-LOCALE | review | P1 |  | E1 |  |  |  |
| XR-E1-PROFORMA-TOTAL-CONSISTENCY | 独立交叉评审 E1-PROFORMA-TOTAL-CONSISTENCY | review | P1 |  | E1 |  |  |  |
| XR-E1-QUOTE-APPROVAL-EXPIRY-BOUNDARY | 独立交叉评审 E1-QUOTE-APPROVAL-EXPIRY-BOUNDARY | review | P1 |  | E1 |  |  |  |
| XR-ENG-21 | 交叉评审 ENG-21（实现分支 claude/project-thread-d2peea） | review | P1 | ENG-21 |  |  |  |  |
| XR-ENG-CLAIMS-GIT-CONNECTOR | 独立交叉评审 ENG-CLAIMS-GIT-CONNECTOR | review | P1 |  | J2 |  |  |  |
| XR-ENG-CLAIMS-GIT-V2 | 独立交叉评审 ENG-CLAIMS-GIT-V2 | review | P1 |  | J2 |  |  |  |
| XR-ENG-CLAIMS-GIT-V2-POLICY | 独立交叉评审 ENG-CLAIMS-GIT-V2-POLICY | review | P1 |  | J2 |  |  |  |
| XR-ENG-CONNECTOR-INBOX-DOCS | 独立交叉评审 ENG-CONNECTOR-INBOX-DOCS（实现 gemini-agy6 → 评审 gemini-agy4）：统一连接器与根工位分片及自动合并说明 | review | P1 |  | ENG |  |  |  |
| XR-FIX-C3-PUCK | 交叉评审 FIX-C3-PUCK：插槽必需区块递归收集、textOrFact 实例级 resolveFields、inlineAssets 样式转义与简易模式受控同步 | feature | P1 |  | C3 |  |  |  |
| XR-FIX-FRZ-07 | 交叉评审 FIX-FRZ-07：FRZ-07 六条中级发现加固、原始证据防伪造门禁与云主机 9/9 实测 | feature | P1 |  |  |  |  |  |
| XR-FIX-IMG-CVE | 交叉评审 FIX-IMG-CVE：9 个自托管开源系统满 14 天最新 @sha256 镜像摘要升级与实测验证 | feature | P1 |  |  |  |  |  |
| XR-FIX-M-I6-C-R2 | 交叉评审 FIX-M-I6-C-R2：PDF 预测器预算前置/残行/%吞噬/DecodeParms/Fl 与 fetchPublicUrlPinned IPv6 规范化修复 | feature | P1 |  |  |  |  |  |
| XR-FIX-M-J4 | 交叉评审 FIX-M-J4（修复 claude、原实现 gemini → 评审须为 codex） | review | P1 | FIX-M-J4 |  |  |  |  |
| XR-H1-POLICY-ROUTE-KEY | 独立交叉评审 H1-POLICY-ROUTE-KEY | review | P1 |  | H1 |  |  |  |
| XR-INQ-NOTIFICATION-RECOVERY-MOUNT | 独立交叉评审 INQ-NOTIFICATION-RECOVERY-MOUNT（PR #1421） | review | P1 |  | D2 |  |  |  |
| XR-J4-ADMIN-STAGED-ARTIFACT-BUILD | 独立交叉评审 J4-ADMIN-STAGED-ARTIFACT-BUILD | review | P1 |  | J4 |  |  |  |
| XR-OPS-AUTOMATION-PAUSE-RESUME | 独立交叉评审 OPS-AUTOMATION-PAUSE-RESUME（PR #1396） | review | P1 |  | I1 |  |  |  |
| XR-OPS-CHARGEBACK-CASE | 独立交叉评审 OPS-CHARGEBACK-CASE（PR #1411） | review | P1 |  | E4 |  |  |  |
| XR-OPS-COMPLIANCE-REGISTRY | 独立交叉评审 OPS-COMPLIANCE-REGISTRY（PR #1410） | review | P1 |  | I5 |  |  |  |
| XR-OPS-DISPUTE-EVIDENCE-PG | 独立交叉评审 OPS-DISPUTE-EVIDENCE-PG（实现 gemini-agy4 → 评审 gemini-agy6）：O32 拒付证据清单 PG 仓储 | review | P1 |  | I1 |  |  |  |
| XR-OPS-DSAR-CASE-WORKFLOW | 独立交叉评审 OPS-DSAR-CASE-WORKFLOW（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | I5 |  |  |  |
| XR-OPS-ENFORCEMENT-ACTIONS | 独立交叉评审 OPS-ENFORCEMENT-ACTIONS（PR #1382） | review | P1 |  | I2 |  |  |  |
| XR-OPS-KYB-PROCESSING-API-WIRE | 独立交叉评审 OPS-KYB-PROCESSING-API-WIRE（实现 gemini-swarm → 评审 gemini-agy6） | review | P1 |  | I1 |  |  |  |
| XR-OPS-KYB-REVIEW-VERSIONED | 独立交叉评审 OPS-KYB-REVIEW-VERSIONED（PR #1380） | review | P1 |  | I1 |  |  |  |
| XR-OPS-MIG-KYB-CASE-VERSION | 独立交叉评审 OPS-MIG-KYB-CASE-VERSION（实现 gemini-agy4 → 评审 gemini-agy6）：1016 kyb_case.version 乐观锁迁移与 PG 仓储 | review | P1 |  | I1 |  |  |  |
| XR-OPS-MIG-PROCESSING-ACTIVITY | 独立交叉评审 OPS-MIG-PROCESSING-ACTIVITY（实现 gemini-agy4 → 评审 gemini-agy6）：1017 O30 数据地图只追加表迁移与 O46.MAP 仓储 | review | P1 |  | I5 |  |  |  |
| XR-OPS-NOTICE-AUTHORITY-FLOW | 独立交叉评审 OPS-NOTICE-AUTHORITY-FLOW（PR #1412） | review | P1 |  | I2 |  |  |  |
| XR-OPS-TENANT-OFFBOARD-WORKFLOW | 独立交叉评审 OPS-TENANT-OFFBOARD-WORKFLOW（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | I5 |  |  |  |
| XR-OPS-WALLET-ADJUST-METERING | 独立交叉评审 OPS-WALLET-ADJUST-METERING（PR #1379） | review | P1 |  | I1 |  |  |  |
| XR-QUOTE-PAY-AC-AFTER-STATES | 独立交叉评审 QUOTE-PAY-AC-AFTER-STATES（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | C7 |  |  |  |
| XR-QUOTE-PAY-AC-OUTCOME-STATES | 独立交叉评审 QUOTE-PAY-AC-OUTCOME-STATES（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | C7 |  |  |  |
| XR-REFERRAL-ADMIN-UI | 独立交叉评审 REFERRAL-ADMIN-UI | review | P1 |  | I7 |  |  |  |
| XR-REFERRAL-DB | 独立交叉评审 REFERRAL-DB | review | P1 |  | I7 |  |  |  |
| XR-REFERRAL-OPS-CONFIG | 独立交叉评审 REFERRAL-OPS-CONFIG | review | P1 |  | A5 |  |  |  |
| XR-REFERRAL-SIGNUP-OPEN | 独立交叉评审 REFERRAL-SIGNUP-OPEN（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | A1 |  |  |  |
| XR-SEC-CSP-HEADERS | 独立交叉评审 SEC-CSP-HEADERS | review | P1 |  | I2 |  |  |  |
| XR-SEO-PAGE-META-PERSIST | 独立交叉评审 SEO-PAGE-META-PERSIST（PR #1420） | review | P1 |  | C9 |  |  |  |
| XR-SEO-REDIRECT-PERSIST | 独立交叉评审 SEO-REDIRECT-PERSIST（PR #1417） | review | P1 |  | C9 |  |  |  |
| XR-TPL-T01-LIGHTING-8P | 独立交叉评审 TPL-T01-LIGHTING-8P（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | TPL |  |  |  |
| XR-TPL-T02-APPLIANCE-8P | 独立交叉评审 TPL-T02-APPLIANCE-8P（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 |  | TPL |  |  |  |
| XR-TXDOC-RECEIPT-REFUND-ZHTW | 独立交叉评审 TXDOC-RECEIPT-REFUND-ZHTW（PR #1413） | review | P1 |  | E1 |  |  |  |
| XR-WWW-HOME-REDESIGN | 独立交叉评审 WWW-HOME-REDESIGN（实现 gemini-agy3 → 评审 gemini-agy4） | review | P1 |  | I7 |  |  |  |
| XR-WWW-JOIN-OPEN-SIGNUP | 独立交叉评审 WWW-JOIN-OPEN-SIGNUP（实现 gemini-referral → 评审 gemini-agy4） | review | P1 |  | I7 |  |  |  |
| A11Y-EDITOR-BUYER-H1 | 补齐买家站联系/隐私/条款/404 语义 H1 及贸易术语缺失企业档案引导 CTA | feature | P2 |  |  |  |  |  |
| A2-MEMBER-TENANT-STATE-PG | A2：在已认证的成员事务内只读核对当前租户生命周期 | feature | P2 | FRZ-03、FRZ-04、PKG-18 | A2 |  |  |  |
| A3-CHURN-LATE-WINDOW-DEDUPE | A3-12 首次评估已到 72 小时的向导提醒去重 | fix | P2 | PKG-03、PKG-04、PKG-09、PKG-13、PKG-19 | A3 |  |  |  |
| A3-ONBOARDING-START-RESUME | 商户开通向导的数据库开始与续读（PR #160 补登） | feature | P2 |  | A3 |  |  |  |
| A3-READINESS-CONTACT-VALUE | 开通向导只将已填写的联系方式计入最低资料（PR #272 补登） | feature | P2 |  | A3 |  |  |  |
| A4-KYB-CASE-STATUS-READ | 企业所有者验证进度查询（PR #195 补登） | feature | P2 |  | A4 |  |  |  |
| A4-KYB-COUNTRY-CODE-SHAPE | A4-05 企业验证提交前统一核对注册国、受益人国籍与常住地的国家代码格式 | fix | P2 | FRZ-05、PKG-03、PKG-04 | A4 |  |  |  |
| A4-KYB-RETENTION-CALENDAR-DATE | A4-11 企业验证提交前拒绝证明文件保留截止的不存在日期 | fix | P2 | FRZ-05、PKG-03、PKG-04 | A4 |  |  |  |
| A4-KYB-UBO-EXACT-TOTAL | A4-05 企业验证按十进制精确核对最终受益人持股总额 | fix | P2 | FRZ-05、PKG-03、PKG-04 | A4 |  |  |  |
| A6-13 | 持久化 Telegram 渠道绑定，换绑后重新验证（PR #175 补登） | feature | P2 |  | A6 |  |  |  |
| A6-ALL-FAILED-COUNT-PG | 按租户只读统计全部渠道均失败的通知（PR #303 补登） | feature | P2 |  | A6 |  |  |  |
| A6-CHANNEL-CHAIN-UNIQUE | 单次通知不重复尝试同一渠道（PR #225 补登） | feature | P2 |  | A6 |  |  |  |
| A6-COALESCE-WINDOW-BOUNDARY | 通知摘要仅合并同一时间窗内的通知 | feature | P2 |  | A6 |  |  |  |
| A6-D1-MERCHANT-NOTIFICATION-RECEIPT | 确认询盘通知成功与计费语义（PR #236 补登） | feature | P2 |  | A6 |  |  |  |
| A6-DELIVERY-STATUS-PG | 读取本人通知的分渠道送达状态（PR #135 补登） | feature | P2 |  | A6 |  |  |  |
| A6-DND-MINUTE-DISPATCH | 通知派送按收件人本地分钟执行免打扰（PR #311 补登） | feature | P2 |  | A6 |  |  |  |
| A6-EFFECTIVE-PREF-PG | 读取商户生效通知偏好（PostgreSQL） | feature | P2 |  | A6 |  |  |  |
| A6-EFFECTIVE-PREF-READ-API | 商户按事件读取本人有效通知偏好（PR #270 补登） | feature | P2 |  | A6 |  |  |  |
| A6-FAILED-COUNT-ACCEPT-DOT5 | 锁定 A6 全渠道失败计数的独立验收 | fix | P2 |  | A6 |  |  |  |
| A6-INBOX-MARK-READ | 记录成员首次阅读通知（PR #152 补登） | feature | P2 |  | A6 |  |  |  |
| A6-INBOX-READ | 商户站内通知的持久化只读接口（PR #120 补登） | feature | P2 |  | A6 |  |  |  |
| A6-INBOX-UNREAD-INDICATOR | 判断当前成员是否有未读站内通知（PR #253 补登） | feature | P2 |  | A6 |  |  |  |
| A6-INQUIRY-ESCALATION-READ-PG | 商户读取本租户生效的询盘未读提醒和未处理升级分钟数 | feature | P2 | A6-INQUIRY-ESCALATION-THRESHOLDS-PG | A6 |  |  |  |
| A6-MEMBER-BINDING-STATUS-READ-PG | 商户本人只读列出已绑定的通知渠道及验证记录状态 | feature | P2 |  | A6 |  |  |  |
| A6-MEMBER-QUIET-HOURS-WRITE-PG | 保存或清除成员本人的免打扰时段（PR #288 补登） | feature | P2 |  | A6 |  |  |  |
| A6-MERCHANT-MAIL-RENDERED-LANGUAGE | 修复英文回退邮件的语言标签（PR #249 补登） | feature | P2 |  | A6 |  |  |  |
| A7-CHANGELOG-READ | 商户已发布更新日志只读 API（PR #118 补登） | feature | P2 |  | A7 |  |  |  |
| A7-GUIDES-BY-CONTEXT | 按任务、向导步骤和阻断项读取商户帮助指南（PR #217 补登） | feature | P2 |  | A7 |  |  |  |
| A7-OWN-TICKET-STATUS-READ-PG | 商户读取本人已提交工单的进展（PR #302 补登） | feature | P2 |  | A7 |  |  |  |
| ADM-ANALYTICS-TRAFFIC-SOURCES | 商户后台：展示已记录的流量来源和浏览量 | feature | P2 | ADM-UI、PKG-33 | G1 |  |  |  |
| ADM-ASSET | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登） | feature | P2 |  |  |  |  |  |
| ADM-ASSET-DRAG-FEEDBACK | 桌面素材投放区拖入时显示既有拖拽反馈，离开时恢复原选择状态 | fix | P2 | FRZ-09、ADM-UI | B5 |  |  |  |
| ADM-BUTTON-SM-TOUCH-TARGET | admin 按钮 sm 尺寸点击区补到 44px | fix | P2 |  |  |  |  |  |
| ADM-CRM | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登） | feature | P2 |  |  |  |  |  |
| ADM-CRM-CALENDAR-HANDOFF-QA | 后台商机 API 跨时区交接跳过日的改期、重放及冲突验收 | review | P2 | FRZ-09、PKG-18 | D4 |  |  |  |
| ADM-CRM-IMPORT-AGGREGATE-RECEIPT | 联系人导入只把已确认的结果归到具体行 | fix | P2 |  | D4 |  |  |  |
| ADM-EDITOR-CREATE-SCOPE | 编辑器新建页面：切页或切换语言后丢弃旧回执，避免误跳转 | fix | P2 | C3-PUCK-B、C3-PUCK-C | C3 |  |  |  |
| ADM-EDITOR-DIFF-BLOCK-ORDER | 后台版本摘要识别顶层区块相对顺序变化，不误报无差异 | fix | P2 | C3-PUCK-B、FRZ-09、PKG-18 | C3 |  |  |  |
| ADM-EDITOR-DUPLICATE-PENDING | 编辑器复制页面待回执期间防重复触发与冲突反馈 | fix | P2 | C3-PUCK-B、C3-PUCK-C | C3 |  |  |  |
| ADM-FACT | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登） | feature | P2 |  |  |  |  |  |
| ADM-FACT-DRAWER-FOCUS | 资料与事实抽屉关闭后键盘焦点回到本次实际入口 | fix | P2 | FRZ-09、ADM-UI | B2 |  |  |  |
| ADM-FACT-EVIDENCE-RECEIPT-COPY | 区分裁决回执中的本次输入单证号与台账事实状态 | fix | P2 |  | B2 |  |  |  |
| ADM-FACT-PENDING-SYNC | 商户事实账本：列出企业数字变动后待同步的草稿页面 | feature | P2 | FRZ-09、ADM-UI | B3 |  |  |  |
| ADM-FACT-PENDING-TIMEOUT | 待同步页面清单：首批或续查超时后恢复手动重试 | fix | P2 | FRZ-09、ADM-UI | B3 |  |  |  |
| ADM-FORM-INVENTORY-HANDOFF-QA | 双语询价表单字段盘点：核验已存多页草稿至当前页的跨批读取 | review | P2 | FRZ-09、ADM-UI、C3-PUCK-B | C3 |  |  |  |
| ADM-INQ | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登） | feature | P2 |  |  |  |  |  |
| ADM-INQ-OWN-READ-HANDOFF-QA | 本人询盘摘要跨页到原文的后台只读动作隔离库联验 | review | P2 | FRZ-09、PKG-10、PKG-18 | D2 |  |  |  |
| ADM-INQ-UNCONNECTED-STATES | 桌面询盘总列表尚未读取时不再把筛选、收件箱或导出误报为空 | fix | P2 | FRZ-09、ADM-UI | D2 |  |  |  |
| ADM-MKT | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登） | feature | P2 |  |  |  |  |  |
| ADM-MOBILE-SAMPLE-PREVIEW | 手机样品单：编辑后撤下已失效的本地预览摘要 | fix | P2 | FRZ-09、ADM-UI | E1 |  |  |  |
| ADM-ONBOARDING-STEP-FOCUS | 开通向导前进或返回成功后将键盘焦点移到当前步骤标题 | fix | P2 | FRZ-09、ADM-UI | A3 |  |  |  |
| ADM-PROD | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登） | feature | P2 |  |  |  |  |  |
| ADM-PROD-DETAIL-TABS | 产品详情抽屉依据实际选中分区显示内容，不跨区复用参数面板 | fix | P2 | FRZ-09、ADM-UI | B4 |  |  |  |
| ADM-PROD-DRAWER-FOCUS | 产品工作台关闭详情或导入抽屉后将键盘焦点还给本次实际入口 | fix | P2 | FRZ-09、ADM-UI | B4 |  |  |  |
| ADM-QUOTE | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登） | feature | P2 |  |  |  |  |  |
| ADM-SET | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登） | feature | P2 |  |  |  |  |  |
| ADM-STYLE-PREVIEW-GENERATION-RECEIPT | 开通风格预览只展示有证据的 AI 草稿回执 | fix | P2 |  | A3 |  |  |  |
| ADM-UI-BUTTON-PRESSED | 商户后台：登录、语言切换与退出按钮按下态 | fix | P2 | FRZ-09、ADM-UI |  |  |  |  |
| ADM-UI-PRIMITIVES | 商户后台补齐 Figma 2286:261 共用原语与 DataRow（基于 radix-ui） | feature | P2 | FRZ-09、ADM-UI |  |  |  |  |
| ADM-WALLET | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登） | feature | P2 |  |  |  |  |  |
| B1-CANDIDATE-SUBJECT-FILTER | 候选事实过滤未定义的主体类型，保留后续有效商品行 | fix | P2 | PKG-07 | B1 |  |  |  |
| B1-MODEL-IDENTIFIER-TEXT | 向导与外部资料导入按文本保留产品型号和前导零 | fix | P2 | PKG-07、PKG-08、PKG-13 | B1 |  |  |  |
| B1-PARSE-RETRY-QUEUE | 失败解析的数据库重试排队（PR #177 补登） | feature | P2 |  | B1 |  |  |  |
| B1-PARSER-CUSTOMER-LIST-CLASSIFICATION | 进件客户名单保持个人数据级别（PR #318 补登） | feature | P2 |  | B1 |  |  |  |
| B1-PRODUCT-CSV | 产品 CSV 原文导入后端（PR #117 补登） | feature | P2 |  | B1 |  |  |  |
| B1-WIZARD-CONTACT-TEXT | 开通向导按文本保留公司联系电话和 WhatsApp 的前导零 | fix | P2 | PKG-07、PKG-08、PKG-13 | B1 |  |  |  |
| B2-EDITOR-FACT-EXPIRY-GATE | 首页编辑器对齐事实有效期（PR #206 补登） | feature | P2 |  | B2 |  |  |  |
| B2-FACT-CHINESE-RANK-CLAIMS | 将明确的全球、世界、全国及行业第一或最大中文声明纳入候选事实高风险下限 | fix | P2 | FRZ-05、PKG-08 | B2 |  |  |  |
| B2-FACT-CONFIRM-CALENDAR-DATE | 确认商户事实前校验确认时间的原始日历日期 | fix | P2 | FRZ-05、PKG-08 | B2 |  |  |  |
| B2-FACT-CONFIRM-RPC-TIME | 商户事实确认只在省略时间时使用默认值 | fix | P2 | FRZ-05、PKG-04、PKG-08、PKG-13、PKG-15 | B2 |  |  |  |
| B2-FACT-EVIDENCE-BOOLEAN-SHAPE | 商户事实证据已提供的一致性与授权标志只接受布尔值 | fix | P2 | PKG-08 | B2 |  |  |  |
| B2-FACT-HASH-RANK | Correct standalone #1 ranking in candidate facts（PR #252 补登） | feature | P2 |  | B2 |  |  |  |
| B2-FACT-READER-TENANT-DAY-PG | 按租户当地日期筛掉已到期的 PostgreSQL 已确认事实 | fix | P2 | FRZ-04、PKG-18 | B2 |  |  |  |
| B2-FACT-RISK-READ | 以数据库为事实风险等级来源（PR #133 补登） | feature | P2 |  | B2 |  |  |  |
| B2-FACT-TRADITIONAL-CLAIMS | 识别繁体中文候选事实中的原产地与第一名声明 | fix | P2 | PKG-08 | B2 |  |  |  |
| B2-POWER-RISK-FLOOR | B2 商户候选事实采用内置额定功率属性的风险下限 | fix | P2 | FRZ-05、PKG-01、PKG-08 | B2 |  |  |  |
| B3-BRAND-FONT-CHOICE-PG | 商户独立保存品牌标题和正文字体（PR #297 补登） | feature | P2 |  | B3 |  |  |  |
| B3-BRAND-LOGO-ASSET-KIND-PG | 企业标志不接受视频或普通文件（PR #243 补登） | feature | P2 |  | B3 |  |  |  |
| B3-COMPANY-IDENTITY-PG | 企业身份字段持久化（PR #153 补登） | feature | P2 |  | B3 |  |  |  |
| B3-COMPANY-INCOTERMS-EDIT | 企业档案常用贸易术语读写（PR #204 补登） | feature | P2 |  | B3 |  |  |  |
| B3-COMPANY-NUMERIC-PROFILE-READ | 商户读取已确认有效的企业档案数字 | feature | P2 |  | B3 |  |  |  |
| B3-COMPANY-PORTS-PG | 商户企业档案独立保存常用港口（PR #240 补登） | feature | P2 |  | B3 |  |  |  |
| B3-COMPANY-SAMPLE-POLICY-PG | 企业样品政策独立保存（PR #239 补登） | feature | P2 |  | B3 |  |  |  |
| B3-COMPANY-STORY-CONFIRM-PG | B3-07 商户公司故事确认写入口 | feature | P2 | FRZ-04、PKG-34、PKG-30 | B3 |  |  |  |
| B3-COMPANY-STORY-EDIT-BASELINE-PG | 同一快照读取可编辑的企业故事原文与版本 | feature | P2 | FRZ-04、PKG-30、PKG-34 | B3 |  |  |  |
| B3-COMPANY-STORY-ZH-TW-LABELS | 繁体中文企业故事使用繁体事实标签（PR #284 补登） | feature | P2 |  | B3 |  |  |  |
| B3-CONTACTS-PG | 企业联系人持久化与公开字段筛选（PR #130 补登） | feature | P2 |  | B3 |  |  |  |
| B3-FACTORY-GALLERY-DELETE-CLEANUP | 素材删除后移出工厂相册（PR #286 补登） | feature | P2 |  | B3 |  |  |  |
| B3-FACTORY-GALLERY-REASSIGN | 工厂相册照片改组后移出原组（PR #256 补登） | feature | P2 |  | B3 |  |  |  |
| B3-LOGO-LIGHT-MONOGRAM-CONTRAST | 浅底品牌标志不再白字叠白底（PR #263 补登） | feature | P2 |  | B3 |  |  |  |
| B3-PROFILE-DISCRETE-COUNTS | 企业档案年份与产线数仅接受整数（PR #221 补登） | feature | P2 |  | B3 |  |  |  |
| B3-PROFILE-PENDING-SYNC-CONFIRMED-ONLY | 企业数字仅在确认替代后提示页面待同步（PR #282 补登） | feature | P2 |  | B3 |  |  |  |
| B3-STORED-BRAND-COLOR-CONTRAST-READ | 检查企业已保存品牌色对的文字对比度（PR #313 补登） | feature | P2 |  | B3 |  |  |  |
| B4-BULK-ACTIVATION-COMPLETENESS | 批量上架沿用单件完整度校验（PR #208 补登） | feature | P2 |  | B4 |  |  |  |
| B4-CATEGORY-LOCALIZED-LABELS | 产品分类英简繁名称读写（PR #205 补登） | feature | P2 |  | B4 |  |  |  |
| B4-CATEGORY-REPARENT-TREE | 修复产品分类移动后的子树层级（PR #298 补登） | feature | P2 |  | B4 |  |  |  |
| B4-CATEGORY-TREE-READ-PG | B4-01 商户只读查询本租户产品分类树层级及顺序 | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B4 |  |  |  |
| B4-DRAFT-COPY-REVISION-PG | 保存草稿商品文案时按实质变更追加产品版本 | fix | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B4 |  |  |  |
| B4-MARKET-CERT-HINTS-READ | B4-11 产品目标市场认证提示只读查询 | feature | P2 | FRZ-04、PKG-01、PKG-18、PKG-30、PKG-34 | B4 |  |  |  |
| B4-MERCHANT-DRAFT-COPY-WRITE-PG | B4-07 商户按已读内容保存草稿商品的单种语言文案 | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B4 |  |  |  |
| B4-MERCHANT-PRODUCT-COPY-READ-PG | B4-07 商户精确读取本租户单个商品已存的指定语言文案 | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B4 |  |  |  |
| B4-MERCHANT-PRODUCT-DETAIL-PG | B4-02 商户按商品 ID 只读本租户商品主数据 | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B4 |  |  |  |
| B4-PRICE-POLICY-CALENDAR-DATE | 商品价格策略在保存前拒绝不存在的有效期日期 | fix | P2 | PKG-30 | B4 |  |  |  |
| B4-PRIMARY-IMAGE-EDIT-PRESERVE | B4-06 编辑商品型号或规格时未指定主图则保留原图 | fix | P2 | FRZ-05、PKG-08、PKG-13、PKG-15、PKG-27 | B4 |  |  |  |
| B4-PRIMARY-IMAGE-MERCHANT-ONLY | B4 商品主图写入仅允许已登记来源中的商户实拍 | fix | P2 | FRZ-05、PKG-08 | B4 |  |  |  |
| B4-PRODUCT-ASSET-LINKS-PG | B4-06 商户只读查询本租户商品已关联的媒体与文件 | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B4 |  |  |  |
| B4-PRODUCT-RELATIONS-PG | 产品配件、替代型号与相关产品持久化（PR #194 补登） | feature | P2 |  | B4 |  |  |  |
| B4-PRODUCT-SKU-TENANT-UNIQUE | B4 产品新建和编辑时拒绝占用本租户其他产品的规格 SKU | fix | P2 | FRZ-05、PKG-08 | B4 |  |  |  |
| B4-PRODUCT-VARIANT-OPTIONS-SHAPE | B4-03 商户保存商品时拒绝非对象的变体属性表 | fix | P2 | FRZ-05、PKG-08 | B4 |  |  |  |
| B4-PRODUCT-VARIANT-OPTIONS-UNIQUE | B4-03 同一产品新建或修改时拒绝重复的非空变体规格组合 | fix | P2 | FRZ-05、PKG-08 | B4 |  |  |  |
| B4-PRODUCT-VARIANT-READ-PG | B4-03 商户只读查询本租户产品已保存的规格变体 | feature | P2 | FRZ-04、FRZ-05、PKG-18 | B4 |  |  |  |
| B4-QUOTE-TIER-MINIMUM | 报价草稿未达到最低数量时不套阶梯价（PR #207 补登） | feature | P2 |  | B4 |  |  |  |
| B5-ALT-NONPHOTO-NEUTRAL | B5-03 非商户实拍来源缺少可用事实时使用中性简繁图像说明 | fix | P2 | FRZ-05、PKG-08、PKG-30 | B5 |  |  |  |
| B5-ALT-PRESERVE-CONFIRMED | 重新生成草稿时保留商户已确认的图片替代文本（PR #271 补登） | feature | P2 |  | B5 |  |  |  |
| B5-ASSET-STORAGE-USAGE-PG | B5-09 商户只读汇总本租户素材与派生文件的逻辑存储用量 | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B5 |  |  |  |
| B5-MERCHANT-IMAGE-ALT-READ-PG | B5-03 商户精确读取指定图片单个已开放语言的替代文本 | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B5 |  |  |  |
| B5-SCENE-REAL-SOURCE-ONLY | 场景合成只接受商户实拍产品作前景（PR #300 补登） | feature | P2 |  | B5 |  |  |  |
| B5-SUBTITLE-CUE-ORDER | 生成字幕时按开始时间稳定排序（PR #269 补登） | feature | P2 |  | B5 |  |  |  |
| B6-APPLIANCE-FAMILY-RISK-FLOOR | 小家电额定电压与频率、安全保护和能效声明沿用行业包高风险下限 | fix | P2 | FRZ-05、PKG-01、PKG-08 | B6 |  |  |  |
| B6-CUSTOM-ATTRIBUTE-CREATE-PG | B6-07 商户创建自定义属性 | feature | P2 | FRZ-04、PKG-01、PKG-18、PKG-30 | B6 |  |  |  |
| B6-GLOBAL-TRADE-RISK-FLOOR | B6 通用属性材质、起订量与交期风险下限对齐 B2-04 | fix | P2 | FRZ-05、PKG-01、PKG-08 | B6 |  |  |  |
| B6-PINNED-CONTENT-PILLARS-READ | 未完成：商户锁定版本内容支柱的只读验收（PR #287 补登） | feature | P2 |  | B6 |  |  |  |
| B6-PINNED-PACK-UPGRADE-PREVIEW | 行业包锁定版本和候选预览（PR #198 补登） | feature | P2 |  | B6 |  |  |  |
| B6-PUBLISHED-INDUSTRY-DIRECTORY | 未完成：已发布行业目录（等待 A 域租户状态读取）（PR #315 补登） | feature | P2 |  | B6 |  |  |  |
| B6-SENSITIVE-CLAIM-RISK-FLOOR | 商户录入无线协议和食品接触材质声明时使用内置行业包高风险下限 | fix | P2 | FRZ-05、PKG-01、PKG-08 | B6 |  |  |  |
| B7-DNT-CASE-TIE | 同一原词大小写匹配冲突时保留禁译品牌（PR #258 补登） | feature | P2 |  | B7 |  |  |  |
| B7-DNT-LOOKUP | 按语言对读取禁译词（PR #132 补登） | feature | P2 |  | B7 |  |  |  |
| B7-DNT-MERCHANT-HTTP | 草稿：禁译写入拒绝停用租户，HTTP 尚未接线（PR #296 补登） | feature | P2 |  | B7 |  |  |  |
| B7-DNT-PAIR-INVENTORY | 商户按语言对分页查看禁译词（PR #275 补登） | feature | P2 |  | B7 |  |  |  |
| B7-GLOSSARY-LATIN-WORD-BOUNDARY | 修复重音术语的词边界（PR #248 补登） | feature | P2 |  | B7 |  |  |  |
| B7-GLOSSARY-TARGET-LOCALE-CASE | 术语匹配不因语言标签大小写漏检（PR #283 补登） | feature | P2 |  | B7 |  |  |  |
| B7-MERCHANT-TERM-PAIR-LIST | 商户按语言对读取普通术语（PR #224 补登） | feature | P2 |  | B7 |  |  |  |
| B7-MERCHANT-TERM-PAIR-UPSERT | 商户按语言对新增和更新普通术语（PR #223 补登） | feature | P2 |  | B7 |  |  |  |
| B7-STALE-TERM-WORD-BOUNDARY | 英文旧译法报告不匹配其他单词的一部分（PR #235 补登） | feature | P2 |  | B7 |  |  |  |
| B7-TERM-FACT-PROVENANCE-RPC | 商户术语仅关联已确认且有效的来源事实（PR #290 补登） | feature | P2 |  | B7 |  |  |  |
| B7-TM-PG | PostgreSQL 翻译记忆确认与复用（PR #121 补登） | feature | P2 |  | B7 |  |  |  |
| B7-TM-SITE-LOCALE-PAIR | 翻译记忆读写统一校验站点语言对（PR #251 补登） | feature | P2 |  | B7 |  |  |  |
| BUYER-PAGES-PUBLISH-WIRE | 商户发布编译链路接入 buyerPages 买家功能页生成 | feature | P2 |  |  |  |  |  |
| C1-ARTICLE-BODY-STATIC-RENDER | 买家页显示已保存的文章正文而不只显示标题（PR #325 补登） | feature | P2 |  | C1 |  |  |  |
| C1-FOOTER-SOCIAL-PROFILES | 显示商家配置的站点页脚社交账号（PR #323 补登） | feature | P2 |  | C1 |  |  |  |
| C1-HEADER-LOGO-HOME-NAME | 装饰性品牌标志不再让首页链接失去名称（PR #301 补登） | feature | P2 |  | C1 |  |  |  |
| C1-SITE-ROW-DEFAULT-PG | C1 初始站点创建由数据库赋默认状态，兼容 0400 列级权限 | fix | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | C1 |  |  |  |
| C1-THEME-HEADING-FONT-SCALE | 买家站标题使用主题指定的字号比例（PR #312 补登） | feature | P2 |  | C1 |  |  |  |
| C1-WHATSAPP-BUTTON-PREFILL | 保留商户给 WhatsApp 联系按钮配置的预填消息（PR #316 补登） | feature | P2 |  | C1 |  |  |  |
| C10-FORM-PRIVACY-POLICY-LINKS | 买家表单链接到本站本语言的隐私政策（PR #324 补登） | feature | P2 |  | C10 |  |  |  |
| C10-PRIVACY-PANEL | 让买家从页脚直达已生成的 Cookie 设置和数据权利区块 | fix | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C10 |  |  |  |
| C10-PRIVACY-PANEL-INTAKE-DOT5 | 核验买家页脚的 Cookie 设置与数据权利链接能否定位面板 | review | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C10 |  |  |  |
| C3-AUTOSAVE-LOCALE-STALENESS | 避免商户重复自动保存误改译文过期状态 | fix | P2 | PKG-22 | C3 |  |  |  |
| C3-AUTOSAVE-UNDO-STACK | C3-06/08 相同内容的自动保存保留上次真实编辑的撤销与重做 | fix | P2 | PKG-22 | C3 |  |  |  |
| C3-BLOCK-FIELD-VALUE-INPUT | C3-02 商户区块隐藏和文字编辑的字段类型检查 | fix | P2 | PKG-22 | C3 |  |  |  |
| C3-BLOCK-POSITION-INPUT | C3-01/02 编辑区块前校验插入、拖拽位置与移动方向 | fix | P2 | PKG-22 | C3 |  |  |  |
| C3-COMMAND-LOCALE-STALENESS | 编辑命令没有改动页面内容时保持译文原状态 | fix | P2 | PKG-22 | C3 |  |  |  |
| C3-COMMAND-UNDO-STACK | C3-08 保留内容未变的编辑命令前最后一次有效撤销或重做 | fix | P2 | PKG-22 | C3 |  |  |  |
| C3-DELETE-NESTED-REQUIRED | C3-05 删除布局前保留已登记的必需子区块 | fix | P2 | PKG-22 | C3 |  |  |  |
| C3-DUPLICATE-NESTED-GUARD | C3-05 避免复制嵌套区块时重复子区块编号 | fix | P2 | PKG-22 | C3 |  |  |  |
| C3-EDITOR-DIFF-KEY-ORDER | C3-06/08 版本摘要和自动保存冲突不再误报仅对象键顺序变化 | fix | P2 | PKG-22、PKG-27 | C3 |  |  |  |
| C3-EDITOR-LIFECYCLE | 编辑器生命周期套件：2 秒自动保存（C3-06）、编辑锁与心跳（C3-07）、版本差异与回滚（C3-08）及多页管理与 301 重定向（C3-10） | feature | P2 | C3-PUCK-B | C3 |  |  |  |
| C3-INSERT-SUBTREE-UNIQUE | C3-01 插入布局前校验新树与当前页面区块编号唯一 | fix | P2 | PKG-22 | C3 |  |  |  |
| C3-PAGE-SAVED-VERSION-HISTORY | 页面保存历史与版本比较（PR #202 补登） | feature | P2 |  | C3 |  |  |  |
| C3-PUCK-D | 编辑器第四刀：AI 一句话修改接真实模型（经 ai-gateway 结构化输出、成本计到租户、提示注入防护）、整站样式覆盖项入库（站点设置）、预览用库里站点主题（先由非实现方补锁定测试；真实模型凭据由所有者配置） | feature | P2 | C3-PUCK-C |  |  |  |  |
| C3-REAL-PHOTO-STOCK-REJECT | C3-04 商户编辑命令拒绝将授权图库图片选作商品实拍 | fix | P2 | PKG-22 | C3 |  |  |  |
| C4-PATCH-OPERATIONS-SHAPE | C4-03/08 商户对话改站先校验补丁操作列表格式 | fix | P2 | FRZ-05、PKG-09、PKG-27 | C4 |  |  |  |
| C5-HREFLANG-INDEXABLE-SIBLINGS | 搜索语言对应链接排除 noindex 目标（PR #212 补登） | feature | P2 |  | C5 |  |  |  |
| C5-LOCALIZED-MISSING-PAGE | 买家站缺页优先使用当前语言的已发布 404（PR #299 补登） | feature | P2 |  | C5 |  |  |  |
| C5-PAGE-LOCALE-COVERAGE | 页面三语覆盖只读查询（PR #196 补登） | feature | P2 |  | C5 |  |  |  |
| C5-PUBLISHER-LOCALE-MIRROR | 发布时不再生成双重语言目录（PR #310 补登） | feature | P2 |  | C5 |  |  |  |
| C5-RENDERER-TERMS-LINK-LOCALE | 静态买家站页脚条款入口使用当前语言（PR #292 补登） | feature | P2 |  | C5 |  |  |  |
| C5-SOURCE-EDIT-STALE | 草稿保存源内容变更时，标记直接译文过期（PR #309 补登） | feature | P2 |  | C5 |  |  |  |
| C6-PG-PUBLISH-CONTRACT | 明确旧 PostgreSQL 发布仓储的退役或接入合同 | fix | P2 | FRZ-04、PKG-04、PKG-08、PKG-16 | C6 |  |  |  |
| C6-QA-REPORT-READ | 读取发布版本的已存质检报告（PR #165 补登） | feature | P2 |  | C6 |  |  |  |
| C6-ROLLBACK-REASON-COPY | 纠正质检回滚对话框对原因留存的双语提示 | fix | P2 |  | C6 |  |  |  |
| C7-BASKET-ADD | 从目录加入询盘车后保留买家所选型号和每行数量 | fix | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-BASKET-ADD-INTAKE-DOT5 | 核验买家从目录加入两个型号后询盘车仍为空 | review | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-CERT-SEARCH-REPUBLISH-QA | 验收商户调整双语证书墙后静态搜索与买家正文同步切换 | review | P2 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-22、PKG-25、PKG-31 |  |  |  |  |
| C7-MARQUEE-STATIC-CONTROL | 消除静止跑马灯误导性的英文播放开关 | fix | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-MARQUEE-STATIC-CONTROL-INTAKE-DOT5 | 核验减弱动效时买家跑马灯的三语静态提示 | review | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-QUOTE-VERIFY-RETURN-DOT5 | 验收两份同额报价核对收款信息后分别返回原单 | review | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-SEARCH-CERTIFICATE-WALL | C7 静态站内搜索按证书墙展示顺序收录买家可见的证书文字 | fix | P2 | FRZ-05、PKG-09、PKG-16、PKG-31 | C7 |  |  |  |
| C7-SEARCH-CLIENT | 买家在浏览器内按关键词查找本站已索引商品 | feature | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-SEARCH-EXCERPT-UNICODE | C7 静态搜索摘要截断时保留完整 Unicode 字符边界 | fix | P2 | FRZ-05、PKG-09、PKG-16、PKG-31 | C7 |  |  |  |
| C7-SEARCH-OEM-PROCESS | 静态搜索按页面顺序收录已公开的 OEM 步骤标题和说明 | fix | P2 | FRZ-05、PKG-09、PKG-16、PKG-31 | C7 |  |  |  |
| C7-SEARCH-PRICING-CASE-TEXT | C7 静态站内搜索补入公开套餐名和案例摘要 | fix | P2 | FRZ-05、PKG-09、PKG-16、PKG-31 | C7 |  |  |  |
| C7-SEARCH-PRODUCT-TABLE-TEXT | C7 站内静态搜索补入商品对比表与数据表的公开文字 | fix | P2 | FRZ-05、PKG-09、PKG-16、PKG-31 | C7 |  |  |  |
| C7-SEARCH-RESULTS-INTAKE-DOT5 | 核验本地搜索入口查不到已有索引的商品 | review | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  |  |  |
| C7-SEARCH-VARIANT-LABELS | C7 站内静态搜索收录买家可见的商品变体属性与选项标签 | fix | P2 | FRZ-05、PKG-09、PKG-16、PKG-31 | C7 |  |  |  |
| C8-CUSTOM-DOMAIN-DEFAULT-LIMIT | 对齐站点引擎和数据库的自有域名默认上限 | fix | P2 | PKG-09 | C8 |  |  |  |
| C8-CUSTOM-DOMAIN-DIAGNOSTIC-SWEEP | C8-08 商户自定义域清退后同步诊断缓存 | fix | P2 | FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-15 | C8 |  |  |  |
| C8-DOMAIN-BIND-PENDING-PG | C8 已建站点域名待验证绑定兼容未解绑唯一索引 | fix | P2 | FRZ-04、FRZ-05、PKG-09、PKG-18、PKG-34 | C8 |  |  |  |
| C8-DOMAIN-DIAGNOSTIC-FQDN | C8-06 商户点名诊断带 DNS 根点的完整域名时匹配已登记主机 | fix | P2 | FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-15 | C8 |  |  |  |
| C9-BREADCRUMB-STRUCTURED-DATA | 为公开买家页的可见面包屑输出结构化数据（PR #319 补登） | feature | P2 |  | C9 |  |  |  |
| C9-FAQ-PAGE-STRUCTURED-DATA | 公开买家 FAQ 页输出可见问答的结构化数据（PR #322 补登） | feature | P2 |  | C9 |  |  |  |
| C9-SHARE-CARD-WORKER-DOT5 | 验收买家沿原有型号分享链接读取当前分享图与站点默认图 | review | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C9 |  |  |  |
| D1-CONTACT-FIRST-TOUCH-CRM | 保留无商品联系询盘的首次来源 | fix | P2 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  |  |  |
| D1-FORM-TURNSTILE-WIDGET | 买家询盘表单接入 Cloudflare Turnstile 容器、CSP 放行与错误文案本地化 | feature | P2 |  |  |  |  |  |
| D1-INQUIRY-FORM-FIELD-INVENTORY | 询价表单可选字段盘点（PR #197 补登） | feature | P2 |  | D1 |  |  |  |
| D1-INTENT-NONEMPTY-PRODUCTS | 询盘意向只计入保留的非空产品 ID（PR #295 补登） | feature | P2 |  | D1 |  |  |  |
| D1-SOURCE-FIELDS-CRM | 商户收件箱保留商品询盘的推广来源与落地页 | fix | P2 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  |  |  |
| D2-FIRST-RESPONSE-PREVIEW | 只读预检询盘首次响应超时（PR #150 补登） | feature | P2 |  | D2 |  |  |  |
| D2-MEMBER-INQUIRY-TIMELINE-PG | D2 按成员询盘可见范围读取最近二十条事件摘要 | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  |  |  |
| D2-OWN-INQUIRY-TAGS-PG | D2-06 本人接单的询盘内部标签读取与条件更新（PostgreSQL） | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  |  |  |
| D2-RESTORE-CONTACT-COUNT | 捞回询盘时不重复增加联系人的询盘数（PR #304 补登） | feature | P2 |  | D2 |  |  |  |
| D2-SQL-MERCHANT-HIDE-PROBES | SQL 商户询盘列表隐藏每日自测（PR #257 补登） | feature | P2 |  | D2 |  |  |  |
| D2-SUMMARY-SKU-QUANTITY | D2 单品询盘摘要优先保留明填数量而非无关裸数字 | fix | P2 | FRZ-05、PKG-04、PKG-10、PKG-13、PKG-32 | D2 |  |  |  |
| D3-OWN-MANUAL-DRAFT-DISCARD-PG | 按已读原文安全放弃本人接单的未发送手写回复草稿 | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D3-OWN-REPLY-DELIVERY-PG | D3 读取可见询盘上本人最近批准的平台回复投递状态 | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D3-REPLY-TEMPLATE-CONTENT-PG | D3 管理员读取与按原文校验更新回复模板主题和正文 | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D3-REPLY-TEMPLATE-INVENTORY-PG | 商户查看已存回复模板清单（PR #293 补登） | feature | P2 |  | D3 |  |  |  |
| D3-REPLY-TEMPLATE-RENAME-PG | D3 管理员按原名并发校验重命名租户共享回复模板 | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  |  |  |
| D4-BUYER-CONTACT-CSV-IMPORT-PG | D4-06 导入买家联系人 CSV 并记录来源 | feature | P2 | FRZ-04、PKG-10、PKG-18、PKG-32 | D4 |  |  |  |
| D4-CONTACT-INQUIRY-HISTORY-PG | D4 从可见询盘读取同一联系人最近的其他可见询盘摘要 | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  |  |  |
| D4-DEAL-BASELINE-CALENDAR-DAY | D4 本人未关闭商机列表按原始日历日读取下次跟进日期 | fix | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  |  |  |
| D4-INQUIRY-CONTACT-LINK-PG | 新询盘入库时关联本租户买家联系人（PR #285 补登） | feature | P2 |  | D4 |  |  |  |
| D4-OWN-DEAL-FOLLOWUP-DUE-PG | D4 按到期日读取本人最早待跟进的未关闭商机 | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  |  |  |
| D4-OWN-DEAL-FOLLOWUP-RESCHEDULE-PG | 调整本人未关闭商机的下次跟进日期（PR #308 补登） | feature | P2 |  | D4 |  |  |  |
| D4-OWN-DEAL-FORECAST-AMOUNT-PG | 更正本人未关闭商机的内部预计金额（PR #317 补登） | feature | P2 |  | D4 |  |  |  |
| D4-OWN-DEAL-STAGE-PG | D4 按商机编号只读本人负责商机的当前阶段（含已成交和已流失） | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  |  |  |
| D5-CHAT-EN-LEAD-VARIANTS | D5 站点客服识别英文价格复数、交期复数及连字符和英式定制用语 | fix | P2 | FRZ-05、PKG-10、PKG-14 | D5 |  |  |  |
| D5-CHAT-FACT-TOKEN-BOUNDARIES | D5 站点客服按完整型号和功率词匹配事实，避免相近型号串答 | fix | P2 | FRZ-05、PKG-10、PKG-14 | D5 |  |  |  |
| D5-CHAT-ZH-CN-LEAD-BOUNDARIES | D5 站点客服区分简体中文制造日期、退换货期限问答与真实商务需求 | fix | P2 | FRZ-05、PKG-10、PKG-14 | D5 |  |  |  |
| D5-CHAT-ZH-TW-LEAD-CAPTURE | D5 站点客服识别繁体中文询价、交期、起订量及定制需求 | fix | P2 | FRZ-05、PKG-10、PKG-14 | D5 |  |  |  |
| DEPLOY-ADMIN-PROFILE | 测试服后台启动时必须显式指定档位 | fix | P2 |  |  |  |  |  |
| DEPLOY-MULTI-APP-DOMAIN | 测试服部署支持 admin/www/ops 三端与 residential-agent.com 域名反代 | feature | P2 |  |  |  |  |  |
| DOCS-UI-AUDIT-ROUND3-HANDOVER | 归档第三轮前端 UI 审计报告、Figma 逐帧覆盖表与 UI 移交单 | feature | P2 |  |  |  |  |  |
| DOMAIN-C8-UI | 商户后台自定义域名管理工作台（D07 / F03-C8 / OX14） | feature | P2 |  |  |  |  |  |
| E1-PREFILL-CURRENCY | 为目录报价预填提供可核对来源币种的兼容契约 | feature | P2 | FRZ-05、PKG-01、PKG-08、PKG-30 | E1 |  |  |  |
| E1-PREFILL-CURRENCY-INTAKE-DOT5 | 核对同一商品重定价后目录预填能否区分币种 | review | P2 | FRZ-05、PKG-01、PKG-08、PKG-30 | E1 |  |  |  |
| E1-PROFORMA-EMPTY-LINES | E1 拒绝生成已批准但无行项目的正式单据，保留免费样品零元单 | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-28 | E1 |  |  |  |
| E1-PROFORMA-EXPIRY-BOUNDARY | E1 形式发票已发送和已查看报价在有效期截止瞬间起标记过期 | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-28 | E1 |  |  |  |
| E1-PROFORMA-TAX-LOCALE | 英文形式发票按语言显示平台默认贸易术语责任提示 | fix | P2 | FRZ-05、PKG-03、PKG-11、PKG-28 | E1 |  |  |  |
| E1-PROFORMA-TOTAL-CONSISTENCY | E1 形式发票生成时核对行项目小计之和与报价总额 | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-28 | E1 |  |  |  |
| E1-QUOTE-APPROVAL-EXPIRY-BOUNDARY | E1 人工批准报价严格校验有效期并在到期拒绝时保留原草稿 | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-15 | E1 |  |  |  |
| E1-QUOTE-DRAFT-CALENDAR-DATE | E1 创建报价草稿时拒绝不存在的有效期日历日 | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-15 | E1 |  |  |  |
| E1-QUOTE-INCOTERM-PLACE | 报价草稿修订和双语预览保留贸易术语指定地点 | feature | P2 | FRZ-04、FRZ-05、PKG-03、PKG-11、PKG-15、PKG-28 | E1 |  |  |  |
| E1-QUOTE-LINE-BOUNDS | E1 报价草稿及修订统一限制行描述长度与整数数量 | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-15 | E1 |  |  |  |
| E1-QUOTE-REVISION-LIMIT | E1 报价修订达到第 999 版后保持原稿并拒绝越界 | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-15 | E1 |  |  |  |
| E2-SANDBOX-EVIDENCE | 收款连接沙箱成功记录只读预检（PR #191 补登） | feature | P2 |  | E2 |  |  |  |
| E3-PAYMENT-STATUS-READ | 商户只读已存收款请求状态（PR #184 补登） | feature | P2 |  | E3 |  |  |  |
| E4-DISPUTE-EVIDENCE-QUEUE | 已记录争议的待举证清单（PR #203 补登） | feature | P2 |  | E4 |  |  |  |
| E4-DISPUTE-STATUS-READ-PG | E4 按已知争议编号只读核对举证与结案状态 | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-11、PKG-18 | E4 |  |  |  |
| F12-MOTION-OPS-KEYBOARD | Renderer 轮播/跑马灯显式播放暂停控制（Figma 12）与运营台 F12 键盘焦点闭环（Figma 14） | feature | P2 |  |  |  |  |  |
| F2-PLAN-CALENDAR-DATE | 社媒周计划拒绝不存在的起始日，避免自动排至下月 | fix | P2 | FRZ-04、FRZ-05、PKG-08、PKG-12、PKG-13、PKG-15、PKG-27 | F2 |  |  |  |
| F2-SHOT-LIST | 商户拍摄清单读取与标记不拍（PR #188 补登） | feature | P2 |  | F2 |  |  |  |
| FIX-A6-INBOX-DEDUPE | 修复站内通知落库与按收件人去重（PR #122 补登） | fix | P2 |  | A6 |  |  |  |
| FIX-B3-05-PALETTE | 按品牌颜色样本频次提取主辅色（PR #128 补登） | fix | P2 |  | B3 |  |  |  |
| FIX-B5-ASSET-ORIGIN-CONTRACT | 补齐素材仓储的图库来源类型（PR #129 补登） | fix | P2 |  | B5 |  |  |  |
| FIX-B7-GLOSSARY-SCHEMA | 修复 PostgreSQL 迁移后的术语读取与保存（PR #119 补登） | fix | P2 |  | B7 |  |  |  |
| FIX-CLAIMS-V2-FALLBACK-LEASE-TREE | Git v2 策略的只读 Git 后备：按既有协议核对租约提交的单文件根树 | fix | P2 | FIX-GITHUB-API-RATELIMIT | ENG |  |  |  |
| FIX-M-J5-C | M-J5 修复后安全审查余项：编排步骤加租约防并发重复调外部（RUNNING 可原样再进）、组件非 ADOPTED 时删除记失败继续而非中途抛错、重复开户外部返回新对象时映射与孤儿处理、assertRequestScope 与插入之间的并发窗口（真库验证）、审计去重限定系统写入方 | fix | P2 | FIX-M-J5 |  |  |  |  |
| FIX-OPS-DETAIL-RSC-BOUNDARY | 修复运营台租户/工单详情页 RSC 服务端边界 500 | feature | P2 |  |  |  |  |  |
| FRZ09-UI-DESKTOP-TERMS | 买家站桌面条款入口及缺文案状态设计 | feature | P2 | FRZ-09 |  |  |  |  |
| FRZ09-UI-MOBILE-REPORT | 买家站手机举报交互与模拟回执设计 | feature | P2 | FRZ-09 |  |  |  |  |
| FRZ09-UI-OPS-QUEUE-RETRY | 运营队列读取失败及原筛选重试设计 | feature | P2 | FRZ-09 |  |  |  |  |
| FU-C3-PUCK-B-LOCALE | 编辑器新语言首次保存也要满足必需区块（至少一个询盘入口）并核对 site.locales；保存/建首页的编辑锁与唯一约束分支补测试（先由非实现方补锁定测试） | fix | P2 | C3-PUCK-B |  |  |  |  |
| FU-ENG-18-CLAIM-OBS | 让检查点明确报告自动续期结果 | fix | P2 |  |  |  |  |  |
| FU-M-I6-PDF-BUDGET | PDF 扫描生成前预留共享预算（PR #116 补登） | feature | P2 |  | I6 |  |  |  |
| G1-COUNTRY-CODE-SHAPE | 访问漏斗只按两位 ASCII 国家代码分桶（PR #291 补登） | feature | P2 |  | G1 |  |  |  |
| G1-PAGEVIEW-UTC-ROLLUP | 汇总已存浏览事件到租户日表（PR #137 补登） | feature | P2 |  | G1 |  |  |  |
| G1-STORED-PAGEVIEWS-HISTORY | 读取本租户最近 30 个完整 UTC 日的已存浏览量（PR #276 补登） | feature | P2 |  | G1 |  |  |  |
| G1-STORED-TOP-PRODUCTS-READ | 读取本租户已存商品浏览排行（PR #294 补登） | feature | P2 |  | G1 |  |  |  |
| G1-STORED-TRAFFIC-SOURCES-READ | 按已存浏览事件统计租户流量来源（PR #314 补登） | feature | P2 |  | G1 |  |  |  |
| G3-POST-METRIC-HISTORY | 商户帖子指标日快照查询（PR #193 补登） | feature | P2 |  | G3 |  |  |  |
| G3-POST-METRIC-SNAPSHOT-WRITE | 工作进程写入单条已取得的帖子指标日快照（#273） | feature | P2 | FRZ-04 | G3 |  |  |  |
| G3-REPORT-MISSING-CLICKS | 对比报告区分平台缺失点击与真实零值（#305） | feature | P2 | FRZ-04 | G3 |  |  |  |
| G4-DIGEST-SEVEN-DAY-WINDOW | 经营周报预览只统计最近七个 UTC 日期（PR #254 补登） | feature | P2 |  | G4 |  |  |  |
| G4-LATEST-REPORT-READ | 读取最新已生成的租户周报（PR #136 补登） | feature | P2 |  | G4 |  |  |  |
| G4-WEEKLY-RECIPIENT-ADD-PG | G4-04 周报额外收件人登记 | feature | P2 | FRZ-04、PKG-18 | G4 |  |  |  |
| G4-WEEKLY-RECIPIENT-LIST-PG | 所有者查看本租户已显式登记的周报额外收件人成员编号 | feature | P2 |  | G4 |  |  |  |
| G4-WEEKLY-RECIPIENT-REMOVE-PG | 移除本租户显式登记的周报额外收件人（PR #307 补登） | feature | P2 |  | G4 |  |  |  |
| I18N-ADMIN-LANGUAGE-QUALITY-RANGE | 后台语言选择排除超过上限的浏览器偏好权重 | fix | P2 | FRZ-05、FRZ-09 |  |  |  |  |
| I18N-ADMIN-LANGUAGE-RANGE-SHAPE | 后台语言协商忽略缺段或拼写错误的浏览器语言标签 | fix | P2 | FRZ-05、FRZ-09 |  |  |  |  |
| I18N-ADMIN-LANGUAGE-ZERO-QUALITY | 后台忽略浏览器明确拒绝的语言偏好（PR #306 补登） | feature | P2 |  |  |  |  |  |
| I18N-MERCHANT-RPC-ERROR-LOCALE | 商户 RPC 公开错误提示采用有效浏览器语言偏好 | fix | P2 | FRZ-05、FRZ-09、PKG-15 |  |  |  |  |
| J4-CANARY-ERROR-RATE-BOUND | 金丝雀配置拒绝高于 100% 的错误率上限 | fix | P2 | PKG-24、FIX-M-J4-BOOT-B | J4 |  |  |  |
| J4-POST141056A1-LAUNCH-RECEIPTS-DOT5 | 复盘 141056a1 后主线的发布、获客询盘与部署证据 | review | P2 | FRZ-04、PKG-25 |  |  |  |  |
| J4-POST4BB529ED-LAUNCH-RECEIPTS-DOT5 | 复核后台发布、买家询盘回执与商户收件的同版证据 | review | P2 | FRZ-04、FRZ-05、PKG-18、PKG-27 | J4 |  |  |  |
| J4-POST6AA4AE3F-LAUNCH-RECEIPTS-DOT5 | 复盘 6aa4ae3f 后编辑器发布、买家站与测试服回执边界 | review | P2 | FRZ-04、FRZ-05、PKG-18、PKG-27 | J4 |  |  |  |
| J4-POSTCAC4F9AD-LAUNCH-RECEIPTS-DOT5 | 复核 cac4f9ad 后买家询盘、商户入口和测试服部署回执 | review | P2 | FRZ-04、PKG-25 | J4 |  |  |  |
| J4-POSTFED408D8-LAUNCH-RECEIPTS-DOT5 | 复核表单接收、询盘写库与测试服版本是否已打通 | review | P2 | FRZ-04、FRZ-05、PKG-18、PKG-27 | J4 |  |  |  |
| J5-EXPORT-SECOND-READER-QA | 验收同租户导出由独立服务实例按请求号取回与缺件拒绝 | review | P2 | FRZ-04、PKG-17、FIX-M-J5-B、FU-M-J5-B-TAIL |  |  |  |  |
| J5-RESUME-REPAIR-AUDIT-QA | 验收单系统补恢复重试的执行归属、幂等与审计落库 | review | P2 | FRZ-04、PKG-17、FIX-M-J5-G |  |  |  |  |
| J5-SBOM-INVENTORY-BINDING-DOT5 | 核验九项自托管清单到 CycloneDX 组件的逐项绑定与顺序独立性 | review | P2 | PKG-03、PKG-17 |  |  |  |  |
| J5-UNIFIED-BACKUP-FLAG | 自托管统一备份审计只承认显式布尔启用标记 | fix | P2 | PKG-17 | J5 |  |  |  |
| LEGAL-RESIGN-GATE | 商户后台 L08 / A1-09 协议重大更新重签拦截与确认页 | feature | P2 |  |  |  |  |  |
| M-E2 | 模块 E2 支付机构连接（R2，15 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-A2 | E2 |  |  |  |
| M-F1 | 模块 F1 社媒账号连接（R2，8 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-A2 | F1 |  |  |  |
| M-F4 | 模块 F4 媒体制作（R2，9 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-B5 | F4 |  |  |  |
| OPS-KNOWLEDGE-VALIDATION | 运营台 O42 知识条目编辑后撤销过期的本地校验反馈 | fix | P2 | FRZ-09 |  |  |  |  |
| OPS-STAFF-AUTH-2FA | 平台运营台员工鉴权、签名会话与强制 2FA 中间件拦截（I1-08） | feature | P2 |  |  |  |  |  |
| SEC-CSP-HEADERS | 为 admin、www、ops 三个 Next 应用补齐 Content-Security-Policy 响应头 | feature | P2 |  |  |  |  |  |
| WWW-TEMPLATE-JOIN-INDUSTRY-PREFILL | 官网模板详情跳到注册时保留行业预填 | fix | P2 |  | I7 |  |  |  |
| XR-A6-INQUIRY-ESCALATION-THRESHOLDS-PG | 独立交叉评审：询盘提醒与升级时限（实现分支 agent/xyz-a6-inquiry-escalation-thresholds） | review | P2 | A6-INQUIRY-ESCALATION-THRESHOLDS-PG | A6 |  |  |  |
| XR-C1-BLK2 | 独立复核买家站首批区块（PR #113 补登） | review | P2 |  | C1 |  |  |  |
| XR-D2-PLATFORM-FIRST-REPLY | 交叉评审 D2-PLATFORM-FIRST-REPLY（实现分支 agent/dot/d2-platform-first-reply，#274） | review | P2 | D2-PLATFORM-FIRST-REPLY |  |  |  |  |
| XR-FIX-ENG-10 | 交叉评审 FIX-ENG-10（修复 claude、原实现 gemini → 评审须为 codex）：令牌哈希登记与漂移检测 | review | P2 | FIX-ENG-10 |  |  |  |  |
| XR-FU-M-J5-B-TAIL | 交叉评审：FU-M-J5-B-TAIL 租户导出 L1-L7 余项治理 | review | P2 |  |  |  |  |  |
| XR-FU-M-J5-G-TAIL | 复核租户流程的重试归属与审计（PR #114 补登） | review | P2 |  |  |  |  |  |
| FIX-M-I6-DNS-B | Webhook DNS 复核低级余项：setServers 失败后不缓存解析器实例；Resolver 设 timeout/tries 并给投递整体 deadline、每租户 Webhook 数量上限；NAT64 自定义前缀可配置拒绝；发送器契约写明只连 pinnedIps 且按原主机名做 SNI 与证书校验 | fix | P3 | FIX-M-I6-DNS |  |  |  |  |
| FU-M-J5-G-TAIL | FIX-M-J5-G 预审余低：写结果前判废时外部已停而映射 ACTIVE 需补恢复或留可重试步骤；步骤 started_at 仍为事务开始时间；重放删除首次复核抛错、复核成功后再现残留、本轮补删失败时补写 provision_run 与 last_error（先由非实现方补锁定测试） | fix | P3 | FIX-M-J5-G |  |  |  |  |

## 外部阻塞（blocked）· 10

| ID | 标题 | 类型 | 优先级 | 依赖 | 模块 | 认领者 | 证据 | 检查点 |
|---|---|---|---|---|---|---|---|---|
| A7-TICKET-SCREENSHOT-PG | Dot2：普通工单首条消息关联已验证截图（待私有暂存服务提供可核验归属和验证结果的截图引用后再解阻；不得用外链或自报元数据代替。） | feature | P1 | FRZ-04、FRZ-09、PKG-15、PKG-18 | A7 |  |  |  |
| ENG-14 | 调度器 v2：各自分支传输（云端会话只推自己的分支、本地机器推 worker/ 分支）与本地顶替总控（所有者 2026-11-29 15:36Z 在决策卡选“改用 GitHub 原生加开源 Action”：自写的各自分支传输停用、不合入，由 ENG-15 取代。代码与锁定测试保留在提交 fecf032 备查，安全复查 C1–C9 随之作废。） | feature | P1 |  |  |  |  |  |
| ENG-16 | 测试服务器自动部署：合并到 main 后经 GitHub Actions SSH 部署后台与数据库（等 FIX-ENG-16（含所有者在服务器与仓库设置里的操作）） | infra | P1 |  |  |  | TR-000179 |  |
| ENG-18 | 跨分支领取锁：eng-claims 分支原子领取、next 过滤已领与已开 PR、领取过期（等 FIX-ENG-18） | infra | P1 |  | ENG |  | TR-000180 |  |
| FIX-M-I6 | 修复 M-I6 交叉评审发现：日志脱敏改白名单与凭据检测、上传与 SSRF 防护接入真实路径并防绕过、SLO 与限速拒绝非法输入、供应链扫描进 CI（先由非实现方补锁定测试）（等 FIX-M-I6-E） | fix | P1 | XR-M-I6 |  |  | TR-000164、TR-000165、TR-000166 |  |
| FIX-M-I6-C | M-I6 余项：未注入解析器时 CRM Webhook 默认解析复核（需所有者批准解锁 pkg32 锁定测试）、growth-ops 带固定 IP 的出站 fetch、PDF 压缩对象流里的 /JS 检测（等 FIX-M-I6-C-R2） | fix | P3 | FIX-M-I6-B |  |  | TR-000189 |  |
| FIX-M-J3 | 修复 M-J3 交叉评审发现：视觉回归加入库基线、模型评估与注入层去恒真、模块覆盖按验收条目对账、如实标注内存实现（先由非实现方补锁定测试）（等 FIX-M-J3-B） | fix | P1 | XR-M-J3 |  |  | TR-000177 |  |
| FIX-M-J5-D | 补 M-J5 余项：J5-09 保留期到期清理逐系统执行留记录；J5-05 14 天闸门改用有来源的上游发布时间、锁定时间由数据库记录（XR-FIX-M-J5-D 交叉评审发现中级问题，待修复） | fix | P1 | FIX-M-J5-B |  |  | TR-000205 |  |
| FU-M-J4-BOOT | 启动守卫 assertBootEnvironmentFromConfig 接入商户后台等生产启动路径（等 FIX-M-J4-BOOT-B） | fix | P1 | FRZ-09 |  |  | TR-000206 |  |
| M-I6 | 模块 I6 可观测性、备份与安全工程（R1，11 个功能点）（等 FIX-M-I6 修完交叉评审发现后再回到 passed） | module | P1 | FRZ-04、FRZ-05、FRZ-06 | I6 |  | TR-000147 |  |

## 等待依赖（pending）· 52

| ID | 标题 | 类型 | 优先级 | 依赖 | 模块 | 认领者 | 证据 | 检查点 |
|---|---|---|---|---|---|---|---|---|
| ADM-ADMIN-PLAYWRIGHT-AUDIT | 商户后台 1440x900 与 390x844 真实 Chromium Playwright 全路由审计与静态资源/CSP 修复 | fix | P1 | ADM-UI、ADM-DESK-OPS、ADM-DESK-CATALOG、ADM-DESK-SALES | ADM |  |  |  |
| ADM-AUTOMATION-KILL-SWITCH-UI | 全局自动化一键停止开关与询盘提醒启用回执（UI-DX-22 / GALL·GKEEP·GALLOFF·EAON） | feature | P1 | ADM-DESK-OPS、ADM-INQUIRY-ESCALATION | H6 |  |  |  |
| ADM-CONTENT-F04-MOUNT | 商户后台按需挂载 F04 询盘通知恢复 8 态面板与 CT 产品内容工作台 6 态面板 | feature | P1 | ADM-CONTENT-F04-STATES | D3 |  |  |  |
| ADM-DESK-CATALOG | 商户后台桌面业务页第 2 组：产品（D09/D24）、资料与事实（D10/D36）、素材（D11） | feature | P1 | ADM-UI-PRIMITIVES | B4 |  |  |  |
| ADM-DESK-OPS | 商户后台桌面业务页第 3 组：营销（D12–D15）、钱包与用量（D17/D30）与设置（D18–D20/D27/D28） | feature | P1 | ADM-UI-PRIMITIVES |  |  |  |  |
| ADM-FACTS-COPY-2FA-UI | 修复 /facts 演示文案并补齐 /settings 两步验证 TOTP 与恢复码交互 UI | feature | P1 | ADM-DESK-OPS、ADM-DESK-CATALOG |  |  |  |  |
| ADM-MOBILE-BOTTOM-SHEETS | 手机底部操作弹层原语 ActionSheet 与 OG08/OG09/OG10 业务弹层（UI-OV-05） | feature | P1 | ADM-UI、ADM-MOBILE-M06-M13 | C5 |  |  |  |
| ADM-NOTIFY-PREFS-EDIT-UI | 商户后台个人免打扰编辑器与 14 项通知事件渠道矩阵（UI-DX-07） | feature | P1 | ADM-SETTINGS-INQUIRY-PREFS | A6 |  |  |  |
| ADM-PARSE-JOB-PROGRESS-UI | 开通向导资料抽取进度与仅重试失败页工作台（UI-DX-11 / W1–W8） | feature | P1 | ADM-MOBILE-SEO-ONBOARDING、ADM-ONBOARDING-RESUME | B1 |  |  |  |
| C1-MOTION | 买家站动效层：Site Motion 变量与 8 个动效预设落 CSS，motion/embla/photoswipe/countup 接入渲染器，减少动态效果兜底；预算按 C7-08 两级（首屏 70 KB + 延迟动效层 120 KB） | feature | P1 | C1-BLK2 | C1 |  |  |  |
| D1-DETAIL-PRODUCT-CONTEXT | 让商户能识别买家在商品详情页询价的具体商品 | fix | P1 | D1-PUBLIC-INQUIRY-TARGET-READ-PG、PKG-10、PKG-14、PKG-16 | D1 |  |  |  |
| D1-DURABLE-RECEIPT-CONTRACT | 联验三步询盘经同源 Worker 落库后的隐私保护回执 | feature | P1 | D1-PUBLIC-INQUIRY-TARGET-READ-PG、D1-PUBLIC-INQUIRY-INSERT-PG、D1-INQUIRY-FLOW-RECEIPT-UI | D1 |  |  |  |
| M-D2 | 模块 D2 询盘收件箱（R1，12 个功能点） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-D1 | D2 |  |  |  |
| M-D3 | 模块 D3 回复助手与邮件通道（R1，11 个功能点） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-D2、M-H1 | D3 |  |  |  |
| M-I2 | 模块 I2 信任与安全（R1，8 个功能点） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-I1 | I2 |  |  |  |
| M-I5 | 模块 I5 合规运营（R1，14 个功能点） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-I1 | I5 |  |  |  |
| OPS-KYB-PROCESSING-API-WIRE | 挂载平台运营台企业验证乐观锁复核与 O30/O46 数据处理活动登记簿 PostgreSQL HTTP API 路由 | feature | P1 | OPS-MIG-KYB-CASE-VERSION、OPS-MIG-PROCESSING-ACTIVITY | I1 |  |  |  |
| OPS-LAUNCH-POLISH | 运营台上线前深度审计与交互/无障碍/双视口 Playwright 打磨（/login、12 屏工作台、租户与工单详情） | feature | P1 | OPS-FULL-CONSOLE-SLICE、OPS-O05-O43-DETAILS | I1 |  |  |  |
| QUOTE-PAY-AC-AFTER-STATES | 买家售后段：订单进度 12 态模板、五阶段里程碑与脱敏运单、无损退款与确认单 PDF、争议隐私剥离与尾款四态（UI-PAY-04） | feature | P1 | QUOTE-PAY-AC-OUTCOME-STATES | E4 |  |  |  |
| REFERRAL-ADMIN-UI | 商户后台：我的推荐码、分享链接与返利收益 | feature | P1 | REFERRAL-SHARE-ACCRUAL | I7 |  |  |  |
| REFERRAL-DB | 迁移 1015：推荐码、推荐关系、返利比例历史、计提、发放与钱包 REFERRAL_CREDIT 分录 | feature | P1 | REFERRAL-SPEC | I7 |  |  |  |
| REFERRAL-OPS-CONFIG | 运营台：返利比例配置（带生效时间与原因）与推荐关系、收益列表 | feature | P1 | REFERRAL-SHARE-ACCRUAL | I1 |  |  |  |
| REFERRAL-SHARE-ACCRUAL | 推荐返利仓储：注册绑定、按实际消耗计提与冲回、发放入推荐人钱包、商户与运营读模型 | feature | P1 | REFERRAL-DB | I7 |  |  |  |
| REFERRAL-SIGNUP-OPEN | 注册开通接入推荐码绑定（注册不再需要邀请码，推荐码选填） | feature | P1 | REFERRAL-SHARE-ACCRUAL | A1 |  |  |  |
| RENDERER-VISUAL-RTL-PLAYWRIGHT | 买家模板全主题/RTL/双视口 Playwright 视觉与触控目标审计修复 | feature | P1 | C1-BLK2、C1-MOTION-LAYER | C1 |  |  |  |
| WWW-JOIN-OPEN-SIGNUP | 官网 /join：不再要求邀请码，推荐码选填，支持 ?ref=CODE 预填 | feature | P1 | REFERRAL-SPEC | I7 |  |  |  |
| WWW-LAUNCH-POLISH | 官网（apps/www）上线前体验打磨、RFC 9116 security.txt 与 Playwright 双视口验收 | feature | P1 | WWW-FULL-PAGES-SLICE、WWW-W08-ACTION-LEGAL | I7 |  |  |  |
| XR-B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4 | 独立交叉评审 B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4（企业数字替代确认联动档案、待同步清单与编辑器预检） | review | P1 | B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4 | B3 |  |  |  |
| XR-CT-ASSET-UPLOAD-FOLDERS | 独立交叉评审 CT-ASSET-UPLOAD-FOLDERS（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 | CT-ASSET-UPLOAD-FOLDERS | CT |  |  |  |
| XR-FIX-INBOX-C3-PUCK-DND | 交叉评审 FIX-INBOX-C3-PUCK-DND：分片台账越级 task_set passed 拦截与被隔离分片清理（实现分支 agent/gemini-fix-inbox-c3-puck-dnd） | review | P1 | FIX-INBOX-C3-PUCK-DND |  |  |  |  |
| XR-FIX-INBOX-D1-FORM-TRANSPORT | 交叉评审 FIX-INBOX-D1-FORM-TRANSPORT：分片台账 task_set 状态流转守卫与被隔离分片清理（实现分支 agent/gemini-fix-inbox-d1-form-transport） | review | P1 | FIX-INBOX-D1-FORM-TRANSPORT |  |  |  |  |
| XR-FIX-POLICY-CONCURRENCY | 交叉评审 FIX-POLICY-CONCURRENCY：agents-policy.yml 按 PR 并发去重（实现分支 agent/gemini-fix-policy-concurrency） | review | P1 | FIX-POLICY-CONCURRENCY |  |  |  |  |
| XR-QUOTE-PAY-AC-CHECKOUT-STATES | 独立交叉评审 QUOTE-PAY-AC-CHECKOUT-STATES（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 | QUOTE-PAY-AC-CHECKOUT-STATES | C7 |  |  |  |
| XR-QUOTE-PAY-AC-QUOTE-STATES | 独立交叉评审 QUOTE-PAY-AC-QUOTE-STATES（实现 gemini-agy2 → 评审 gemini-agy4） | review | P1 | QUOTE-PAY-AC-QUOTE-STATES | C7 |  |  |  |
| ADM-DESK-SALES | 商户后台桌面销售组 3 页（询盘 D02/D33、客户 D03/D25、报价与收款 D04/D23） | feature | P2 | ADM-UI-PRIMITIVES |  |  |  |  |
| ADM-EDITOR-TOKENS-V2 | Puck 编辑器覆盖层硬编码色值改用设计令牌变量 | fix | P2 | DS-DESIGN-TOKENS-PKG |  |  |  |  |
| ADM-UI-TOKENS-SYNC | 三端令牌/7档字号/浮层动效统一、全站 Button 按下态与 Edge instrumentation 守卫 | fix | P2 | FRZ-09、ADM-UI、ADM-UI-BUTTON-PRESSED |  |  |  |  |
| CH-6 | 主链路 6：签授权到内容计划到过闸门到发帖（沙箱）（端到端） | chain | P2 | M-B2、M-B3、M-B4、M-B5、M-B6、M-B7、M-F1、M-F2、M-F3、M-F4、M-H1、M-H2、M-H5、M-H6、M-I3、M-J3 |  |  |  |  |
| CH-7 | 主链路 7：报价到收款到对账到退款（沙箱）（端到端） | chain | P2 | M-A6、M-D1、M-D2、M-D3、M-E1、M-E2、M-E3、M-E4、M-J3 |  |  |  |  |
| FU-M-I6-PDF-NORMALIZE | 上传 PDF 在沙箱里用 pdf.js 或 qpdf 规范化（解对象流、全部过滤器与预测器）后再做主动内容检查，取代 net-safety 的启发式扫描 | fix | P2 | FIX-M-I6-C |  |  |  |  |
| FU-M-J5-D-TAIL | XR-FIX-M-J5-D 低级余项：删除拒绝进行中的 PURGE（L1）、导出收尾复查 PURGE（L2）、同号并发清理返回 busy 或 AppError（L3）、截止按 UTC 计算（L4）、chatwoot 清理后同键再开会话新建（L5）、未登记保留期的系统报错（L6）、purgedCount 注释与 UV（L7）、接例行清理调度（L8）（先由非实现方补锁定测试） | fix | P2 | FIX-M-J5-D |  |  |  |  |
| M-D4 | 模块 D4 客户与线索（R2，7 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-D2 | D4 |  |  |  |
| M-D5 | 模块 D5 站点 AI 客服（R2，9 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-D2、M-H4 | D5 |  |  |  |
| M-E1 | 模块 E1 报价单与形式发票（R2，11 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-D4、M-B4 | E1 |  |  |  |
| M-E3 | 模块 E3 收款单与里程碑（R2，10 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-E1、M-E2 | E3 |  |  |  |
| M-E4 | 模块 E4 对账、退款与争议（R2，6 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-E3 | E4 |  |  |  |
| M-F2 | 模块 F2 内容计划（R2，9 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-F1、M-B2、M-H1 | F2 |  |  |  |
| M-F3 | 模块 F3 自动发布与闸门（R2，16 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-F2、M-H6 | F3 |  |  |  |
| M-G2 | 模块 G2 询盘漏斗与归因（R2，5 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-D2、M-G1 | G2 |  |  |  |
| M-G3 | 模块 G3 社媒效果回流（R2，5 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-F3 | G3 |  |  |  |
| M-G4 | 模块 G4 经营周报（R2，5 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-G2 | G4 |  |  |  |
| M-H7 | 模块 H7 经营助手（对话入口）（R2，8 个功能点） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-H4、M-D2 | H7 |  |  |  |

## 已通过（passed）· 19

| ID | 标题 | 类型 | 优先级 | 依赖 | 模块 | 认领者 | 证据 | 检查点 |
|---|---|---|---|---|---|---|---|---|
| A6-INQUIRY-ESCALATION-THRESHOLDS-PG | 保存租户询盘提醒与升级时限（PR #267 补登） | feature | P2 |  | A6 |  | TR-000288、TR-000289 |  |
| A6-MAIL-SUBJECT-LOCALE | 邮件通知使用已渲染的本地化标题（PR #220 补登）（PR #220 已合入并具通过证据） | feature | P2 |  | A6 |  | TR-000285 |  |
| B2-FACT-USAGE-SQL | 记录报价、回复、帖子对事实的引用（PR #125 补登）（PR #125 已合入并具通过证据） | feature | P2 |  | B2 |  | TR-000277 |  |
| B3-COMPANY-STORY-REVIEW-READ | 商户读取企业故事及确认时间（PR #237 补登）（PR #237 已合入并具通过证据） | feature | P2 |  | B3 |  | TR-000278 |  |
| C3-PUCK | 编辑器接 Puck（@puckeditor/core，MIT）：桌面三栏、换样式、整站样式、手机简易模式、AI 一句话修改预览与撤销 | feature | P1 | C1-VAR | C3 |  | TR-000219 |  |
| D2-PLATFORM-FIRST-REPLY | D2-05 正式平台回复交给发信方后记录询盘首响 | feature | P2 | FRZ-04、PKG-10、PKG-18 | D2 |  | TR-000274 |  |
| ENG-10 | Figma 项目文件、设计令牌与状态登记 | infra | P2 | ENG-01 |  |  | TR-000138、TR-000176 |  |
| ENG-21 | PR 门禁：会话自贴 agents:manual（3.17）与同 PR 登记新任务（3.18） | infra | P1 |  |  |  | TR-000273 |  |
| FIX-A6-CHANNEL-FALLBACK | 渠道传输异常时继续通知降级（PR #123 补登）（PR #123 已合入并具通过证据） | fix | P2 |  | A6 |  | TR-000275 |  |
| FIX-C3-PUCK | 修复 C3-PUCK 交叉评审问题：插槽必需区块递归收集、textOrFact 实例级 resolveFields、inlineAssets 样式转义与简易模式受控同步 | feature | P1 |  | C3 |  | TR-000261 |  |
| FIX-ENG-10 | 修复 ENG-10 交叉评审发现（2 中）：令牌源文件哈希与 recover 漂移检测、如实描述同步方式 | fix | P2 |  |  |  | TR-000175 |  |
| FIX-FRZ-07 | 修复 FRZ-07 交叉评审发现（6 中）：验收器校验原始输出、hyperswitch 复跑、加固参数拉起、按产品接口删除、子资源残留断言、独立测试 | fix | P2 |  |  |  | TR-000249 |  |
| FIX-G4-03-EVIDENCE | 周报数据不足时不编造建议（PR #127 补登）（PR #127 已合入 main） | fix | P2 |  | G4 |  | TR-000297 |  |
| FIX-IMG-CVE | 升级 infra/selfhosted 自托管镜像摘要，修掉 Trivy 报出的有修复版本的严重级漏洞（logto、litellm、lago、novu、chatwoot、trigger.dev、umami 等；按 J5 延迟升级并在所有者云主机验证） | fix | P1 | FIX-M-I6-CI |  |  | TR-000248 |  |
| FIX-M-I6-C-R2 | 修复 XR-FIX-M-I6-C 发现（高3 中3）：PDF 预测器逐变体预算前置防 4GiB OOM、残行还原、防 % 吞噬解码参数、/DecodeParms 字典边界与 /Fl 失败关闭；fetchPublicUrlPinned IPv6/::ffff: 规范化比对（先由非实现方补锁定测试） | fix | P1 | XR-FIX-M-I6-C |  |  | TR-000250 |  |
| FIX-M-J4 | 修复 M-J4 交叉评审发现：金丝雀状态机与遥测校验、三步变更校验去自报、启动守卫接入启动入口、如实标注内存模拟与 PGlite（先由非实现方补锁定测试） | fix | P1 | XR-M-J4 |  |  | TR-000178 |  |
| FU-M-J5-B-TAIL | XR-FIX-M-J5-B 低级余项：导出落成导出文件/对象存储并可按请求号取回（L1）、同号并发返回 busy 或 AppError（L2）、未完成时不返回 records（L3）、与开户/恢复互斥（L4）、按步骤续租（L5）、入口授权与审计记 requestedBy（L6）、导出哈希加盐或删除时处理与 last_error 脱敏（L7）（先由非实现方补锁定测试） | fix | P2 | FIX-M-J5-B |  |  | TR-000272 |  |
| XR-ENG-10 | 交叉评审 ENG-10（实现 gemini → 评审须为 claude 或 codex）：Figma 项目文件、设计令牌双向同步与 158 页状态账本登记 | review | P2 | ENG-10 |  |  | TR-000174 |  |
| XR-FRZ-07 | 交叉评审 FRZ-07 九个自托管开源系统真实容器拉起与租户隔离验证（实现 gemini → 评审须为 claude 或 codex） | review | P2 | FRZ-07 |  |  | TR-000173 |  |

## 已完成（completed）· 316

| ID | 标题 | 类型 | 优先级 | 依赖 | 模块 | 认领者 | 证据 | 检查点 |
|---|---|---|---|---|---|---|---|---|
| ADM-DEVICES-PASSKEYS-UI | 商户后台 /settings/devices 设备会话与通行密钥管理工作台（UI-DK-20 / P1）（已合入并通过 XR #1574） | feature | P1 |  | I1 |  | TR-000291 | CP-000387 |
| ADM-EDITOR-PUBLISH-PAGE-REVISION-GUARD | 编辑器发布准备必须匹配当前页面与已保存草稿版本（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-09、ADM-UI、PKG-18 | C6 |  | TR-000306 | CP-000387 |
| ADM-EDITOR-PUBLISH-RELEASE | 修复后台编辑器发布按钮未真实落库（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | C3 |  | TR-000307 | CP-000387 |
| ADM-INQ-PATCH-EVENTS-API | 商户询盘状态与备注 PATCH 接口及投递记录、事件时间线只读接口（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  |  |  | TR-000308 | CP-000387 |
| ADM-INQ-STUDIO-STATES | 商户后台：询盘双语回复工作台十子状态、三大真实业务动作闭环与分渠道送达恢复专页（UI-DK-02 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | D3 |  | TR-000309 | CP-000387 |
| ADM-INQUIRY-CATALOG-ACTIONS-WIRE | 询盘详情底部跟进动作、产品规格同步与报价单 PDF 预览实装（UI-DX-08/11 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | D2 |  | TR-000310 | CP-000387 |
| ADM-LOGIN-FACTOR-RECOVERY | 商户后台：登录第二因素动态码、一次性恢复码核验与 72 小时安全冷静期恢复申诉工作台（UI-AU-03 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | A1 |  | TR-000311 | CP-000387 |
| ADM-MOBILE-APPROVAL-AUTH-LOOP | 商户移动工作台审批流、站点状态快捷动作与登录态闭环（UI-MB-03..05 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I3 |  | TR-000312 | CP-000387 |
| ADM-MOBILE-HOME-WIRE | 商户首页实时待办计数、网站发布状态与单卡故障隔离（UI-MB-01，补登 #1244 已合入成果）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I3 |  | TR-000313 | CP-000387 |
| ADM-MOBILE-INQUIRY-DETAIL | 手机端 M02 真实询盘列表与 M03 询盘详情/双语回复/原生弹层认领（UI-MB-02）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | D2 |  | TR-000314 | CP-000387 |
| ADM-ONBOARDING-FACT-SWIPE | 开通向导免费版面解析结果预览与逐条确认事实工作台（UI-AU-15 / P1）（已合入并通过 XR #1559） | feature | P1 |  | I1 |  | TR-000292 | CP-000387 |
| ADM-ONBOARDING-RESUME-IMPORT | 开通向导断点续办、来源导入失败恢复与语种选择（UI-AU-14）（已合入并通过 XR #1552） | feature | P1 |  | A3 |  | TR-000293 | CP-000387 |
| ADM-ONBOARDING-STYLE-PREVIEW | 开通向导风格预览（A/B/C 方案、水印预览与版式切换，UI-AU-17a）（已合入并通过 XR #1553） | feature | P1 |  | A3 |  | TR-000294 | CP-000387 |
| ADM-OVERLAY-CONFIRM-DIALOG | 商户后台共用高危确认对话框原语与未保存离页/401守卫（UI-OV-01）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 | ADM-UI-PRIMITIVES | I3 |  | TR-000315 | CP-000387 |
| ADM-OVERLAY-TOAST-STEPUP | 商户后台全局 Toast 通知与高危动作二次验证弹窗原语（OG05 + OX01，对应 PR #1216）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I3 |  | TR-000316 | CP-000387 |
| ADM-PAYMENT-REQUEST-DETAIL-API | 收款单详情接口：水单、退款、争议四态（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  |  |  | TR-000317 | CP-000387 |
| ADM-PAYMENTS-LIST-DRAWER-UI | 商户后台收款请求列表、状态筛选与详情抽屉闭环（UI-DX-14 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | E3 |  | TR-000318 | CP-000387 |
| ADM-QUOTE-EDITOR-STATES | 商户后台：报价单详情编辑器无损 BigInt 计价、PDF 双类预览失败保留重试、409 版本冲突弹窗、旧版已替代台账与权限发送门禁（UI-DK-04a / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | E1 |  | TR-000319 | CP-000387 |
| ADM-QUOTE-PRICE-SOURCE-GUARD | 报价草稿价格来源守卫（F04）与移除硬编码贸易条款（UI-DX-13）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | LAUNCH-P0-ADMIN-CORE-WIRING、ADM-DESK-SALES | E1 |  | TR-000321 | CP-000387 |
| ADM-SETTINGS-TOTP-RECOVERY | 商户后台：两步验证（TOTP）真实绑定、纯本地 SVG 二维码与 10 个一次性恢复码专页（UI-AU-02 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | A1 |  | TR-000322 | CP-000387 |
| ADM-SIGNUP-VERIFY-TENANT | 商户后台：公开开户邮箱 6 位码核验、协议逐份勾选与建租户工作台（UI-AU-05b）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | A1 |  | TR-000323 | CP-000387 |
| ADM-UI | 后台接 shadcn/ui + Magic UI + motion，替换手写外壳组件 | feature | P2 | FRZ-09 | A2 |  | TR-000241、TR-000242 | CP-000374 |
| AUTH-MERCHANT-SESSION-FACTOR-PG | M-A1 商户真实身份会话、0105 auth_factor、恢复码与 login_event 接入 PG 仓储（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | A1 |  | TR-000324 | CP-000387 |
| B3-BRAND-VOICE-PG | 企业品牌语气 PostgreSQL 仓储（PR #124 补登）（已合入并通过 XR #1533） | feature | P2 |  | B3 |  | TR-000276 | CP-000387 |
| B3-COMPANY-WARRANTY-AFTER-SALES-PG | 原子保存质保与售后条款（PR #242 补登）（已合入并通过 XR #1551） | feature | P2 |  | B3 |  | TR-000280、TR-000281、TR-000282 | CP-000387 |
| BUYER-DSAR-IMPRINT | 买家站点：DSAR 分类型表单与脱敏回执、/legal 站点政策汇总页及 /imprint 法定披露模块化渲染器（UI-BY-03b / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | C10 |  | TR-000325 | CP-000387 |
| BUYER-FOOTER-I18N | 买家站页脚 Legal / Privacy / Report this site 按页面语言输出并指向 GET 举报页（UI-BY-04 收尾）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000326 | CP-000387 |
| BUYER-QUOTE-CHECKOUT-PG | 买家端 /_api/quote/:token 改读真库 PG 只读仓储并打通发布编译报价页闭环（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | E1 |  | TR-000327 | CP-000387 |
| BUYER-REPORT-FORM-RECEIPT | 买家站：三语 /report 合规举报表单、同源人机验证槽位、脱敏回执与零 /_api/* 死链守卫模块化渲染器（UI-BY-04 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | C10 |  | TR-000328 | CP-000387 |
| BUYER-WORKER-PUBLIC-ENDPOINTS-PG | 买家站 Worker 补齐 /_api/dsar、/_api/subscribe、/_api/payments/wire-slip 真库落表并修复页脚举报 GET 405（UI-BY-01..04 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | C10 |  | TR-000329 | CP-000387 |
| C1-VAR | 区块实例级样式 _variant：每个区块可单独换样式，AI 补丁可改样式（换样式与 AI 改样式的底座）（XR-C1-VAR APPROVED（docs/engineering/reviews/C1-VAR-cross-review.md，TR-000202）） | feature | P1 |  | C1 |  | TR-000191、TR-000192、TR-000193 | CP-000268 |
| C3-PUCK-B | 编辑器第二刀：整站样式面板（主题变量实时预览）、AI 一句话修改（经 ai-gateway，预览后应用、可撤销）、Puck 自带界面文字本地化（overrides）、页面草稿入库并按会话租户读写、事实绑定从事实账本取（先由非实现方补锁定测试） | feature | P1 | C3-PUCK |  |  | TR-000220 | CP-000346 |
| C3-PUCK-C | 编辑器第三刀：整站样式面板（主题变量实时预览）、AI 一句话修改（经 ai-gateway，预览后应用、可撤销）、Puck 自带界面文字本地化（overrides）（先由非实现方补锁定测试） | feature | P1 | C3-PUCK-B |  |  | TR-000221 | CP-000347 |
| C6-PUBLISH-FACT-EXPIRY-UTC | 让数据库发布质检与编辑器使用同一 UTC 事实到期规则（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-03、FRZ-04、FRZ-05 | C6 |  | TR-000330 | CP-000387 |
| CH-1 | 主链路 1：注册到发布（端到端）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | M-A1、M-A2、M-A3、M-A4、M-A5、M-A7、M-B1、M-B2、M-B3、M-B4、M-B5、M-B6、M-B7、M-C1、M-C2、M-C3、M-C4、M-C5、M-C6、M-C7、M-C8、M-C9、M-C10、M-H1、M-H2、M-H3、M-H4、M-H5、M-H6、M-I3、M-I4、M-J3 |  |  | TR-000456 | CP-000387 |
| CH-2 | 主链路 2：入账到扣费到对账（端到端）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | M-A5、M-G1、M-H1、M-H5、M-I1、M-I2、M-I4、M-I5、M-I6、M-I7、M-J3 |  |  | TR-000457 | CP-000387 |
| CH-3 | 主链路 3：询盘到通知到回复（端到端）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | M-A6、M-C5、M-C6、M-C7、M-C8、M-C9、M-C10、M-D1、M-D2、M-D3、M-D5、M-H1、M-H5、M-J3 |  |  | TR-000458 | CP-000387 |
| CH-4 | 主链路 4：导入到确认到建站（端到端）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | M-A3、M-A4、M-A7、M-B1、M-B2、M-B3、M-B4、M-B5、M-B6、M-B7、M-C1、M-C2、M-C4、M-H1、M-H3、M-H4、M-H5、M-J3 |  |  | TR-000459 | CP-000387 |
| CH-5 | 主链路 5：停用一个租户，九个系统里的数据全部删除（端到端）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | M-A1、M-A2、M-A5、M-A6、M-D1、M-D2、M-D3、M-E1、M-E2、M-E3、M-E4、M-G1、M-H1、M-H2、M-H5、M-H6、M-I1、M-I2、M-I3、M-I4、M-I5、M-I6、M-I7、M-J3 |  |  | TR-000460 | CP-000387 |
| COMPILE-MERCHANT-FACTS-FULL-INPUT | 商户静态站点编译输入补齐真库分类、已确认证书、下载附件与 FAQ 完整映射（P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | C6 |  | TR-000331 | CP-000387 |
| D2-AUTO-ASSIGN-SQL | PostgreSQL 收件箱自动分配（PR #126 补登）（已合入并通过 XR #1628） | feature | P2 |  | D2 |  | TR-000283、TR-000284 | CP-000387 |
| D2-RETENTION-PREVIEW | 查看待清理询盘（只读）（PR #131 补登）（已合入并通过 XR #1640） | feature | P2 |  | D2 |  | TR-000295 | CP-000387 |
| DEPLOY-ACCESS-GATE-PAGE | 测试服官网去掉访问密码；admin./ops. 用访问密码网页替代浏览器 Basic Auth 弹窗（所有者 2026-12-18）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | J4 |  | TR-000332 | CP-000387 |
| DEPLOY-AUTOMERGE-HANDOFF-TEST | 接通自动合并后主线版本的受控测试服部署触发（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-04、PKG-25 | J4 |  | TR-000333 | CP-000387 |
| DEPLOY-B024-STOREFRONT-MOUNT | 测试服无损挂载 waimao-storefront.service、三段式域名分流与运行版本页面实测回执（B-024 / INIT_VERSION=6）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  | J4 |  | TR-000334 | CP-000387 |
| DOCS-UI-LAUNCH-REQUIREMENTS | 前端 UI 上线全量需求报告（Figma 4428 帧复核，197 个工作包基线，对应 PR #1237）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 |  | I3 |  | TR-000335 | CP-000387 |
| DOMAIN-C8-UI-WIRE | 域名工作台接真实 C8 后端接口、KYB T0/T1 门禁与 OX14 解绑回执闭环（UI-DK-08 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  |  |  | TR-000336 | CP-000387 |
| DSN-BLK | 网站组件库设计稿：39 类 172 种区块样式、6 套主题、10 行业 × 8 页模板、编辑器 6 屏、交互与动效（Figma） | feature | P1 |  | C1 |  | TR-000194 | CP-000260 |
| DSN-BLK3 | Figma：外贸特有买家站组件 B1–B18、缺的流程页（报价单查看、经销商审核、邮件模板）、阿拉伯语 RTL 版式、动效预设 | feature | P1 | DSN-BLK | C1 |  | TR-000209 | CP-000272 |
| DSN-SEO | Figma：后台 SEO 工作台（逐页标题描述与搜索预览、301、站点地图、结构化数据与 hreflang 状态、站长工具与收录数据、分享卡片、图片 alt 与性能体检、AI 搜索可见性） | feature | P1 |  | C9 |  | TR-000208 | CP-000272 |
| ENG-01 | 工程状态系统 CLI（tools/eng）：事件日志、任务与锁、证据、检查点、恢复、备份 | infra | P0 |  |  |  | TR-000044、TR-000110、TR-000111 | CP-000161 |
| ENG-02 | 恢复能力验收：十二个中断场景实测通过 | infra | P0 | ENG-01 |  |  | TR-000112、TR-000113 | CP-000164 |
| ENG-03 | 项目级恢复 Skills（八个） | infra | P0 | ENG-01 |  |  | TR-000008、TR-000048、TR-000114 | CP-000164 |
| ENG-04 | 会话 Hooks：启动时状态与恢复提示、压缩前与结束时自动检查点 | infra | P0 | ENG-01 |  |  | TR-000009、TR-000049、TR-000115 | CP-000164 |
| ENG-05 | 开发服务栈与本机 PostgreSQL 18（Preview 通道）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  |  |  | TR-000010、TR-000020、TR-000149 | CP-000387 |
| ENG-06 | 本地备份与恢复演练 | infra | P0 | ENG-01 |  |  | TR-000050、TR-000117、TR-000118 | CP-000164 |
| ENG-07 | 可复用的项目级 Workflows 与 Agent 规程 | infra | P1 | ENG-01 |  |  | TR-000045、TR-000116 | CP-000164 |
| ENG-08 | 统一验收脚本 tools/accept | infra | P1 | ENG-01 |  |  | TR-000051、TR-000119 | CP-000164 |
| ENG-09 | 持久化工程文档：PRD、ARCHITECTURE、API、DATABASE、SECURITY、TESTING、DEPLOYMENT、ACCEPTANCE | infra | P1 |  |  |  | TR-000046、TR-000055、TR-000057 | CP-000033 |
| ENG-11 | 多 Agent 交接一致性：注入全员实时进度、Gemini 钩子读真实状态、提交署名、测试锁入库 | infra | P0 |  |  |  | TR-000107、TR-000108、TR-000109 | CP-000157 |
| ENG-12 | 会话注入加文件级动态：未提交改动（文件、最后修改时间、任务锁持有者）与最近提交（谁改了哪些文件） | infra | P0 |  |  |  | TR-000128、TR-000129、TR-000130 | CP-000190 |
| ENG-13 | 云端为主的多AI调度器（conductor）：路由、额度冷却等重置、看门狗、每任务工作区、合并队列、四个模型驱动 | infra | P0 |  |  |  | TR-000131、TR-000132、TR-000133 | CP-000217 |
| ENG-15 | 多模型协作改走 GitHub 原生：任务同步成 Issue 并分派、PR 策略检查与 CI、合并后写回 .eng、Claude 定时任务与 Codex/Gemini Action 接入 | feature | P0 | ENG-13 |  |  | TR-000134、TR-000135 | CP-000217 |
| ENG-17 | 工位自驱 PR：策略检查认 agents-auto 标记，不再要求所有者贴 agents:manual（全部自动合并） | feature | P0 | ENG-15 |  |  | TR-000152 | CP-000260 |
| ENG-19 | 多人多 Claude 云端自动化：agents-policy 按仓库写权限放行、受保护路径分级、要求 eng-claims 领取记录、允许另一 Claude 会话做交叉评审（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | ENG-18 |  |  | TR-000181、TR-000304 | CP-000387 |
| ENG-22 | 无人值守自动化底座：分片台账 .eng/inbox/、main 自动归并与事件驱动自动合并（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  |  |  | TR-000290 | CP-000387 |
| ENG-23 | 防停工自愈层：PR 自动同步主线、失败诊断评论、24h 停滞标记与 Dot 熔断切轨规程（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | ENG-22 |  |  | TR-000337 | CP-000387 |
| ENG-24 | 制定 Mac Gemini App (carbon) 蜂群与服务器隔离工作区协同上线手册（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 |  |  |  | TR-000338 | CP-000387 |
| ENG-25 | Git 自动下发上线作战令（agy1/swarm 双 carbon 蜂群主攻 P0、dot1-5 收敛低难度）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 | FRZ-05 |  |  | TR-000339 | CP-000387 |
| ENG-25-AGY2-UI-DIRECTIVE | 新增无限额度 UI 前端总攻工位 agy2 的作战令、上岗手册与 ENG-25 档位 A 门禁路由（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 |  |  |  | TR-000340 | CP-000387 |
| ENG-27-DIRECTIVE-MULTI-AI-ROUTING | 升级 directive.mjs 角色路由与档位 A 门禁以支持多路扩容 agy3..N / swarm2+ / claude 无限并发蜂群（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  | J2 |  | TR-000341 | CP-000387 |
| ENG-DEPLOY-RECEIPT | 测试服部署回执：未执行不报成功，按目标提交核对迁移与健康结果（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | XR-ENG-16 | J4 |  | TR-000287 | CP-000387 |
| ENG-GITV2-AUDIT-RECONCILE | 总控逐项核对 Git-v2 租约、历史任务和工位状态（全量 Git-v2 台账对账与审计异常清零完成） | fix | P1 | FRZ-04、PKG-25 | J4 |  | TR-000461 | CP-000387 |
| ENG-LAUNCH-WAVE1-DISPATCH | 总控下发 P0→P1 全量任务池、多 AI 无限并发 carbon 蜂群作战令与新进 AI 接入矩阵（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 |  | J2 |  | TR-000342 | CP-000387 |
| ENG-WAVE4-6X-CARBON-DIRECTIVE | 升级总控作战令为 6 路 carbon 蜂群终局收口矩阵并开启部署五服务默认全探活（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 |  | J4 |  | TR-000343 | CP-000387 |
| ENG-WAVE4-LAUNCH-PLAN | 刷新 Wave 4 上线总控任务计划与六赛道作战令（对齐 bb865b03 源码真况）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 |  | J2 |  | TR-000344 | CP-000387 |
| FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY | 修复商户移动审批登录态的后台生产构建边界（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | I3 |  | TR-000345 | CP-000387 |
| FIX-AUTOMERGE-CONCURRENCY-CATCHUP | 修复 agents-automerge 并发队列取消导致双绿 PR 滞留的 GraphQL 补合机制（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000346 | CP-000387 |
| FIX-BUYER-PAGES-INQUIRY | 买家模板接入站点产物、三步询盘与演示站修正（P0-2/P0-3/P1-3）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-03、FRZ-04、FRZ-05 | C1 |  | TR-000347 | CP-000387 |
| FIX-C6-PUBLISH-LOCAL-SEED | 商户发布走 0440 状态机并在真库可用；本机演示租户种子数据（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-03、FRZ-04 | C6 |  | TR-000348 | CP-000387 |
| FIX-C6-PUBLISH-SPEC-PAGES | 修复商户发布落库快照混入编译期兜底 404 页导致 i3 发布回执锁测失败（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | C6 |  | TR-000349 | CP-000387 |
| FIX-CI-SHARDING-AND-POLICY-LEASE | agents-ci 锁测 3 分片并行提速并放宽开放 PR 同分支过期租约误拦（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | FRZ-05 | J3 |  | TR-000350 | CP-000387 |
| FIX-CLAIMS-GIT-V2-TIMEOUT | 修复 Git-v2 领取远端核对超时、bridge 写后回读延迟与 checkMany 串行拉取瓶颈（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000351 | CP-000387 |
| FIX-CLAIMS-MAILBOX-TIMEOUT | 提升 GitHub 连接器 mailbox 与 bridgeWrite 超时窗口（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000352 | CP-000387 |
| FIX-D1-ATTRIBUTION-TYPE-IMPORT | 恢复询盘归因类型导入，解除 CRM 主线类型检查回归（Dot3）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-08、PKG-12 | D1 |  | TR-000353 | CP-000387 |
| FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT | 收紧公开询盘的服务端核验与明确同意要求（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | D1 |  | TR-000354 | CP-000387 |
| FIX-ENG-16 | 修复 XR-ENG-16 发现：部署密钥放进只允许 main 的 Environment、初始化与日常部署分权（日常部署用户不可 sudo bash）、503 不再算部署成功、测试服禁放真实数据并随 B-017 调整档位（改 .github/ 与 infra/deploy/ 需所有者贴 agents:manual，sudoers 与 Environment 需所有者操作）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | XR-ENG-16 |  |  | TR-000253 | CP-000387 |
| FIX-ENG-18 | 修复 XR-ENG-18 发现：eng-claims 的 claims.json 解析失败时拒绝写入（claims_corrupt）、坏记录不让 next 报错、按 ID 只看自有属性（先由非实现方补锁定测试；改 tools/ 需所有者贴 agents:manual） | fix | P1 | XR-ENG-18 |  |  | TR-000237 | CP-000368 |
| FIX-ENG-19 | 修复 XR-ENG-19 发现：策略按真实合并树判路径（拒交叉合并）、保护 .npmrc/pnpm-workspace.yaml/pnpm-lock.yaml/.pnpmfile.cjs、验收确认锁定测试被执行、XR PR 只许改评审报告且编号须存在（先由非实现方补锁定测试；改 tools/ 与 .github/ 需所有者贴 agents:manual）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | XR-ENG-19 |  |  | TR-000252 | CP-000387 |
| FIX-ENG-25-POLICY-GATE | 修复 ENG-25 档位 A 硬门禁未在 github/cli.mjs policy() 实际调用的问题（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-05 | J1 |  | TR-000355 | CP-000387 |
| FIX-ENG-26-XR-GIT-V2-POLICY | 补齐 Git-v2 下 XR 交叉评审独立身份核验门禁（解锁 XR-* 评审 PR）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  | J2 |  | TR-000356 | CP-000387 |
| FIX-ENG-DEPLOY-RECEIPT | 测试服部署回执绑定目标提交实际迁移集合并统一两层健康判据（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | ENG-DEPLOY-RECEIPT | J4 |  | TR-000305 | CP-000387 |
| FIX-FRZ-06 | 修复 FRZ-06 交叉评审发现：档位默认 fail-open、staging 沙盒与默认键、跨租户写路由、退款与回调状态机、停用不生效、OTP 不限次（先由非实现方补锁定测试）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | XR-FRZ-06 |  |  | TR-000155、TR-000299 | CP-000387 |
| FIX-FRZ-06-AMT | 收款成功回调必须带金额和币种，缺失或不符一律拒收不入账（所有者 2026-12-03 裁定）：改已锁定旧用例 E3、CH-7 并启用 fix-frz06-round2 的 3 条跳过断言 | fix | P1 | FIX-FRZ-06 |  |  | TR-000184、TR-000185、TR-000188 | CP-000288 |
| FIX-FRZ-06-AMT-B | 收款金额裁定余项：适配器接口加实收金额币种并据此对账；对账 REFUNDED 分支核对金额币种且要求先成功；payment_event 库层要求成功事件带金额并比对（需真库验证） | fix | P2 | FIX-FRZ-06-AMT |  |  | TR-000243 | CP-000367 |
| FIX-FRZ-06-B | 修复 XR-FIX-FRZ-06 发现：未设 APP_PROFILE 时部署入口失败关闭（按 B-017 裁定）、建单 requestId 规范化、staging/production 拒公开种子与过短密钥（先由非实现方补锁定测试） | fix | P0 | XR-FIX-FRZ-06 |  |  | TR-000227 | CP-000349 |
| FIX-FRZ-09 | 修 FRZ-09 交叉评审 H1：生产构建漏设 APP_PROFILE 时商户后台按本机档位放开登录（改为启动即拒绝，失败关闭） | fix | P0 | FRZ-09 | A1 |  | TR-000210、TR-000211、TR-000212 | CP-000274 |
| FIX-GITHUB-API-RATELIMIT | 修复 GitHub Actions 速率耗尽风暴、错误掩盖与 Git-v2 兜底读取（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000357 | CP-000387 |
| FIX-HEALER-SHARDED-CI | 修复 agents-pr-healer 未识别分片 agents-ci.yml 子作业失败的诊断盲区（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000358 | CP-000387 |
| FIX-HEALER-STALE-TAKEOVER | 修复 agents-pr-healer 停滞草稿自刷 updated_at 秒摘除及 30 PR 截断漏洞（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000359 | CP-000387 |
| FIX-INBOX-BLOCKER-OWNER-GUARD | 保留所有者专属阻塞项的销项授权（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | J2 |  | TR-000360 | CP-000387 |
| FIX-INBOX-BLOCKER-RESOLVE | 分片台账 .eng/inbox/ 支持 blocker_resolve 阻塞项销项，避免直接修改全局台账冲突（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | J2 |  | TR-000361 | CP-000387 |
| FIX-LAUNCH-P0-TESTSERVER-STOREFRONT-B017-KEY | 修复 storefront-worker server-runtime B-017 签名密钥透传与 production 沙盒绕过（XR #1218 M1 + L1..L3）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | J4 |  | TR-000362 | CP-000387 |
| FIX-LOCKED-TESTS-CI-STABILITY | 将 CI 锁定测试分片内并发降为 1 并补齐 GitHub 失败摘要与注解诊断（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000363 | CP-000387 |
| FIX-M-I6-B | M-I6 修复后安全审查低级余项：多语言文件（PNG/PDF 夹 HTML/JS）、未知类型嗅探 HTML 覆盖不全、少量保留地址段（::ffff:0:/96、3fff::/20、5f00::/16、2001:2::/48、2001:10::/28、192.88.99.0/24）、Webhook 重复判定按规范化地址、拒绝明文 http 投递个人数据、投递被拦留审计、订单号与 00 开头数字被误遮、UUID 占位符注入、告警分级零宽与全角 | fix | P2 | FIX-M-I6 |  |  | TR-000170、TR-000171、TR-000172 | CP-000288 |
| FIX-M-I6-CI | M-I6 余项：供应链扫描（依赖与镜像漏洞、许可）接入 agents-ci，合规审计改为实际执行而非只查文件存在；改 .github/ 需所有者批准的 PR | fix | P2 | FIX-M-I6 |  |  | TR-000187 | CP-000288 |
| FIX-M-I6-CI-B | 供应链 CI 余项：Semgrep 与 Trivy 扫描器镜像改为 @sha256 锁定、Semgrep 规则 vendor 进仓库；合规审计接线核对加固（shell 注释、字符串、\|\| true、continue-on-error、if: false、--skip、gate:audit required:false 等绕过），当前仅为启发式核对 | fix | P2 | FIX-M-I6-CI |  |  | TR-000245 | CP-000369 |
| FIX-M-I6-DNS | CRM 出站 Webhook 未注入解析器时默认经 8.8.8.8 做 DNS 解析复核、解析失败或空即拒（所有者 2026-12-03 裁定并批准解锁 pkg32-a6-d2-d3-d4 测试注入解析器后重锁） | fix | P1 | FIX-M-I6 |  |  | TR-000186 | CP-000288 |
| FIX-M-I6-E | 修复 XR-FIX-M-I6 发现：日志脱敏改白名单（姓名、地址、证件号、IBAN 等不进日志）、对象键名与 requestId/traceId 等字段清洗、第二个 security.txt 生成函数防注入（先由非实现方补锁定测试） | fix | P1 | XR-FIX-M-I6 |  |  | TR-000214、TR-000216 | CP-000308 |
| FIX-M-I6-F | FIX-M-I6-E 安全预审低级余项：Date 与 Error.name 绕过白名单、requestId/traceId 只校验格式不脱敏、日志函数抛错可能打断业务（tenantId 大小写不统一）、白名单键下数值与数组带出个人数据、非白名单对象标识符形键名保留、白名单字符串无总预算、Buffer/TypedArray 处理代价、renderWellKnownSecurityTxt 复用已加固的 renderSecurityTxt（先由非实现方补锁定测试） | fix | P3 | FIX-M-I6-E |  |  | TR-000244 | CP-000371 |
| FIX-M-J3-B | 修复 XR-FIX-M-J3 发现：guards 新增注入规则误报严重（删单词级中文规则、收紧英文共现条件、补正常外贸语料误报锁定测试，处理策略对齐 H5-02）、模型评估默认规则桩不得计为通过（判未验证并标注）、注入门禁改用留出语料并设误报率上限（先由非实现方补锁定测试） | fix | P0 | XR-FIX-M-J3 |  |  | TR-000246 | CP-000333 |
| FIX-M-J4-BOOT-B | 修复 XR-FU-M-J4-BOOT 发现：NODE_ENV=production 必须显式设 APP_PROFILE 并放进共用守卫，admin/www/ops 统一（中-1）；守卫失败后 Node 运行时记日志并退出进程、补回指南说明（低-1）；ADAPTER_MODE 去首尾空白与 APP_PROFILE 口径一致（低-2）；环境配置篡改统一抛 precondition_failed（低-3）（先由非实现方补锁定测试） | fix | P1 | XR-FU-M-J4-BOOT |  |  | TR-000236 | CP-000364 |
| FIX-M-J5 | 修复 M-J5 交叉评审发现：开户、停用、删除按租户和动作核对已有步骤（跨租户串用删除凭证）、删除逐系统复核、外部副作用改工作流、补导出与保留期清理、14 天闸门用真实发布时间（先由非实现方补锁定测试）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | XR-M-J5 |  |  | TR-000160、TR-000302 | CP-000387 |
| FIX-M-J5-B | 补 M-J5 余项：J5-09 导出与保留期到期清理逐系统执行留记录（适配器加导出接口），J5-05 的 14 天闸门改用有来源的上游发布时间、锁定时间由数据库记录（先由非实现方补锁定测试） | fix | P1 |  |  |  | TR-000204 | CP-000298 |
| FIX-M-J5-F | 修复 XR-FIX-M-J5 发现：开户遇已停用租户拒绝（须显式 RESUME）、停用取租户锁并拒绝进行中的开户与恢复、重放已完成删除也复核外部状态（先由非实现方补锁定测试） | fix | P0 | XR-FIX-M-J5 |  |  | TR-000213、TR-000215 | CP-000294 |
| FIX-M-J5-G | 修复 XR-FIX-M-J5-F 低级发现：停用结果路径补作废检查（A）、先后判断改用取锁后的 clock_timestamp 或单调序列（B）、补停失败留审计与可区分返回（C）、重放删除复核补删写 provision_run 与审计（F）（先由非实现方补锁定测试） | fix | P2 | XR-FIX-M-J5-F |  |  | TR-000232 | CP-000363 |
| FIX-UI-PR-POLICY-GATE | 放宽纯 UI 与 UI 文档 PR 的门禁误拦（缺失 Git-v2 租约与后端 P0 硬门禁）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000364 | CP-000387 |
| FIX-VERIFY-LOCKED-TESTS-BATCH-SIZE | 缩小 verify:locked-tests 单批分片规模（80→30），解除 P0 PR #1222 45m 批次超时阻塞（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | FRZ-05 | J3 |  | TR-000365 | CP-000387 |
| FIX-VERIFY-LOCKED-TESTS-BUDGET | 提升 verify:locked-tests 步骤与单批超时预算，解除 P0 与主干 PR 的 CI 35m/15m 超时阻塞（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | FRZ-05 | J3 |  | TR-000366 | CP-000387 |
| FIX-VERIFY-LOCKED-TESTS-REPORT | 补齐 verify:locked-tests 非零退出实际失败文件与断言详情报告（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  | J3 |  | TR-000367 | CP-000387 |
| FIX-VERIFY-LOCKED-TESTS-TIMEOUT | 优化 verify:locked-tests 分片并发执行与超时预算，解除 CI 20 分钟超时阻塞（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | FRZ-05 | J3 |  | TR-000368 | CP-000387 |
| FRZ-01 | 单仓骨架与工具链（pnpm 工作区、TypeScript、Biome、Vitest、Turborepo） | freeze | P0 |  | J1 |  | TR-000001、TR-000002 | CP-000001 |
| FRZ-02 | 规格导入 docs/spec（J2-01、J2-02） | freeze | P0 |  | J2 |  | TR-000003 | CP-000001 |
| FRZ-03 | 数据访问层与迁移器 packages/db（PG 与 PGlite 双驱动、带租户上下文的事务） | freeze | P0 | FRZ-01 | J1 |  | TR-000122、TR-000123、TR-000124 | CP-000171 |
| FRZ-04 | 数据模型按方案 §6 改到位：全部新表、修改、行级安全与隔离测试（统一验收 78/78（TR-000136）、检查点 CP-000199） | freeze | P0 | FRZ-03 |  |  | TR-000136、TR-000137 | CP-000199 |
| FRZ-05 | 共享结构定稿：站点配置、事实引用、领域事件、内部接口的类型 | freeze | P0 | FRZ-01 |  |  | TR-000038、TR-000039、TR-000040 | CP-000022 |
| FRZ-06 | 外部系统的适配器接口，各带 builtin 与 sandbox 实现的骨架（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | freeze | P0 | FRZ-04、FRZ-05 | J5 |  | TR-000144、TR-000145、TR-000298 | CP-000387 |
| FRZ-07 | 九个自托管开源系统的部署定义与最小验证（infra/）（FRZ-07 与 FIX-FRZ-07 均已合入评审闭环） | freeze | P2 | FRZ-06 | J5 |  | TR-000151、TR-000296 | CP-000387 |
| FRZ-08 | 质量门禁：类型检查、规范检查、测试、许可闸门、密钥与依赖扫描（J3、J5-02） | freeze | P0 | FRZ-01 | J3 |  | TR-000102、TR-000103、TR-000104 | CP-000138 |
| FRZ-09 | 应用骨架：商户后台、官网、运营台、买家站点、渲染器；界面基础与中英文文案（XR-FRZ-09 APPROVED（docs/engineering/reviews/FRZ-09-cross-review.md，TR-000198）） | freeze | P0 | FRZ-03、FRZ-05 |  |  | TR-000047、TR-000153 | CP-000266 |
| FU-EDITOR-PREVIEW-KEY | editor-engine 预览令牌改按档位取键：去掉公开默认键 default-editor-preview-hmac-key，用 resolvePackageSigningKey 加 deriveSigningKey(master,'editor-preview')，local-server 组装处传入（先由非实现方补锁定测试） | fix | P1 | FU-FRZ-06-SEEDS |  |  | TR-000229 | CP-000352 |
| FU-ENG-17-DOCS | ENG-17 评审余项：AGENTS-ON-GITHUB 3.15 急停与 3.14/3.16 表述更新、claude-auto-routine 受保护路径清单补全、plan.mjs autoProblems 标注已废弃不得接入 policy | fix | P3 | XR-ENG-17 |  |  | TR-000238、TR-000239 | CP-000373 |
| FU-FRZ-06-SEEDS | 其他包的签名键统一按档位取：trade-payments、site-engine、webhooks-and-channels、storage-and-media 在 staging/production 缺密钥时不再退回各自的公开种子，统一经 resolveHmacKeyMaterial（先由非实现方补锁定测试） | fix | P1 | FIX-FRZ-06-B |  |  | TR-000228 | CP-000351 |
| FU-FRZ-09-A | FRZ-09 交叉评审低级余项：适配器验证码挑战表清理过期与设上限、后台会话表回收、renderer CLI 拒绝符号链接越界（先由非实现方补锁定测试） | fix | P2 | XR-FRZ-09 |  |  | TR-000203 | CP-000372 |
| FU-HMAC-CTRL-CHARS | resolveHmacKeyMaterial 统一拒绝含控制字符（含 NUL 尾缀）的签名密钥；perf-and-chaos drills 创建编辑器时传派生的 editor-preview 子密钥 | fix | P2 | FU-EDITOR-PREVIEW-KEY |  |  | TR-000230 | CP-000362 |
| FU-SITESPEC-PATCH-SIZE | sitespec applyPatch/applyGuardedPatch 逐条规模上限：重复 copy 可指数膨胀拖垮进程（site-engine patch-and-seo、domain-health-and-batch-patch 调用）；限制区块数与序列化长度或禁止自包含 copy（先由非实现方补锁定测试） | fix | P1 | C3-PUCK-C |  |  | TR-000247 | CP-000353 |
| J4-DEPLOY-MIGRATION-PROOF | 测试服部署后离线对账：按目标提交核对迁移回执和完整已应用清单（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | ENG-DEPLOY-RECEIPT、J4-MIGRATION-UPGRADE-PREFLIGHT |  |  | TR-000369 | CP-000387 |
| J4-MIGRATION-UPGRADE-PREFLIGHT | 测试服发布前：只读核验保留库迁移清单与目标版本能否顺序前滚（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | FRZ-03 | J4 |  | TR-000286 | CP-000387 |
| LAUNCH-P0-ADMIN-CORE-WIRING | 商户后台核心操作页（开通向导、商品与事实账本、站点发布台、询盘收件箱与回复、报价收款）接入真实 PostgreSQL API（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 | FRZ-04、FRZ-05、FRZ-09 | C3 |  | TR-000320 | CP-000387 |
| LAUNCH-P0-INQUIRY-WORKER-PG | 打通买家站 storefront-worker 询盘/举报直连真库 acceptPublicInquiryInDb → 商户收件箱与回复闭环（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | FRZ-04、FRZ-05、PKG-14 | D1 |  | TR-000370 | CP-000387 |
| LAUNCH-P0-PUBLISH-ATOMIC-EDGE | 打通后台发布 DB 事务与静态产物编译上传原子性闭环（默认发布目标、失败保留旧版 V1、重试逐字节一致）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | FRZ-04、FRZ-05、FRZ-09 | C6 |  | TR-000371 | CP-000387 |
| LAUNCH-P0-TESTSERVER-STOREFRONT | 补齐测试服 renderer + storefront-worker 运行入口、健康探针与同版端到端验收（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | FRZ-09、PKG-14、PKG-16 | J4 |  | TR-000372 | CP-000387 |
| LAUNCH-REAL-PG-E2E | 测试服部署回执核验与真库 PostgreSQL 18.7 双主链路端到端验收（LAUNCH-GAP 路径 ①②③）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | FRZ-04 |  |  | TR-000373 | CP-000387 |
| LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT | 测试服同提交 SHA 双服务（waimao-admin + waimao-storefront）真机 PG 18.7 + Playwright 端到端验收回执（P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 |  | J4 |  | TR-000374 | CP-000387 |
| LEGAL-RESIGN-GATE-ENFORCE | 协议版本与接受记录落库并在发布前强制校验（UI-AU-06 前置）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  |  |  | TR-000375 | CP-000387 |
| M-A1 | 模块 A1 注册与登录（R1，15 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、FRZ-09 | A1 |  | TR-000425 | CP-000387 |
| M-A2 | 模块 A2 组织、成员与权限（R1，9 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A1 | A2 |  | TR-000426 | CP-000387 |
| M-A3 | 模块 A3 自助开通向导（R1，18 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B1、M-C2、M-A5 | A3 |  | TR-000436 | CP-000387 |
| M-A4 | 模块 A4 企业验证与信任分级（R1，13 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | A4 |  | TR-000437 | CP-000387 |
| M-A5 | 模块 A5 钱包与按量计费（R1，24 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | A5 |  | TR-000435 | CP-000387 |
| M-A7 | 模块 A7 帮助与支持（R1，7 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | A7 |  | TR-000438 | CP-000387 |
| M-B1 | 模块 B1 资料进件与解析（R1，15 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2、M-H2 | B1 |  | TR-000429 | CP-000387 |
| M-B2 | 模块 B2 事实账本（R1，14 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | B2 |  | TR-000427 | CP-000387 |
| M-B3 | 模块 B3 企业与品牌档案（R1，8 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2 | B3 |  | TR-000439 | CP-000387 |
| M-B4 | 模块 B4 产品信息管理（R1，13 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2 | B4 |  | TR-000440 | CP-000387 |
| M-B5 | 模块 B5 素材库（R1，9 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | B5 |  | TR-000441 | CP-000387 |
| M-B6 | 模块 B6 行业包：灯饰与小家电全品类（R1，15 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2 | B6 |  | TR-000430 | CP-000387 |
| M-B7 | 模块 B7 术语库与翻译记忆（R1，5 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2 | B7 |  | TR-000442 | CP-000387 |
| M-C1 | 模块 C1 站点配置与组件库（R1，9 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2、M-B6 | C1 |  | TR-000431 | CP-000387 |
| M-C2 | 模块 C2 AI 建站（R1，12 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C1、M-H1、M-H3 | C2 |  | TR-000434 | CP-000387 |
| M-C3 | 模块 C3 可视化编辑器（R1，15 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C1 | C3 |  | TR-000443 | CP-000387 |
| M-C4 | 模块 C4 AI 对话改站（R1，9 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C2 | C4 |  | TR-000444 | CP-000387 |
| M-C5 | 模块 C5 多语言与本地化（R1，8 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C1、M-B7 | C5 |  | TR-000445 | CP-000387 |
| M-C6 | 模块 C6 发布、版本与自动质检（R1，12 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C1 | C6 |  | TR-000446 | CP-000387 |
| M-C7 | 模块 C7 买家站点渲染与托管（R1，12 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C6 | C7 |  | TR-000447 | CP-000387 |
| M-C8 | 模块 C8 域名与证书（R1，13 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C7 | C8 |  | TR-000448 | CP-000387 |
| M-C9 | 模块 C9 搜索与 AI 搜索可见性（R1，8 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C7 | C9 |  | TR-000449 | CP-000387 |
| M-C10 | 模块 C10 合规组件与法律页面（R1，8 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C1 | C10 |  | TR-000450 | CP-000387 |
| M-H1 | 模块 H1 模型网关与模型选择（R1，26 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | H1 |  | TR-000432 | CP-000387 |
| M-H2 | 模块 H2 工作流（R1，10 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | H2 |  | TR-000428 | CP-000387 |
| M-H3 | 模块 H3 提示词与评估（R1，8 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-H1 | H3 |  | TR-000433 | CP-000387 |
| M-H4 | 模块 H4 检索与知识（R1，6 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2、M-H1 | H4 |  | TR-000451 | CP-000387 |
| M-H5 | 模块 H5 安全护栏（R1，7 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-H1 | H5 |  | TR-000452 | CP-000387 |
| M-H6 | 模块 H6 自主度与常设授权（R1，5 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-H2 | H6 |  | TR-000453 | CP-000387 |
| M-I3 | 模块 I3 审计日志（R1，6 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | I3 |  | TR-000454 | CP-000387 |
| M-I4 | 模块 I4 计量与成本（R1，8 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A5、M-H1 | I4 |  | TR-000455 | CP-000387 |
| M-J1 | 模块 J1 仓库与工程规范（R1，0 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-01 | J1 |  | TR-000056 | CP-000387 |
| M-J2 | 模块 J2 多模型协作规程（R1，9 个功能点） | module | P0 | FRZ-02 | J2 |  | TR-000052、TR-000053、TR-000054 | CP-000031 |
| M-J3 | 模块 J3 测试与质量门禁（R1，0 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-08 | J3 |  | TR-000148、TR-000300 | CP-000387 |
| M-J4 | 模块 J4 环境与发布（R1，0 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | ENG-05 | J4 |  | TR-000150、TR-000301 | CP-000387 |
| M-J5 | 模块 J5 开源组件的选用与治理（R1，15 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-06 | J5 |  | TR-000146、TR-000303 | CP-000387 |
| OPS-DUAL-REVIEW-GATE | 运营台双人复核、延时生效、自审拦截与事后复查通用闸门 ReviewGate（UI-OP-02a / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I1 |  | TR-000376 | CP-000387 |
| OPS-JIT-TENANT-ACCESS | 运营台逐次申请临时只读访问 O39/O15 完整状态机、范围隔离与水印留痕闭环（UI-OP-02b / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I1 |  | TR-000377 | CP-000387 |
| OPS-PLATFORM-CORE-PG-WIRING | 平台运营后台 apps/ops 接入 app_platform 真库会话、租户治理、举报工单与应急下线开关（UI-OP-01..04 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | J1 |  | TR-000378 | CP-000387 |
| OPS-QUEUES-TICKETS-PG | 运营台五队列计数、马来西亚工作时 SLA 倒计时、工单乐观锁并发领取与结案闭环（UI-OP-05 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I1 |  | TR-000379 | CP-000387 |
| OPS-STAFF-ACTION-AUDIT-PG | UI-OP-01 运营写操作统一提交门禁、幂等防重与不可篡改审计检索导出工作台（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I1 |  | TR-000380 | CP-000387 |
| OPS-STAFF-AUTH-FACTOR-PG | 运营员工 TOTP 因子复用 0105 auth_factor 并补员工因子 PG 仓储（M1）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  |  |  | TR-000381 | CP-000387 |
| OPS-STAFF-IDENTITY-PG | 运营台登录接真实员工身份：UUID staffId、STAFF_ROLES 角色与本人 TOTP 核验（UI-OP-00）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 | OPS-STAFF-AUTH-FACTOR-PG |  |  | TR-000382 | CP-000387 |
| OPS-TENANT-360-READ-PG | 平台运营台：租户目录零隐私检索与带必填巡检理由审计留痕的租户 360 五维只读巡检工作台（UI-OP-04 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I1 |  | TR-000383 | CP-000387 |
| PKG-01 | 纯后端第一批：packages/industry-packs（B6）与 packages/guards（H5/F3/C6 确定性守卫与闸门） | infra | P0 | FRZ-05 |  |  | TR-000058、TR-000059 | CP-000034 |
| PKG-02 | 纯后端第二批：packages/ai-gateway（H1 路由/脱敏/计量）与 packages/workflows（H2/H6 幂等工作流与授权） | infra | P0 | FRZ-05 |  |  | TR-000060、TR-000061 | CP-000034 |
| PKG-03 | 纯后端第三批：packages/adapters（FRZ-06/J5 外部系统适配器契约与 local 档位 builtin/sandbox 实现） | infra | P0 | FRZ-05 |  |  | TR-000062、TR-000063 | CP-000034 |
| PKG-04 | 纯后端第四批：packages/tenancy（A1/A2/A4/CH-5 身份、成员权限、KYB 信任分级与跨系统租户编排） | feature | P0 |  |  |  | TR-000064 | CP-000045 |
| PKG-05 | 纯后端第五批：packages/adapters 预付钱包账本、50并发余额闸、五币种汇率与对账引擎（A5/I4） | feature | P0 |  |  |  | TR-000065 | CP-000045 |
| PKG-06 | 纯后端第六批：packages/ai-gateway 提示词评估防泄漏门禁、90例注入回归与多租户混合检索（H3/H4） | feature | P0 |  |  |  | TR-000066 | CP-000045 |
| PKG-07 | 纯后端第七批：apps/parser（B1 进程内安全解析器、脱宏防炸弹与五源候选事实导入管线） | feature | P0 |  |  |  | TR-000067 | CP-000059 |
| PKG-08 | 纯后端第八批：packages/catalog-facts（B2/B3/B4/B5/B7 事实账本人类确认铁律、证书到期撤下、PIM与术语记忆） | feature | P0 |  |  |  | TR-000068 | CP-000059 |
| PKG-09 | 纯后端第九批：packages/site-engine（C2/C4/C5/C7/C8/C9/C10 边缘路由Cookie隔离、防仿冒域名、JSON-LD与受限改站） | feature | P0 |  |  |  | TR-000069 | CP-000059 |
| PKG-10 | 纯后端第十批：packages/crm-inquiries（A6/D1..D5 通知降级、询盘反垃圾与可靠投递、收件箱分配、回复助手与AI客服） | feature | P0 |  |  |  | TR-000071 | CP-000059 |
| PKG-11 | 纯后端第十一批：packages/trade-payments（E1..E4 人工必审报价单、防诈骗改户冷静期、里程碑收款、乱序对账与拒付争议） | feature | P0 |  |  |  | TR-000072 | CP-000059 |
| PKG-12 | 纯后端第十二批：packages/growth-ops（F1..G4/I1..I6 社媒计划、无Cookie统计归因、SHA-256哈希链审计、风控冻结与SLO探针） | feature | P0 |  |  |  | TR-000070 | CP-000059 |
| PKG-13 | 纯后端第十三批：packages/orchestration（A3 自助开通向导、A7 一键诊断与帮助支持、H7 经营助手 RBAC/确认卡及 CH-1..CH-7 七条主链路端到端真实联调） | feature | P0 |  |  |  | TR-000073、TR-000074 | CP-000064 |
| PKG-14 | 纯后端第十四批：apps/storefront-worker（C7/D1/D5/G1/E1/E3 买家站点边缘 Worker、/_api/* REST 网关与外部 Webhook 验签入口） | feature | P0 |  |  |  | TR-000076 | CP-000078 |
| PKG-15 | 纯后端第十五批：packages/api-server（后台与运营台过程路由器、强制权限声明守卫、会话租户绑定、VIEWER 脱敏与标准 HTTP 错误映射） | feature | P0 |  |  |  | TR-000077 | CP-000078 |
| PKG-16 | 第十六批：apps/renderer（C1 完整 40 区块与行业各 3 套差异化主题 + C7 服务端静态快照/搜索索引编译与 Core Web Vitals 预算审计） | feature | P0 |  |  |  | TR-000078 | CP-000078 |
| PKG-17 | 纯后端第十七批：packages/oss-governance 与 infra/selfhosted（J5/FRZ-07 九系统摘要锁定、出网白名单、密钥隔离、排除 enterprise 与 CycloneDX SBOM） | infra | P0 |  |  |  | TR-000075 | CP-000078 |
| PKG-18 | 纯后端第十八批：packages/db-repositories（基于 @platform/db PGlite/Bridge 双引擎与 RLS 0001..0006 的真实 SQL 持久化仓储桥接） | feature | P0 |  |  |  | TR-000081 | CP-000089 |
| PKG-19 | 纯后端第十九批：packages/scheduler（八大后台定时巡检守护引擎：租约互斥锁、单任务死信隔离与全链路自动巡检） | feature | P0 |  |  |  | TR-000080 | CP-000089 |
| PKG-20 | 纯后端第二十批：packages/webhooks-and-channels（R-057 脱敏 suppression_list 守卫、发信投诉率熔断与社媒/入站会话回调验签） | feature | P0 |  |  |  | TR-000079 | CP-000089 |
| PKG-21 | 纯后端第二十一批：packages/launch-readiness 与 launch-check.mjs（方案 §8.4 上线前九项检查一键实测核验与 20 家合成种子商户评估） | infra | P0 |  |  |  | TR-000082 | CP-000089 |
| PKG-22 | 纯后端第二十二批：packages/editor-engine（C3 无头可视化编辑器状态机、排他编辑锁、事实防直改、撤销重做、7天预览与 R-111/R-112 裁定） | feature | P0 |  |  |  | TR-000084 | CP-000102 |
| PKG-23 | 纯后端第二十三批：packages/marketing-funnel（I7 官网自举中英双语 SiteSpec 编译核验、I7-04 注册获客漏斗与租户可移植导出包） | feature | P0 |  |  |  | TR-000083 | CP-000102 |
| PKG-24 | 纯后端第二十四批：packages/migration-auditor（FRZ-04 64份数据库迁移只读静态审计器：表登记、RLS、追加表权限与前置条件核验） | infra | P0 |  |  |  | TR-000086 | CP-000102 |
| PKG-25 | 纯后端第二十五批：packages/local-server（零端口多主机 Web Fetch 全栈联调集群：Admin/Ops/WWW/Storefront/Webhooks/Scheduler 闭环） | feature | P0 |  |  |  | TR-000085 | CP-000102 |
| PKG-26 | 纯后端第二十六批：packages/storage-and-media（ARCHITECTURE §5.7 租户隔离对象存储、预签名上传下载、R-061 10GB配额、EXIF脱敏、C2PA清单与缓存队列键守卫） | infra | P0 |  |  |  | TR-000087 | CP-000116 |
| PKG-27 | 纯后端第二十七批：packages/rpc-client（全业务域 35+ 过程扩展挂载与供 FRZ-09 前端零样板调用的类型安全 Admin/Ops RPC 客户端 SDK） | feature | P0 |  |  |  | TR-000088 | CP-000116 |
| PKG-28 | 纯后端第二十八批：packages/transactional-docs（E1 可打印形式发票与报价单防XSS语义表格渲染、中英双语后台通知与 15 语种买家回执模板） | feature | P0 |  |  |  | TR-000089 | CP-000116 |
| PKG-29 | 纯后端第二十九批：packages/perf-and-chaos（ARCHITECTURE §5.8 九系统跨租户隔离与 R-053 墓碑状态机、100并发钱包/编辑器竞态、乱序回调混沌与 PGlite 会话泄漏压测） | infra | P0 |  |  |  | TR-000090 | CP-000116 |
| PKG-30 | 纯后端第三十批：catalog-facts 扩展（B3 企业品牌档案全集、B4 三级分类/装柜/价格策略/完整度/规格书/版本历史、B5 多尺寸裁剪/场景一致性/引用删保护） | feature | P0 |  |  |  | TR-000093 | CP-000123 |
| PKG-31 | 纯后端第三十一批：renderer 与 site-engine 扩展（C5-03 hreflang、C9-01 OG卡片、C10-02 同意前零加载横幅、C6-12 增量构建、C6-07/09/11 冒烟自愈回滚与 C2 AI 建站规划器） | feature | P0 |  |  |  | TR-000091 | CP-000123 |
| PKG-32 | 纯后端第三十二批：crm-inquiries 扩展（A6 14类事件六渠道免打扰与15分钟一次性签名链接、D2 内部协作、D3 双语对照/线程归并/WA24h窗/跟进、D4 分级黑名单与买家PII级联擦除） | feature | P0 |  |  |  | TR-000094 | CP-000123 |
| PKG-33 | 纯后端第三十三批：growth-ops 与 workflows 扩展（F2 四周滚动日历14天不重样与30%促销上限、G1-G4 每日盐UV/七步漏斗/双轨归因/行动周报、H2 W1-W15 全量注册、H6 晋升守卫与 I4/I6 毛利告警分级） | feature | P0 |  |  |  | TR-000092 | CP-000123 |
| PKG-34 | 纯后端第三十四批：db-repositories 真库扩展（在 PGlite/Bridge + FORCE RLS 上跑通其余 20 张基线业务表：协议/企业品牌/目录素材/域名邮箱/通知/向导/工作流审批/模型策略触发器/计量订阅） | feature | P0 |  |  |  | TR-000098 | CP-000134 |
| PKG-35 | 纯后端第三十五批：tenancy 安全与计费治理扩展（A1-04/06/08/09/10/15 地区信号、RFC6238 TOTP 2FA、10个恢复码+72h申诉、协议重签、邀请码、短信OTP；A5-04/07/19 提前30天价目表、自动充值熔断与税务发票） | feature | P0 |  |  |  | TR-000097 | CP-000134 |
| PKG-36 | 纯后端第三十六批：ai-gateway + parser + site-engine 扩展（H1-12/17/19/22/24 超时流式、错峰Batch、境内同意台账与新模型三步准入；B1-07/12 异步OCR状态机；C4-05 多页补丁回退、C8-07/09/13 域名健康与SPF/DKIM、B7-05 词条反向联动） | feature | P0 |  |  |  | TR-000096 | CP-000134 |
| PKG-37 | 纯后端第三十七批：growth-ops 扩展与五份安全响应手册（F1/F4 四比例卡片排版/多图轮播/15-30s视频清单与正版音乐守卫；G2/G3/G4 流失诊断与社媒回写；I1/I2/I5/I6/J5 运营台360全景、FeatureFlag、侵权反通知、数据地图、泄露倒计时、security.txt、季度复查与5份Runbooks） | feature | P0 |  |  |  | TR-000095 | CP-000134 |
| UX-FIX-LOGIN-PRODUCTS-QUOTES | 修复 /login 原型按钮与 /products /quotes 主入口假控件（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-04 |  |  | TR-000384 | CP-000387 |
| UX-FIX-NAV-CLEANUP-P1P2 | 修复主导航空壳、演示态 403、内部编号外泄与移动端触控体验（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-04 |  |  | TR-000385 | CP-000387 |
| WWW-SIGNUP-INVITE-WIRE | 平台官网：开户邀请码服务端四态核验、Turnstile 人机门禁与一次性 Handoff 令牌交接（UI-AU-05a）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | A1 |  | TR-000386 | CP-000387 |
| WWW-W08-TOKEN-CONSUME | W08 签名短链接真实 HMAC 令牌校验、GET 只验不消费与 POST 一次性执行回执（UI-WW-01 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I7 |  | TR-000387 | CP-000387 |
| XR-ADM-INQ-STUDIO-STATES | 独立交叉评审 ADM-INQ-STUDIO-STATES（PR #1393）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | D3 |  | TR-000388 | CP-000387 |
| XR-ADM-LOGIN-FACTOR-RECOVERY | 独立交叉评审 ADM-LOGIN-FACTOR-RECOVERY（PR #1383）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | A1 |  | TR-000389 | CP-000387 |
| XR-ADM-QUOTE-EDITOR-STATES | 独立交叉评审 ADM-QUOTE-EDITOR-STATES（PR #1388）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | E1 |  | TR-000390 | CP-000387 |
| XR-ADM-SETTINGS-TOTP-RECOVERY | 独立交叉评审 ADM-SETTINGS-TOTP-RECOVERY（PR #1392）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | A1 |  | TR-000391 | CP-000387 |
| XR-ADM-SIGNUP-VERIFY-TENANT | 独立交叉评审 ADM-SIGNUP-VERIFY-TENANT（PR #1384）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | A1 |  | TR-000392 | CP-000387 |
| XR-ADM-UI | 交叉评审 ADM-UI（实现分支 claude/project-thread-du7ewm-p，PR #68） | review | P2 | ADM-UI |  |  | TR-000271 | CP-000374 |
| XR-AUTH-MERCHANT-SESSION-FACTOR-PG | 独立交叉评审 AUTH-MERCHANT-SESSION-FACTOR-PG（实现 gemini-agy1 → 评审 gemini-agy6）：M-A1 商户身份会话、auth_factor 与 login_event PG 仓储（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | A1 |  | TR-000393 | CP-000387 |
| XR-BUYER-DSAR-IMPRINT | 独立交叉评审 BUYER-DSAR-IMPRINT（PR #1395）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | C10 |  | TR-000394 | CP-000387 |
| XR-BUYER-FOOTER-I18N | 独立交叉评审 BUYER-FOOTER-I18N（实现 gemini-agy2 → 评审 gemini-agy4）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | BUYER |  | TR-000395 | CP-000387 |
| XR-BUYER-QUOTE-CHECKOUT-PG | 独立交叉评审 BUYER-QUOTE-CHECKOUT-PG（实现 swarm → 评审 gemini-agy4）：买家公开报价单与分期收银台真库链（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | E2 |  | TR-000396 | CP-000387 |
| XR-BUYER-REPORT-FORM-RECEIPT | 独立交叉评审 BUYER-REPORT-FORM-RECEIPT（实现 gemini-agy2 → 评审 gemini-agy4）：买家站三语 /report 合规举报表单、同源人机验证与脱敏回执渲染器（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | C10 |  | TR-000397 | CP-000387 |
| XR-C1-VAR | 交叉评审 C1-VAR（实现分支 claude/project-thread-swz5xn，代码原出 claude/project-thread-b4kea0 → 由另一个会话评审）：区块实例 _variant 单独换样式 | review | P1 | C1-VAR | C1 |  | TR-000202 | CP-000268 |
| XR-C3-PUCK | 交叉评审 C3-PUCK（实现分支 claude/project-thread-du7ewm，PR #49） | review | P1 | C3-PUCK |  |  | TR-000254 | CP-000345 |
| XR-C3-PUCK-B | 交叉评审 C3-PUCK-B（实现分支 claude/project-thread-du7ewm-c，PR #51） | review | P1 | C3-PUCK-B |  |  | TR-000255 | CP-000346 |
| XR-C3-PUCK-C | 交叉评审 C3-PUCK-C（实现分支 claude/project-thread-du7ewm-d，PR #54） | review | P1 | C3-PUCK-C |  |  | TR-000256 | CP-000347 |
| XR-DEPLOY-AUTOMERGE-HANDOFF-TEST | 独立交叉评审：DEPLOY-AUTOMERGE-HANDOFF-TEST（实现分支 agent/gemini-deploy-automerge-handoff-test）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | DEPLOY-AUTOMERGE-HANDOFF-TEST | J4 |  | TR-000398 | CP-000387 |
| XR-DEPLOY-B024-STOREFRONT-MOUNT | 独立交叉评审 DEPLOY-B024-STOREFRONT-MOUNT（实现 gemini → 评审 gemini-agy4）：测试服买家站边缘服务挂载与三段式 Nginx 分流（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | DEPLOY |  | TR-000399 | CP-000387 |
| XR-ENG-05 | 交叉评审 ENG-05 开发服务栈、PostgreSQL 18.7 全量 72 迁移自动应用与强杀恢复演练（收口实测 gemini / 原实现 claude → 评审须为 codex 或非经手方）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | ENG-05 |  |  | TR-000400 | CP-000387 |
| XR-ENG-12 | 交叉评审 ENG-12（实现 claude → 评审须为 gemini 或 codex）：会话注入的文件级动态 | review | P0 |  |  |  | TR-000140 | CP-000217 |
| XR-ENG-13 | 交叉评审 ENG-13（实现 claude → 评审须为 codex 或 gemini）：多 AI 调度器 conductor v1.4 | review | P1 | ENG-13 |  |  | TR-000141 | CP-000217 |
| XR-ENG-15 | 交叉评审 ENG-15（实现 claude → 评审须为 codex 或 gemini）：多模型协作改走 GitHub 原生 | review | P1 | ENG-15 |  |  | TR-000142 | CP-000217 |
| XR-ENG-16 | 交叉评审 ENG-16 测试服务器自动部署（实现 claude → 评审须为 codex 或 gemini） | review | P1 | ENG-16 |  |  | TR-000201 | CP-000268 |
| XR-ENG-17 | 交叉评审 ENG-17 工位自驱 PR 策略检查（实现 claude → 评审须为 codex 或 gemini） | review | P0 | ENG-17 |  |  | TR-000195 | CP-000261 |
| XR-ENG-18 | 交叉评审 ENG-18 跨分支领取锁 eng-claims（实现 claude → 评审须为 codex 或 gemini） | review | P1 | ENG-18 | ENG |  | TR-000199 | CP-000267 |
| XR-ENG-19 | 交叉评审 ENG-19（实现分支 claude/project-thread-mgyoit → 由另一个会话评审）：agents-policy 领取即授权 | review | P1 | ENG-19 |  |  | TR-000200 | CP-000267 |
| XR-ENG-22 | 交叉评审 ENG-22：分片台账 .eng/inbox/、main 自动归并与事件驱动自动合并（实现分支 agent/gemini-eng-22-automerge-inbox）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | ENG-22 |  |  | TR-000401 | CP-000387 |
| XR-ENG-23 | 交叉评审 ENG-23：防停工自愈层与 Dot 熔断切轨规程（实现分支 agent/gemini-eng-23-pr-healer）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | ENG-23 |  |  | TR-000402 | CP-000387 |
| XR-ENG-DEPLOY-RECEIPT | 独立交叉评审：部署回执（实现分支 agent/dot1-eng-deploy-receipt）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | ENG-DEPLOY-RECEIPT | J4 |  | TR-000403 | CP-000387 |
| XR-ENG-WAVE4-6X-CARBON-DIRECTIVE | 独立交叉评审 ENG-WAVE4-6X-CARBON-DIRECTIVE（实现 gemini-swarm → 评审 gemini-agy6）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | ENG |  | TR-000404 | CP-000387 |
| XR-FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY | 独立交叉评审 FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY（实现 gemini-agy2 → 评审 gemini-agy4）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | ADM |  | TR-000405 | CP-000387 |
| XR-FIX-AUTOMERGE-CONCURRENCY-CATCHUP | 交叉评审 FIX-AUTOMERGE-CONCURRENCY-CATCHUP：agents-automerge 并发补合机制（实现分支 agent/gemini-fix-automerge-catchup）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | FIX-AUTOMERGE-CONCURRENCY-CATCHUP |  |  | TR-000406 | CP-000387 |
| XR-FIX-CLAIMS-GIT-V2-TIMEOUT | 交叉评审 FIX-CLAIMS-GIT-V2-TIMEOUT：Git-v2 远端核对超时与批量拉取修复（实现分支 agent/gemini-fix-claims-git-v2-timeout）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | FIX-CLAIMS-GIT-V2-TIMEOUT |  |  | TR-000407 | CP-000387 |
| XR-FIX-CLAIMS-MAILBOX-TIMEOUT | 交叉评审 FIX-CLAIMS-MAILBOX-TIMEOUT：GitHub 连接器 mailbox 与 bridgeWrite 超时修复（实现分支 agent/gemini-fix-claims-mailbox-timeout）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | FIX-CLAIMS-MAILBOX-TIMEOUT |  |  | TR-000408 | CP-000387 |
| XR-FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT | 独立交叉评审：FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT 公开询盘服务端核验与明确同意门禁（禁 swarm 自审）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT | D1 |  | TR-000409 | CP-000387 |
| XR-FIX-DB-ENTRY | 独立交叉评审 FIX-DB-ENTRY（实现 gemini-agy4 → 评审 gemini-agy6）：connectFromEnv / createEntryDb 数据库入口运行时失败关闭守卫（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | A1 |  | TR-000410 | CP-000387 |
| XR-FIX-ENG-16 | 交叉评审 FIX-ENG-16：部署工作流 Environment 隔离、分权最小 sudoers、503 失败关闭与提交核对（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  |  |  | TR-000411 | CP-000387 |
| XR-FIX-ENG-18 | 交叉评审 FIX-ENG-18（实现分支 claude/project-thread-du7ewm-q，PR #69） | review | P2 | FIX-ENG-18 |  |  | TR-000266 | CP-000368 |
| XR-FIX-ENG-19 | 交叉评审 FIX-ENG-19：真实合并树防交叉合并、包管理器配置保护、锁定测试直接执行门禁与 XR 路径/身份加固（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  |  |  | TR-000412 | CP-000387 |
| XR-FIX-FRZ-06 | 交叉评审 FIX-FRZ-06 适配器与收款链路修复（实现 claude → 评审须为 codex 或 gemini） | review | P0 | FIX-FRZ-06 |  |  | TR-000196 | CP-000266 |
| XR-FIX-FRZ-06-AMT | 交叉评审 FIX-FRZ-06-AMT（实现方 claude），由 codex 或 gemini 审 | review | P2 | FIX-FRZ-06-AMT |  |  | TR-000222 | CP-000288 |
| XR-FIX-FRZ-06-AMT-B | 交叉评审 FIX-FRZ-06-AMT-B（实现分支 claude/project-thread-du7ewm-o，PR #67） | review | P2 | FIX-FRZ-06-AMT-B |  |  | TR-000265 | CP-000367 |
| XR-FIX-FRZ-06-B | 交叉评审 FIX-FRZ-06-B（实现分支 claude/project-thread-du7ewm-xr，PR #48） | review | P1 | FIX-FRZ-06-B |  |  | TR-000257 | CP-000349 |
| XR-FIX-FRZ-09 | 交叉评审 FIX-FRZ-09（实现分支 claude/project-thread-swz5xn → 由另一个会话评审）：商户后台生产构建漏设 APP_PROFILE 启动即拒绝 | review | P0 | FIX-FRZ-09 | A1 |  | TR-000217 | CP-000274 |
| XR-FIX-GITHUB-API-RATELIMIT | 交叉评审 FIX-GITHUB-API-RATELIMIT：GitHub Actions 速率风暴治理与 Git-v2 只读兜底（实现分支 agent/gemini-fix-github-api-ratelimit）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | FIX-GITHUB-API-RATELIMIT |  |  | TR-000413 | CP-000387 |
| XR-FIX-HEALER-STALE-TAKEOVER | 交叉评审 FIX-HEALER-STALE-TAKEOVER：agents-pr-healer 停滞草稿真活动核查与全量扫描修复（实现分支 agent/gemini-fix-healer-stale-takeover）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | FIX-HEALER-STALE-TAKEOVER |  |  | TR-000414 | CP-000387 |
| XR-FIX-M-I6 | 交叉评审 FIX-M-I6（实现方 claude：日志脱敏、core net-safety 出站与上传判定、CRM Webhook 固定 IP、存储类型白名单与 attachment），由 codex 或 gemini 审 | review | P1 | FIX-M-I6 |  |  | TR-000207 | CP-000271 |
| XR-FIX-M-I6-B | 交叉评审 FIX-M-I6-B（实现方 claude：保留地址段、多语言文件与嗅探、脱敏误遮与截断残留、告警零宽全角、Webhook 仅 https 与拦截审计），由 codex 或 gemini 审 | review | P2 | FIX-M-I6-B |  |  | TR-000224 | CP-000288 |
| XR-FIX-M-I6-C | 交叉评审 FIX-M-I6-C PDF 压缩流检查与固定 IP 出站请求（实现分支 claude/project-thread-mt6ura → 评审须为其他会话或 codex、gemini） | review | P2 | FIX-M-I6-C |  |  | TR-000226 | CP-000288 |
| XR-FIX-M-I6-CI | 交叉评审 FIX-M-I6-CI（实现方 claude），由 codex 或 gemini 审 | review | P2 | FIX-M-I6-CI |  |  | TR-000223 | CP-000288 |
| XR-FIX-M-I6-CI-B | 交叉评审 FIX-M-I6-CI-B（实现分支 claude/project-thread-du7ewm-r，PR #70） | review | P2 | FIX-M-I6-CI-B |  |  | TR-000267 | CP-000369 |
| XR-FIX-M-I6-DNS | 交叉评审 FIX-M-I6-DNS（实现方 claude），由 codex 或 gemini 审 | review | P2 | FIX-M-I6-DNS |  |  | TR-000225 | CP-000288 |
| XR-FIX-M-I6-E | 交叉评审 FIX-M-I6-E 日志脱敏白名单、键名与 ID 字段清洗、security.txt 注入拒绝（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P1 | FIX-M-I6-E |  |  | TR-000240 | CP-000314 |
| XR-FIX-M-I6-F | 交叉评审 FIX-M-I6-F（实现分支 claude/project-thread-du7ewm-m，PR #65） | review | P3 | FIX-M-I6-F |  |  | TR-000268 | CP-000371 |
| XR-FIX-M-J3 | 交叉评审 FIX-M-J3（修复 claude、原实现 gemini → 评审须为 codex） | review | P1 | FIX-M-J3 |  |  | TR-000218 | CP-000275 |
| XR-FIX-M-J3-B | 交叉评审 FIX-M-J3-B 注入规则误报与 ReDoS、聊天议价留资、模型评估未验证标注、注入门禁误报率（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P0 | FIX-M-J3-B |  |  | TR-000251 | CP-000333 |
| XR-FIX-M-J4-BOOT-B | 交叉评审 FIX-M-J4-BOOT-B（实现分支 claude/project-thread-du7ewm-n，PR #66） | review | P2 | FIX-M-J4-BOOT-B |  |  | TR-000264 | CP-000364 |
| XR-FIX-M-J5 | 交叉评审 FIX-M-J5（实现方 claude：M-J5 开户、停用、删除按租户与动作核对、删除复核、逐步提交、墓碑与租约），由 codex 或 gemini 审 | review | P0 | FIX-M-J5 |  |  | TR-000197 | CP-000266 |
| XR-FIX-M-J5-B | 交叉评审 FIX-M-J5-B 租户数据逐系统导出与导出/删除互斥（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P1 | FIX-M-J5-B |  |  | TR-000233 | CP-000302 |
| XR-FIX-M-J5-D | 交叉评审 FIX-M-J5-D 保留期到期清理（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P1 | FIX-M-J5-D |  |  | TR-000234 | CP-000302 |
| XR-FIX-M-J5-F | 交叉评审 FIX-M-J5-F 停用不可被开户绕过、停用与开户/恢复互斥、僵尸步骤补停、删除重放复核（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P0 | FIX-M-J5-F |  |  | TR-000231 | CP-000295 |
| XR-FIX-M-J5-G | 交叉评审 FIX-M-J5-G（实现分支 claude/project-thread-du7ewm-j，PR #62） | review | P2 | FIX-M-J5-G |  |  | TR-000263 | CP-000363 |
| XR-FRZ-04 | 交叉评审 FRZ-04（实现 claude → 评审须为 gemini 或 codex）：数据模型统稿 72 份迁移、会话身份与 RLS 收口 | review | P0 | FRZ-04 |  |  | TR-000143 | CP-000217 |
| XR-FRZ-06 | 交叉评审 FRZ-06（实现 gemini → 评审须为 claude 或 codex）：9 大开源系统与 9 大外部服务共 18 个适配器契约与 builtin/sandbox 实现 | review | P0 | FRZ-06 |  |  | TR-000154 | CP-000244 |
| XR-FRZ-08 | 交叉评审 FRZ-08（实现 claude → 评审须为 gemini 或 codex）：统一验收改为执行各包自己的 test 脚本、三个包脚本编号段修正 | review | P0 |  |  |  | TR-000139 | CP-000217 |
| XR-FRZ-09 | 交叉评审 FRZ-09 应用骨架（实现 claude → 评审须为 codex 或 gemini） | review | P0 | FRZ-09 |  |  | TR-000198 | CP-000266 |
| XR-FU-EDITOR-PREVIEW-KEY | 交叉评审 FU-EDITOR-PREVIEW-KEY（实现分支 claude/project-thread-du7ewm-f，PR #57） | review | P1 | FU-EDITOR-PREVIEW-KEY |  |  | TR-000259 | CP-000352 |
| XR-FU-ENG-17-DOCS | 交叉评审 FU-ENG-17-DOCS（实现分支 claude/project-thread-du7ewm-s） | review | P2 | FU-ENG-17-DOCS |  |  | TR-000270 | CP-000373 |
| XR-FU-FRZ-06-SEEDS | 交叉评审 FU-FRZ-06-SEEDS（实现分支 claude/project-thread-du7ewm-e，PR #56） | review | P1 | FU-FRZ-06-SEEDS |  |  | TR-000258 | CP-000351 |
| XR-FU-FRZ-09-A | 交叉评审 FU-FRZ-09-A（实现分支 claude/project-thread-du7ewm-xr → 由另一个会话评审）：验证码表与会话表上限、CLI 符号链接 | review | P2 | FU-FRZ-09-A |  |  | TR-000269 | CP-000372 |
| XR-FU-HMAC-CTRL-CHARS | 交叉评审 FU-HMAC-CTRL-CHARS（实现分支 claude/project-thread-du7ewm-i，PR #60） | review | P2 | FU-HMAC-CTRL-CHARS |  |  | TR-000262 | CP-000362 |
| XR-FU-M-J4-BOOT | 交叉评审 FU-M-J4-BOOT 启动守卫接入后台、官网、运营台（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P1 | FU-M-J4-BOOT |  |  | TR-000235 | CP-000303 |
| XR-FU-SITESPEC-PATCH-SIZE | 交叉评审 FU-SITESPEC-PATCH-SIZE sitespec 补丁规模上限、增量记账与深度上限（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P1 | FU-SITESPEC-PATCH-SIZE |  |  | TR-000260 | CP-000353 |
| XR-J4-MIGRATION-UPGRADE-PREFLIGHT | 独立交叉评审：J4 迁移前滚预检（实现分支 agent/dot1-j4-migration-upgrade-preflight）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | J4-MIGRATION-UPGRADE-PREFLIGHT | J4 |  | TR-000415 | CP-000387 |
| XR-LAUNCH-P0-ADMIN-CORE-WIRING | 独立交叉评审：商户后台 5 核心操作页接真库 PostgreSQL API（评审 #1213，禁 agy1 自审）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | I3 |  | TR-000416 | CP-000387 |
| XR-LAUNCH-P0-INQUIRY-WORKER-PG | 独立交叉评审：买家站 storefront-worker 询盘与举报直连真库闭环（评审 #1212，禁 swarm 自审）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | D1 |  | TR-000417 | CP-000387 |
| XR-LAUNCH-P0-PUBLISH-ATOMIC-EDGE | 独立交叉评审：后台发布 DB 事务与静态产物原子落盘闭环（评审 #1215，禁 swarm 自审）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | C6 |  | TR-000418 | CP-000387 |
| XR-LAUNCH-P0-TESTSERVER-STOREFRONT | 独立交叉评审：测试服买家站运行入口、B-017 启动守卫与双端健康探针（评审 #1218，禁 swarm 自审）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | J4 |  | TR-000419 | CP-000387 |
| XR-LAUNCH-REAL-PG-E2E | 独立交叉评审：真库 PostgreSQL 双主链路端到端验收套件（评审 #1222，禁 swarm 自审）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | J4 |  | TR-000420 | CP-000387 |
| XR-LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT | 独立交叉评审 LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT（实现 gemini-swarm → 评审 gemini-agy4）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | J4 |  | TR-000421 | CP-000387 |
| XR-M-I6 | 交叉评审 M-I6 可观测性、演练账本真库与安全工程（实现 gemini → 评审须为 claude 或 codex） | review | P1 | M-I6 |  |  | TR-000159 | CP-000249 |
| XR-M-J3 | 交叉评审 M-J3 九层测试金字塔、六十模块覆盖与跨九系统隔离质量门禁（实现 gemini → 评审须为 claude 或 codex） | review | P0 | M-J3 |  |  | TR-000156 | CP-000246 |
| XR-M-J4 | 交叉评审 M-J4 四套环境治理、真库功能开关、三步变更与金丝雀自动回滚演练（实现 gemini → 评审须为 claude 或 codex） | review | P0 | M-J4 |  |  | TR-000157 | CP-000247 |
| XR-M-J5 | 交叉评审 M-J5 开源组件选用与治理真库编排（实现 gemini → 评审须为 claude 或 codex） | review | P0 | M-J5 |  |  | TR-000158 | CP-000248 |
| XR-OPS-STAFF-ACTION-AUDIT-PG | 独立交叉评审 OPS-STAFF-ACTION-AUDIT-PG（PR #1408）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | I1 |  | TR-000422 | CP-000387 |
| XR-OPS-TENANT-360-READ-PG | 独立交叉评审 OPS-TENANT-360-READ-PG（PR #1394）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | I1 |  | TR-000423 | CP-000387 |
| XR-WWW-SIGNUP-INVITE-WIRE | 独立交叉评审 WWW-SIGNUP-INVITE-WIRE（PR #1386）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | A1 |  | TR-000424 | CP-000387 |
