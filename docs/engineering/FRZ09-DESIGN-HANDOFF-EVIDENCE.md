# FRZ-09 前端设计交付：续跑与验收证据

- 汇总入口：[PR #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11)；本分支只提交设计证据，不改业务代码或部署。
- 设计对象：[同一 Figma 文件的 22 条交接入口](https://www.figma.com/proto/7mr9fvY1SlHWP3QUu2ndvK/FRZ-09?node-id=237-120126&starting-point-node-id=237%3A120126&scaling=scale-down)。
- 复核口径：继续沿用原字样式、原组件与变体、原颜色和约定动效；保持旧节点和有效连接。区分设计回读、视觉截图、浏览器操作和正式业务验证。不能以其中一种替代其余，也不以设计画板数代替验收。
- 规格参照：V4.4 `02a38ec92bfde3fc524576a7ef3b4d0182b26895`；本批以 PR #11 草稿头 `2f7c60614d907ab30403258782e2ad584c334f42` 开证据分支，不合并到 main，也不把旧草稿改成最新代码基线。
- 状态：目前仅完成下方指定范围，F01–F12 尚未整套验收。

## 首批新增证据 | 2026-12-10

| 设计任务 | 本批已验证 | 未声称通过 |
| --- | --- | --- |
| D42 原入口 | [原设置](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=47-5094) 模型与数据处理说明、权限标题绑定原 `Heading/H3`、`Caption`；原设置导航使用共享 Active 变体，钱包不再误高亮。原模型、同意、数据权利三条点击 ID 全保留。托管 Figma 截图检查未见裁切。 | 不能从 UI 得出生产环境合规或泄露防护的结论。 |
| H1-05／A4-09 供应商资格 | [原 D42 新入口](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=1925-96270) → [按供应商记录](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=1925-95520)。四个独立演练记录：未核验 `1925:95702`，合资格 `1925:95844`，不合资格 `1925:95986`，已撤销 `1925:96128`。5 张桌面稿、10 个已回读原生动作、52 个原文字样式绑定；主列表截图已核对。合资格只可进入请求检查，不等于可调用；付款和信任等级不改变资格。 | 没有核验真实供应商，没调用模型，未改变真实权限。 |
| H1-22 D42 境内同意版本 | [v1.2 有效原入口](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=1289-92541) → v1.3 核对、模拟签署、撤回；原已撤回入口是单独分支。普通成员四种状态只读；新签署人和历史 v1.2 分开、不扩大权限。可查 [模拟签署回执](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=1925-96428) 与 [本版撤回](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=1925-96568)。9 张桌面稿、20 个动作、115 个原文字样式，已回读和核对截图。 | 没有实际重签、写授权、传资料或显示真实签署证据。 |
| F08/F06/C3 回归基线 | [PR #11 的 10:45 批次](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 有 D41/AP-301、D15 通知授权、中文桌面 D42 七类主备和两种预设、C3-07 手机编辑锁真实原型点击证据。 | 不重做已验路径，不把代表样例当成全模块签收。 |

## 工作队列

下表只记录开始本轮时确认的节点，不替代全量验收矩阵；每条仅一位工作代理，结束须回填可复核证据，尽快接下一条。

| 任务 | 当前接续 | 优先验收 |
| --- | --- | --- |
| D42 EN／390px | 进行中 | 从原模型入口进入英语和 390px，核对同任务角色/导航，不能把桌面截图当移动稿。 |
| D42 买家数据权利 | 进行中 | 只从已核对的同租户、同请求进入人工审批和失败/拒绝边界；实机数据不用于原型。 |
| F12 交接与交互 | 进行中 | 查焦点、键盘、关闭后恢复和静态替代；保留原 22 条入口。 |
| F09 行业站视觉 | 进行中 | 原画板检查文字/图像裁切；原有三语、同型号与原产品事实不重建。 |
| F03 发布／回滚 | 进行中 | 同一历史版本作为新发布重验，失效证据不复活。 |
| F02 导入／事实 | 进行中 | 补真实缺失的原料、事实或来源分支；未经确认的字段不对外使用。 |

## 后续提交规则

1. 取下一项之前，核对 PR #11、现有设计节点和相关设计证据 PR。发现另有人领单，捡下一独立项；提交完成后继续，不在单个决策上等待。
2. 每个已核验的独立批次提交设计证据 PR 链回 PR #11，写明原入口、验收步骤、原资产、效果状态、实际测了什么及未测范围。未完成独立处理的 R1/R2 项保留开放。
3. 只有确实需要所有者决定的事项才另开草稿 PR；一项一条，列决策、可行选项、建议、风险和验收步骤。不要擅自编造未经批准的法务文案、参数或权利。
4. 额度明确耗尽时不升级、不绕额度，保留已完成证据。额度恢复的检查只判断是否可续跑，恢复后接下一项，避免重复 PR 和多代理修改同一节点。
5. 未经真实开发验收，不将 Figma 的点击、静态可访问性示意、费用读数或设计动作称为生产已验证；设计未齐时保持 PR #11 草稿。

## 本轮已提交独立 PR | 2026-12-10

| PR | 范围 | 状态 |
| --- | --- | --- |
| [#138](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/138) | D42 七类模型英／中及 390px、37 原桌面画板双向切换 | 设计证据已提交，保留草稿 |
| [#139](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/139) | F09 三款同型号首图裁切 | 设计证据已提交，保留草稿 |
| [#140](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/140) | F03 v16/v17 回滚重验与独立新发布 | 设计证据已提交，保留草稿 |
| [#141](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/141) | F02 同型号两规格，换序重导与只改一条 | 设计证据已提交，保留草稿 |
| [#142](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/142) | F08 同一买家工单的四类数据权利 | 设计证据已提交，保留草稿 |
| [#143](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/143) | F04 GC-65 英文手机询盘保值与重试 | 设计证据已提交，保留草稿 |
| [#144](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/144) | D16/D47 同日口径与空日期恢复 | 设计证据已提交，保留草稿 |
| [#145](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/145) | F12 交接入口和键盘走查 | 设计证据已提交，保留草稿 |
| [#146](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/146) | F12 等待时防重提，150ms／静态动效 | 设计证据已提交，保留草稿 |
| [#147](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/147) | F06 同号样票及附件错配 | 设计证据已提交，保留草稿 |
| [#148](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/148) | 需要财务确认真实票样与字段；暂不开放真实附件 | 人工待决，独立处理 |

### 新领取与未验范围

- 六条继续接单：F11 图片原件/无来源与失败提示；F01/D18 停用成员和保留交接中的已知询盘；F05 同一张形式发票在支付待确认时不能重复付；F03 原 D05 私密预览到期和撤销后不误入后台；开源模板的来源和许可边界；F07 运营台原动作复核。
- D05 差异已观察：原提交 `7:342→22:576` 的 7 天、不索引与撤销已存在，但原失效画面 `237:50946` 把匿名访客导向后台列表，且 `160:30213` 没有“匿名打开同一链接”路径。整改取同一个演练链接，让已撤销和到期都外部不可用，不影响公开版。
- 快速回归：D42 原设置到供应商合资格与已撤销两项、同意从只读 v1.2 到独立 v1.3、英语手机切中文和桌面都已在 Chrome 实点。F12 在 Chrome 实按过 Tab／Shift+Tab、Esc、Shift+Enter 和激活清单；不是实际代码与辅助技术验收。
- 相同的全套签收门槛不变：当前不能用这批补齐证明所有页面、所有登录角色、全部语言、状态和动效均已交付；不改生产，也不合并到 main。

### S04 原图映射补查

- [#149 S04 批量核对与缺来源保护](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/149) 已提交；不把其它素材当成九项，不写入 alt。
- [#151 人工事项：九项原图映射](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/151) 等项目或内容负责人提供来源表或明确本期暂缓，不阻塞其余设计。

### Figma 额度断点与末批成果 | 11:56 UTC

- [#154 逐项台账](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/154) 从固定规格重读 60 个模块（R1 417／R2 179），是逐条核对入口，不是 596 张新画板或整套验收。
- [#155 同笔订金恢复](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/155)、[#156 七天私密预览](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/156)、[#157 模板许可](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/157)、[#158 离任保留首响](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/158)、[#159 企业复核版本冲突](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/159) 已独立提交并保持草稿。
- 首个共享 Figma Professional 工具额度拦截约 11:56 UTC，由多线确认；未追加原生写入、未升级、模型额度未判耗尽。GitHub 证据独立归档成功。下次恢复检查 12:26 UTC，此后每 30 分钟。只读成功不等同写入恢复。
- **恢复先取**：D45 来源 v14/500→v15/200、旧译文拒写等 22 个状态已写，但 390px 证据卡发生横向溢出，优先修与复验（如 `1933:189790/1933:189745`），桌面终态仍待截图；D07 T0 返回错接 T1，原 237:50780 未改；D25 BrightHome 移交误跳 Nordlicht，写入被挡未改；D50 PI-2026-0044 草稿实点仍误开另一张报价，不曾点击发送；D11 在用素材删除边界尚不能从原稿确认，不标已发现缺口。恢复不重做已验 P01–P06、D30、S02 等。
- [#148](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/148)、[#151](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/151) 分别等待财务票样与九项真实原图；其他设计不等。未用生产资料或实际发送、授权、退款、发布、撤销及交易。

- [#161 原开通续办与标题可读性](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/161) 已归档。390px 从保存点回到原第 5 步；原成功标题沿用共享 Heading/H2 和文字色，不修改已有费用和任务。

### 12:26 UTC 写入窗口｜已完成与下一轮

- [#190 D45 同一 MOQ 源版本与 390px](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/190)：11 个手机状态、26 张既有卡片修掉横向溢出；Chrome 确认 v14/500→v15/200、旧译文在保存新版前后均不能覆盖、新商品与新询盘一致且不回填历史。原字体、数据边界和旧同步路径保持。
- [#189 BrightHome 本单移交](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/189)：原 D25 不再跳 Nordlicht。Chrome 验证拒绝、取消、确认、接手人仅一条、重新进入同回执，原询盘范围和响应语义不重置。
- [#192 D50 助手原单核对](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/192)：原 `60:5410` 保留交互 ID，打开 PI-2026-0044 而不是另一单。Chrome 验证取消、只读和条件缺失均回同份草稿，不发送。
- **D11 不造重复稿**：`8:1318→415:187085→415:187123` 同一 DL-12-front.jpg 原变量绑定，显示两个引用，明确未查清不能发布/删除、可回同文件；另 9 条卡片复用机制。已读回原生动作及目检原框，未修改，不声称正式权限。原候选 56:4998 是修图，不是删除入口。
- **待续**：12:31 UTC Professional Figma 工具额度再次明确用尽。D07 T0 返回仍未改（原路径与撤回副本均已核）；D48 原脱敏工单只有成功，失败保值／重试未落；D42 同意书 EN/390px 原版本角色未落。已写入三批证据不回退。下次 13:02 UTC，继续每 30 分钟；不是模型额度/付款，不进行绕限写入。整套仍未签收。

### 13:02 UTC 写入窗口｜原型实证与断点

- [#199 D07 平台子域目录](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/199)：原 T0 返回不再串 T1；Chrome 从原按钮进 T0、目录↔条件来回两轮，到原企业核验；单独实点 T1 原按钮仍进原挑战。未配置真实 DNS 或改权限。
- [#200 D48 支持工单](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/200)：中文桌面/390px 共 6 张、77 个原字样式绑定；Chrome 两种画幅从旧表实点断网、原草稿保值、返回、重试、等待无重复 CTA、单一 DEMO-104 原回执。英／繁未核。不是实际工单。
- [#201 两品牌报价修订](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/201)：4 张旧版稿沿用既有组件/字体，明确同一链接取最新批准报价，须先核对新版金额再确认；原金额与动作未改。原生交互与代表截图通过，实际签名链接/交易未验。
- Professional Full 约 13:07 UTC 再报调用限额；13:37 UTC 起每 30 分钟继续。D42 v1.3 英／390、C3-06 桌面本地恢复、F04 同号通知去重／临时拒收重试、F2-07 上海租户／纽约市场跨日仍待写，均未标完成。

### 13:37 UTC 写入窗口｜六批设计与后续验收

- [#209](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/209) D42 同意书 v1.3 新增 6 张英语桌面、12 张简中／英 390；Chrome 从原版验证切语言/屏宽不变更成员只读，英文手机所有者签／撤模拟、取消与回执。没有真实签署或处理资料。
- [#211](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/211) C3-06 桌面断网和版本冲突：8 状态、原生 2 秒延迟；Chrome 从原冲突打开两个原样例标题，保留新版/本地副本、或明确仅把本地标题另存 v14.4，不覆写、不发布。真实 2 秒、并发持久化未验。
- [#210](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/210) F2-07 一条合成 LinkedIn 计划，纽约周二 10:00→11:30，上海周二 23:00→周三 00:30；日历、列表、详情、编辑显示各自时区；取消保留原时段。原生关系、代表截图，非实际发帖。
- [#213](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/213) D32 主目录 T02–T10 使用同一绑定回执显示所选模板；T02 取消与生成、T07 生成均 Chrome 实点，所示行业不串。旧单列 OP2 未同步，不算全量覆盖。
- [#214](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/214) F04 原移动同号询盘和工作台的四个双端返回保留已排队状态，390 Chrome 实点两条返回；临时故障到通知服务接收的 390 支线从直达原型通过，但附加到原 390 母页的按钮不可见，是首要待修，不把 F04 整线写成通关。
- [#215](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/215) D48 英语桌面和 390 支持工单，Chrome 自原 390 简中表切英语、模拟断网、原草稿重试、同号 DEMO-104，再切中文同回执。英文跟踪仍是明确中文入口，待独立补，不是假链接。
- 约 13:44 UTC Figma Professional Full 限额再现，下次 14:14 UTC，仍每 30 分钟。继续 D32 旧 OP2、F04 双端原临时故障入口、D48 英语同号跟踪、C3-08/C3-14 AI 撤回保留后续手改。F3 错误有原仅 Facebook 重试和权限失效，先验回执，不重复。全套交付门禁未签收，#148/#151 人工票样/图片未被本批更改。

### 14:14 UTC 写入窗口｜原入口回归与新验收

- [#214](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/214) 两枚「临时失败示例」之前在画板外的页级；现同节点和样式归入原桌面/390 询盘。Chrome 从**两端原询盘**实点故障、重试中无重复按钮、同 INQ-2026-0246 的服务接收；之前的队列状态回归继续有效。未发送真实通知。
- [#215](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/215) 原英语回执已接英语桌面/390 的同 DEMO-104 跟踪。移动 Chrome 从回执跟踪、模拟标示已补资料、回同号，再切简中仍同一状态；帮助/诊断英语另验。没有实际工单或附件上传。
- [#218](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/218) 原 E2 应用回执之后新增同页头的手工改名。Chrome 实点「只撤 AI」保留 Product catalog 并恢复 Solutions；另一条「撤最近手改」还原 Products、保留 AI 的一个新增区块。两类重做不叠加，不改实际站点。
- [#219](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/219) 原 D46「新建跟进任务提醒」接通 11 个桌面状态。Chrome 从原按钮确认指派、经办人任务、不显示未分配询盘内容、返回同任务并完成，待办 0／完成 1。无真实分派、授权、通知。自指派/非经办人已回读，未实点。
- [#213](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/213) 旧 T03 单列原预览也能确认到带所选模板的回执；Chrome 另发现底层确认和 Generate 露出、完成会回旧确认；第二次修复被限额阻止。原九个主模板不受影响，不将旧演练整条签收。
- 约 14:18 UTC Figma Professional Full 又限额，14:48 UTC 起每 30 分钟恢复检查。下一轮先修 OP2 旧确认遮盖/退出、F3 已暂停 Facebook 重试返回、F09 英文 DL‑12 手机询盘同型号返回/焦点、D48 英语 DNS 自检，具体断点留存。PR #11 整套验收未过，人工票样/原图不重复提出。
