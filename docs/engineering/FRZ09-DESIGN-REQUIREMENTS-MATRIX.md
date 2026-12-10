# FRZ-09 前端设计逐项验收台账

从 V4.4 固定 Git 提交 `02a38ec92bfde3fc524576a7ef3b4d0182b26895` 的 60 个规格模块逐条读取。重新核对：596 个当期要求，R1 417、R2 179；不把这些要求当成 596 张画板。

- [PR #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 是整套交接与 F01–F12 验收门禁；[索引 #134](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/134) 是已提交的各轮原型证据和待决定事项。
- 「有局部证据」只说明链接里的特定路径有验证，不代表该条完整。「待逐条核对」不是说原稿缺失，仍须查现有画板、标准、动态状态和代码边界。「待人工」只暂停对应依赖，继续其他工作。
- 当前明确逐项挂链 57 条（局部证据 55 条，待人工 2 条）；其余 539 条留作核对，不因批量生成台账标完成。工程、合规、采购要求若没有商户可见动作，不为凑数新造界面。
- 最终冻结须有准确 Figma 版本、角色与语言入口、原字号与组件、状态与动作、桌面及手机版代表现场截图；真实服务验收分列。F12 补充：[交接入口键盘](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/145)、[常规／静态动效](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/146)。

## A1 · 注册与登录（F01）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/A1-%E6%B3%A8%E5%86%8C%E4%B8%8E%E7%99%BB%E5%BD%95.md) · R1 14 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| A1-01 | R1 | 注册方式 | 待逐条核对 |
| A1-02 | R1 | 注册即建租户 | 待逐条核对 |
| A1-03 | R1 | 防滥用 | 待逐条核对 |
| A1-04 | R1 | 地区信号 | 待逐条核对 |
| A1-05 | R1 | 会话 | 待逐条核对 |
| A1-06 | R1 | 两步验证 | 待逐条核对 |
| A1-07 | R1 | 敏感操作再验证 | 待逐条核对 |
| A1-08 | R1 | 账号恢复 | 待逐条核对 |
| A1-09 | R1 | 法律文件接受 | 待逐条核对 |
| A1-10 | R1 | 内测邀请码 | 待逐条核对 |
| A1-11 | R1 | 登录保护 | 待逐条核对 |
| A1-12 | R1 | 在中国大陆的可达性 | 待逐条核对 |
| A1-13 | R1 | 身份服务 | 待逐条核对 |
| A1-14 | R2 | 微信登录 | 待逐条核对 |
| A1-15 | R1 | 手机号登录 | 待逐条核对 |

## A2 · 组织、成员与权限（F01/F07）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/A2-%E7%BB%84%E7%BB%87-%E6%88%90%E5%91%98%E4%B8%8E%E6%9D%83%E9%99%90.md) · R1 8 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| A2-01 | R1 | 角色 | 待逐条核对 |
| A2-02 | R1 | 权限矩阵 | 待逐条核对 |
| A2-03 | R1 | 邀请成员 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 邀请与验证码场景 |
| A2-04 | R1 | 移除与转让 | [局部证据 #158](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/158) 移除同租户会话，保留询盘首响；真实并发另验 |
| A2-05 | R1 | 一人多租户 | 待逐条核对 |
| A2-06 | R1 | 询盘可见范围 | [#219](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/219) 任务可完成，未分配的关联询盘仍不可见 |
| A2-07 | R2 | 审批人 | 待逐条核对 |
| A2-08 | R1 | 支持人员代入 | 待逐条核对 |
| A2-09 | R1 | 成员操作记录 | 待逐条核对 |

## A3 · 自助开通向导（F01/F02）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/A3-%E8%87%AA%E5%8A%A9%E5%BC%80%E9%80%9A%E5%90%91%E5%AF%BC.md) · R1 17 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| A3-01 | R1 | 步骤 | 待逐条核对 |
| A3-02 | R1 | 断点续做 | 待逐条核对 |
| A3-03 | R1 | 最低资料要求 | 待逐条核对 |
| A3-04 | R1 | 手机拍照进件 | 待逐条核对 |
| A3-05 | R1 | 旧网站导入 | 待逐条核对 |
| A3-06 | R1 | 示例预览 | 待逐条核对 |
| A3-07 | R1 | 等待体验 | 待逐条核对 |
| A3-08 | R1 | 事实确认 | 待逐条核对 |
| A3-09 | R1 | 风格选择 | 待逐条核对 |
| A3-10 | R1 | 上线检查 | 待逐条核对 |
| A3-11 | R1 | 任务中心 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 六个开通任务原型样例 |
| A3-12 | R1 | 流失挽回 | 待逐条核对 |
| A3-13 | R2 | 向导内求助 | 待逐条核对 |
| A3-14 | R1 | 漏斗指标 | 待逐条核对 |
| A3-15 | R1 | 费用提示 | 待逐条核对 |
| A3-16 | R1 | 导入已有内容 | 待逐条核对 |
| A3-17 | R1 | 读取别家平台页面的规则 | 待逐条核对 |
| A3-18 | R1 | 社媒内容导入 | 待逐条核对 |

## A4 · 企业验证与信任分级（F01/F07）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/A4-%E4%BC%81%E4%B8%9A%E9%AA%8C%E8%AF%81%E4%B8%8E%E4%BF%A1%E4%BB%BB%E5%88%86%E7%BA%A7.md) · R1 10 / R2 3

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| A4-01 | R1 | 信任等级 | 待逐条核对 |
| A4-02 | R1 | T0 的能力 | 待逐条核对 |
| A4-03 | R1 | T1 的能力 | 待逐条核对 |
| A4-04 | R2 | T2 的能力 | 待逐条核对 |
| A4-05 | R1 | 资料收集 | 待逐条核对 |
| A4-06 | R2 | 自动核验 | 待逐条核对 |
| A4-07 | R1 | 制裁与受限地区筛查 | 待逐条核对 |
| A4-08 | R1 | 风险评分与例外队列 | 待逐条核对 |
| A4-09 | R1 | 模型使用资格 | [局部证据 #134](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/134) 同一商户 × 四种供应商资格 |
| A4-10 | R2 | 复核 | [局部证据 #159](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/159) 新版人工复核；旧稿不覆盖 |
| A4-11 | R1 | 文件保管 | 待逐条核对 |
| A4-12 | R1 | 结果与申诉 | 待逐条核对 |
| A4-13 | R1 | 验证的时机与费用 | 待逐条核对 |

## A5 · 钱包与按量计费（F06）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/A5-%E9%92%B1%E5%8C%85%E4%B8%8E%E6%8C%89%E9%87%8F%E8%AE%A1%E8%B4%B9.md) · R1 23 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| A5-01 | R1 | 计费原则 | 待逐条核对 |
| A5-02 | R1 | 计量单位 | 待逐条核对 |
| A5-03 | R1 | 计价方式 | 待逐条核对 |
| A5-04 | R1 | 价目表 | 待逐条核对 |
| A5-05 | R1 | 钱包 | 待逐条核对 |
| A5-06 | R1 | 充值 | 待逐条核对 |
| A5-07 | R2 | 自动充值 | 待逐条核对 |
| A5-08 | R1 | 不赠送额度 | 待逐条核对 |
| A5-09 | R1 | 事前预估 | 待逐条核对 |
| A5-10 | R1 | 冻结与结算 | 待逐条核对 |
| A5-11 | R1 | 事后明细 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 同一任务用量与发布结果对照 |
| A5-12 | R1 | 失败与被拦下的内容 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 发起前无调用与生成后有用量 |
| A5-13 | R1 | 预算 | 待逐条核对 |
| A5-14 | R1 | 余额不足 | 待逐条核对 |
| A5-15 | R1 | 免费资源的上限 | 待逐条核对 |
| A5-16 | R1 | 防滥用 | 待逐条核对 |
| A5-17 | R1 | 退款 | 待逐条核对 |
| A5-18 | R1 | 账单争议 | 待逐条核对 |
| A5-19 | R1 | 发票与收据 | [待人工 #148](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/148) · [局部证据 #147](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/147) 同号样票、错配拦截 |
| A5-21 | R1 | 汇率 | 待逐条核对 |
| A5-22 | R1 | 防止钱包被别人耗尽 | 待逐条核对 |
| A5-23 | R1 | 余额的用途 | 待逐条核对 |
| A5-24 | R1 | 第三方按次费用 | 待逐条核对 |
| A5-25 | R1 | 计费系统 | 待逐条核对 |

## A6 · 通知中心（F04/F06）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/A6-%E9%80%9A%E7%9F%A5%E4%B8%AD%E5%BF%83.md) · R1 8 / R2 5

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| A6-01 | R1 | 渠道 | 待逐条核对 |
| A6-02 | R1 | 网页推送 | 待逐条核对 |
| A6-03 | R1 | 事件目录 | 待逐条核对 |
| A6-04 | R1 | 个人偏好 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 个人通知首选及失败保值 |
| A6-05 | R1 | 询盘升级 | 待逐条核对 |
| A6-06 | R1 | 送达保障 | 待逐条核对 |
| A6-07 | R1 | 模板 | 待逐条核对 |
| A6-08 | R2 | 一键操作链接 | 待逐条核对 |
| A6-09 | R2 | 摘要 | 待逐条核对 |
| A6-10 | R2 | WhatsApp 通知 | 待逐条核对 |
| A6-11 | R2 | 微信通知 | 待逐条核对 |
| A6-13 | R2 | Telegram 通知 | 待逐条核对 |
| A6-14 | R1 | 实现方式 | 待逐条核对 |

## A7 · 帮助与支持（F01）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/A7-%E5%B8%AE%E5%8A%A9%E4%B8%8E%E6%94%AF%E6%8C%81.md) · R1 5 / R2 2

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| A7-01 | R1 | 帮助中心 | 待逐条核对 |
| A7-02 | R1 | 工单 | [简中 #200](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/200) 与 [#215](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/215) 英文桌面/390 断网重试及同号进度；自助诊断另验 |
| A7-03 | R1 | 自助诊断 | 待逐条核对 |
| A7-04 | R2 | AI 助手 | 待逐条核对 |
| A7-05 | R1 | 状态页 | 待逐条核对 |
| A7-06 | R2 | 更新日志 | 待逐条核对 |
| A7-07 | R1 | 反馈 | 待逐条核对 |

## B1 · 资料进件与解析（F02）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/B1-%E8%B5%84%E6%96%99%E8%BF%9B%E4%BB%B6%E4%B8%8E%E8%A7%A3%E6%9E%90.md) · R1 15 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| B1-01 | R1 | 支持的格式 | 待逐条核对 |
| B1-02 | R1 | 上传 | 待逐条核对 |
| B1-03 | R1 | 安全处理 | 待逐条核对 |
| B1-04 | R1 | 去重 | [局部证据 #141](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/141) 同型号两规格，换序重导不新增 |
| B1-05 | R1 | 文件分类 | 待逐条核对 |
| B1-06 | R1 | 版面解析 | 待逐条核对 |
| B1-07 | R1 | 文字识别 | 待逐条核对 |
| B1-08 | R1 | 事实抽取 | 待逐条核对 |
| B1-09 | R1 | 产品表导入 | [局部证据 #141](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/141) 原导入至规格与单元格证据 |
| B1-10 | R1 | 图片归属 | 待逐条核对 |
| B1-11 | R1 | 数据定级 | 待逐条核对 |
| B1-12 | R1 | 处理状态 | 待逐条核对 |
| B1-13 | R1 | 删除联动 | 待逐条核对 |
| B1-14 | R1 | 防提示注入 | 待逐条核对 |
| B1-15 | R1 | 导入器 | 待逐条核对 |

## B2 · 事实账本（F02）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/B2-%E4%BA%8B%E5%AE%9E%E8%B4%A6%E6%9C%AC.md) · R1 14 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| B2-01 | R1 | 事实结构 | 待逐条核对 |
| B2-02 | R1 | 来源类型 | 待逐条核对 |
| B2-03 | R1 | 状态 | 待逐条核对 |
| B2-04 | R1 | 风险等级 | 待逐条核对 |
| B2-05 | R1 | 高风险事实的证据 | 待逐条核对 |
| B2-06 | R1 | 原产地声明 | 待逐条核对 |
| B2-07 | R1 | 确认界面 | [局部证据 #141](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/141) 同一个来源变体，确认前保持原值 |
| B2-08 | R1 | 冲突处理 | 待逐条核对 |
| B2-09 | R1 | 证书管理 | 待逐条核对 |
| B2-10 | R1 | 证书到期 | [局部证据 #140](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/140) 回滚中过期声明阻断样例 |
| B2-11 | R1 | 使用追踪 | 待逐条核对 |
| B2-12 | R1 | 发布前校验 | 待逐条核对 |
| B2-13 | R1 | 声明扫描 | 待逐条核对 |
| B2-14 | R1 | 审计与导出 | 待逐条核对 |

## B3 · 企业与品牌档案（F02）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/B3-%E4%BC%81%E4%B8%9A%E4%B8%8E%E5%93%81%E7%89%8C%E6%A1%A3%E6%A1%88.md) · R1 8 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| B3-01 | R1 | 公司档案 | 待逐条核对 |
| B3-02 | R1 | 贸易条款 | 待逐条核对 |
| B3-03 | R1 | 联系方式 | 待逐条核对 |
| B3-04 | R1 | 品牌标识 | 待逐条核对 |
| B3-05 | R1 | 品牌色与字体 | 待逐条核对 |
| B3-06 | R1 | 品牌语气 | 待逐条核对 |
| B3-07 | R1 | 公司故事 | 待逐条核对 |
| B3-08 | R1 | 工厂与团队图库 | 待逐条核对 |

## B4 · 产品信息管理（F02）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/B4-%E4%BA%A7%E5%93%81%E4%BF%A1%E6%81%AF%E7%AE%A1%E7%90%86.md) · R1 11 / R2 2

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| B4-01 | R1 | 分类 | 待逐条核对 |
| B4-02 | R1 | 产品主数据 | 待逐条核对 |
| B4-03 | R1 | 规格变体 | [局部证据 #141](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/141) 同型号双规格，单项更正保持另一项 |
| B4-04 | R1 | 包装与物流信息 | 待逐条核对 |
| B4-05 | R1 | 价格展示 | 待逐条核对 |
| B4-06 | R1 | 媒体与文件 | 待逐条核对 |
| B4-07 | R1 | 多语言文案 | 待逐条核对 |
| B4-08 | R1 | 完整度 | 待逐条核对 |
| B4-09 | R1 | 批量操作 | 待逐条核对 |
| B4-10 | R2 | 关联 | 待逐条核对 |
| B4-11 | R1 | 目标市场认证提示 | 待逐条核对 |
| B4-12 | R2 | 规格书生成 | 待逐条核对 |
| B4-13 | R1 | 版本历史 | 待逐条核对 |

## B5 · 素材库（F02）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/B5-%E7%B4%A0%E6%9D%90%E5%BA%93.md) · R1 6 / R2 3

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| B5-01 | R1 | 素材来源标记 | 待逐条核对 |
| B5-02 | R1 | 派生图 | 待逐条核对 |
| B5-03 | R1 | 替代文本 | [待人工 #151](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/151) · [局部证据 #149](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/149) 源未定位时 0 项可写；另九项待定位 |
| B5-04 | R1 | 基础修图 | 待逐条核对 |
| B5-05 | R2 | 场景合成 | 待逐条核对 |
| B5-06 | R2 | 内容凭证 | 待逐条核对 |
| B5-07 | R1 | 侵权提示 | 待逐条核对 |
| B5-08 | R2 | 视频处理 | 待逐条核对 |
| B5-09 | R1 | 检索与清理 | 待逐条核对 |

## B6 · 行业包：灯饰与小家电全品类（F02/F09）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/B6-%E8%A1%8C%E4%B8%9A%E5%8C%85-%E7%81%AF%E9%A5%B0%E4%B8%8E%E5%B0%8F%E5%AE%B6%E7%94%B5%E5%85%A8%E5%93%81%E7%B1%BB.md) · R1 13 / R2 2

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| B6-01 | R1 | 属性字典分三层 | 待逐条核对 |
| B6-02 | R1 | 灯饰全品类 | 待逐条核对 |
| B6-03 | R1 | 小家电全品类 | 待逐条核对 |
| B6-04 | R1 | 认证矩阵 | 待逐条核对 |
| B6-05 | R1 | 声明措辞规则 | 待逐条核对 |
| B6-06 | R1 | 声明风险高的品类 | 待逐条核对 |
| B6-07 | R1 | 自定义属性 | 待逐条核对 |
| B6-08 | R1 | 建设顺序 | 待逐条核对 |
| B6-09 | R2 | 未经评估的品类 | 待逐条核对 |
| B6-10 | R1 | 页面与区块预设 | 待逐条核对 |
| B6-11 | R1 | 询价表单字段 | 待逐条核对 |
| B6-12 | R1 | 术语种子 | 待逐条核对 |
| B6-13 | R2 | 社媒内容支柱 | 待逐条核对 |
| B6-14 | R1 | 评估集 | 待逐条核对 |
| B6-15 | R1 | 版本与发布 | 待逐条核对 |

## B7 · 术语库与翻译记忆（F02）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/B7-%E6%9C%AF%E8%AF%AD%E5%BA%93%E4%B8%8E%E7%BF%BB%E8%AF%91%E8%AE%B0%E5%BF%86.md) · R1 3 / R2 2

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| B7-01 | R1 | 术语 | 待逐条核对 |
| B7-02 | R1 | 禁译词 | 待逐条核对 |
| B7-03 | R1 | 强制使用 | 待逐条核对 |
| B7-04 | R2 | 翻译记忆 | 待逐条核对 |
| B7-05 | R2 | 变更联动 | 待逐条核对 |

## C1 · 站点配置与组件库（F03/F09）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/C1-%E7%AB%99%E7%82%B9%E9%85%8D%E7%BD%AE%E4%B8%8E%E7%BB%84%E4%BB%B6%E5%BA%93.md) · R1 9 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| C1-01 | R1 | 配置结构 | 待逐条核对 |
| C1-02 | R1 | 单一结构定义 | 待逐条核对 |
| C1-03 | R1 | 事实引用 | 待逐条核对 |
| C1-04 | R1 | 主题 | 待逐条核对 |
| C1-05 | R1 | 组件要求 | 待逐条核对 |
| C1-06 | R1 | 必需区块 | 待逐条核对 |
| C1-07 | R1 | 不允许自定义代码 | 待逐条核对 |
| C1-08 | R1 | 组件版本与迁移 | 待逐条核对 |
| C1-09 | R1 | 视觉回归 | 待逐条核对 |

## C2 · AI 建站（F02）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/C2-AI-%E5%BB%BA%E7%AB%99.md) · R1 12 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| C2-01 | R1 | 输入 | 待逐条核对 |
| C2-02 | R1 | 站点规划 | 待逐条核对 |
| C2-03 | R1 | 页面生成 | 待逐条核对 |
| C2-04 | R1 | 默认页面集 | 待逐条核对 |
| C2-05 | R1 | 产品页用模板 | 待逐条核对 |
| C2-06 | R1 | 无素材不造假 | 待逐条核对 |
| C2-07 | R1 | 素材匹配 | 待逐条核对 |
| C2-08 | R1 | 文案 | 待逐条核对 |
| C2-09 | R1 | 生成后自检 | 待逐条核对 |
| C2-10 | R1 | 多版式 | 待逐条核对 |
| C2-11 | R1 | 局部重新生成 | 待逐条核对 |
| C2-12 | R1 | 预算 | 待逐条核对 |

## C3 · 可视化编辑器（F03）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/C3-%E5%8F%AF%E8%A7%86%E5%8C%96%E7%BC%96%E8%BE%91%E5%99%A8.md) · R1 14 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| C3-01 | R1 | 桌面拖拽 | 待逐条核对 |
| C3-02 | R1 | 手机简易模式 | 待逐条核对 |
| C3-03 | R1 | 事实绑定字段 | 待逐条核对 |
| C3-04 | R1 | 素材选择器 | 待逐条核对 |
| C3-05 | R1 | 权限 | 待逐条核对 |
| C3-06 | R1 | 自动保存 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 390 保值与 [#211](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/211) 桌面两秒原型、断网重连保两份；非真实持久化 |
| C3-07 | R1 | 编辑锁 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 390px 编辑锁只读／恢复；非正式并发 |
| C3-08 | R1 | 撤销与历史 | [#218](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/218) 局部证据：仅撤 AI 保留后续手改 vs 普通撤销，两种各自重做 |
| C3-09 | R1 | 预览 | [局部证据 #156](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/156) 七天/撤销/匿名失效；真实签名和 noindex 另验 |
| C3-10 | R1 | 页面管理 | 待逐条核对 |
| C3-11 | R1 | 全局样式 | 待逐条核对 |
| C3-12 | R1 | 表单设置 | 待逐条核对 |
| C3-13 | R1 | 实时提示 | 待逐条核对 |
| C3-14 | R1 | 行内 AI | [#218](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/218) 既有 E2 确认应用与按 AI 批撤回的局部证据；未确认全量行内行为 |
| C3-15 | R2 | 多语言编辑 | 待逐条核对 |

## C4 · AI 对话改站（F02/F03）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/C4-AI-%E5%AF%B9%E8%AF%9D%E6%94%B9%E7%AB%99.md) · R1 9 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| C4-01 | R1 | 指令入口 | 待逐条核对 |
| C4-02 | R1 | 意图识别 | 待逐条核对 |
| C4-03 | R1 | 输出是补丁 | 待逐条核对 |
| C4-04 | R1 | 先看后应用 | 待逐条核对 |
| C4-05 | R1 | 不能碰事实值 | 待逐条核对 |
| C4-06 | R1 | 不能发布 | 待逐条核对 |
| C4-07 | R1 | 批量指令 | 待逐条核对 |
| C4-08 | R1 | 失败处理 | 待逐条核对 |
| C4-09 | R1 | 记录 | 待逐条核对 |

## C5 · 多语言与本地化（F03/F09）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/C5-%E5%A4%9A%E8%AF%AD%E8%A8%80%E4%B8%8E%E6%9C%AC%E5%9C%B0%E5%8C%96.md) · R1 2 / R2 6

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| C5-01 | R1 | 语言结构 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 十套站模板语种绑定样例 |
| C5-02 | R2 | 语言清单 | 待逐条核对 |
| C5-03 | R2 | 翻译流程 | 待逐条核对 |
| C5-04 | R2 | 地址结构 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 80 张原桌面→手机同语言；实际链接结构另验 |
| C5-05 | R2 | 翻译状态 | [局部证据 #190](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/190) 同号变更前后拒写旧译文，历史数量不回填 |
| C5-06 | R2 | 质量检查 | 待逐条核对 |
| C5-08 | R2 | 法律页面 | 待逐条核对 |
| C5-09 | R1 | R1 的三个语言版本 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 170 张原桌面切换，代表跨端浏览验证 |

## C6 · 发布、版本与自动质检（F03）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/C6-%E5%8F%91%E5%B8%83-%E7%89%88%E6%9C%AC%E4%B8%8E%E8%87%AA%E5%8A%A8%E8%B4%A8%E6%A3%80.md) · R1 9 / R2 3

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| C6-01 | R1 | 发布流程 | 待逐条核对 |
| C6-02 | R1 | 阻断项 | [局部证据 #140](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/140) 过期声明阻断回滚的新发布 |
| C6-03 | R1 | 警告项 | 待逐条核对 |
| C6-04 | R1 | 质检报告 | 待逐条核对 |
| C6-05 | R1 | 谁来发布 | 待逐条核对 |
| C6-06 | R2 | 自动同步类发布 | 待逐条核对 |
| C6-07 | R1 | 不可变版本 | 待逐条核对 |
| C6-08 | R1 | 回滚 | [局部证据 #140](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/140) 同源新复检；原历史保留 |
| C6-09 | R1 | 失败自愈 | 待逐条核对 |
| C6-10 | R2 | 定时发布 | 待逐条核对 |
| C6-11 | R1 | 变更摘要 | 待逐条核对 |
| C6-12 | R2 | 增量构建 | 待逐条核对 |

## C7 · 买家站点渲染与托管（F03/F09）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/C7-%E4%B9%B0%E5%AE%B6%E7%AB%99%E7%82%B9%E6%B8%B2%E6%9F%93%E4%B8%8E%E6%89%98%E7%AE%A1.md) · R1 11 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| C7-01 | R1 | 渲染 | 待逐条核对 |
| C7-02 | R1 | 存储 | 待逐条核对 |
| C7-03 | R1 | 路由 Worker | 待逐条核对 |
| C7-04 | R1 | 安全响应头 | 待逐条核对 |
| C7-05 | R1 | 域隔离 | 待逐条核对 |
| C7-06 | R1 | 买家端接口 | 待逐条核对 |
| C7-07 | R1 | 图片 | 待逐条核对 |
| C7-08 | R1 | 性能预算 | 待逐条核对 |
| C7-09 | R1 | 站点状态 | 待逐条核对 |
| C7-10 | R2 | 站内搜索 | 待逐条核对 |
| C7-11 | R1 | 监控 | 待逐条核对 |
| C7-12 | R1 | 预览环境 | 待逐条核对 |

## C8 · 域名与证书（F03）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/C8-%E5%9F%9F%E5%90%8D%E4%B8%8E%E8%AF%81%E4%B9%A6.md) · R1 12 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| C8-01 | R1 | 平台子域名 | [局部证据：D07 平台子域 T0 回环与验证入口](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/199) |
| C8-02 | R1 | 绑定自有域名 | 待逐条核对 |
| C8-03 | R1 | 接入指引 | 待逐条核对 |
| C8-04 | R1 | 所有权验证 | 待逐条核对 |
| C8-05 | R1 | 域名商识别 | 待逐条核对 |
| C8-06 | R1 | 状态轮询 | 待逐条核对 |
| C8-07 | R1 | 主域与跳转 | 待逐条核对 |
| C8-08 | R1 | 解绑与清理 | 待逐条核对 |
| C8-09 | R2 | 健康监控 | 待逐条核对 |
| C8-10 | R1 | 安全检查 | 待逐条核对 |
| C8-11 | R1 | 数量与成本 | 待逐条核对 |
| C8-12 | R1 | 邮件解析 | 待逐条核对 |
| C8-13 | R1 | 企业邮箱指引 | 待逐条核对 |

## C9 · 搜索与 AI 搜索可见性（F11）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/C9-%E6%90%9C%E7%B4%A2%E4%B8%8E-AI-%E6%90%9C%E7%B4%A2%E5%8F%AF%E8%A7%81%E6%80%A7.md) · R1 5 / R2 3

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| C9-01 | R1 | 基础项 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) S02 六条样例四语草稿；输出另验 |
| C9-02 | R1 | 结构化数据 | 待逐条核对 |
| C9-03 | R1 | 分享卡片 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) S02 分享卡标题样例，不声称已索引 |
| C9-04 | R1 | 面向 AI 搜索 | 待逐条核对 |
| C9-05 | R1 | 不批量造页 | 待逐条核对 |
| C9-06 | R2 | 跨租户相似度 | 待逐条核对 |
| C9-07 | R2 | 站长工具 | 待逐条核对 |
| C9-09 | R2 | 主动推送 | 待逐条核对 |

## C10 · 合规组件与法律页面（F04/F09）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/C10-%E5%90%88%E8%A7%84%E7%BB%84%E4%BB%B6%E4%B8%8E%E6%B3%95%E5%BE%8B%E9%A1%B5%E9%9D%A2.md) · R1 4 / R2 4

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| C10-01 | R1 | 法律页面生成 | 待逐条核对 |
| C10-02 | R1 | Cookie 同意 | 待逐条核对 |
| C10-03 | R1 | 表单同意 | 待逐条核对 |
| C10-04 | R2 | AI 标注 | 待逐条核对 |
| C10-05 | R1 | 举报入口 | 待逐条核对 |
| C10-06 | R2 | 数据主体请求 | 待逐条核对 |
| C10-07 | R2 | 公司信息页 | 待逐条核对 |
| C10-08 | R2 | 无障碍声明 | 待逐条核对 |

## D1 · 询盘入口（F04/F09）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/D1-%E8%AF%A2%E7%9B%98%E5%85%A5%E5%8F%A3.md) · R1 11 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| D1-01 | R1 | 入口 | 待逐条核对 |
| D1-02 | R2 | 询盘车 | 待逐条核对 |
| D1-03 | R1 | 附件 | 待逐条核对 |
| D1-04 | R1 | 反垃圾 | 待逐条核对 |
| D1-05 | R1 | 来源归因 | 待逐条核对 |
| D1-06 | R1 | 可靠投递 | 待逐条核对 |
| D1-07 | R1 | 每日自测 | 待逐条核对 |
| D1-08 | R1 | 买家回执 | 待逐条核对 |
| D1-09 | R1 | 信息补全 | 待逐条核对 |
| D1-10 | R1 | 质量评分 | 待逐条核对 |
| D1-11 | R1 | WhatsApp 记录 | 待逐条核对 |
| D1-12 | R1 | 最少收集 | 待逐条核对 |

## D2 · 询盘收件箱（F04）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/D2-%E8%AF%A2%E7%9B%98%E6%94%B6%E4%BB%B6%E7%AE%B1.md) · R1 12 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| D2-01 | R1 | 列表与筛选 | 待逐条核对 |
| D2-02 | R1 | 详情 | [#214](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/214) 同号及 SKU / 备注 / 附件保留，两端原入口与临时失败实点 |
| D2-03 | R1 | 状态 | [#214](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/214) 局部证据：已排队返回、临时邮件服务接收与待回复分离，两端原入口实点 |
| D2-04 | R1 | 分配 | [局部证据 #158](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/158) 原询盘移交遇并发不覆盖 |
| D2-05 | R1 | 响应计时 | [局部证据 #158](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/158) 同一首响截止 12:24 不重置 |
| D2-06 | R1 | 内部协作 | 待逐条核对 |
| D2-07 | R1 | 合并重复 | 待逐条核对 |
| D2-08 | R1 | 个人数据保护 | 待逐条核对 |
| D2-09 | R1 | 快捷操作 | 待逐条核对 |
| D2-10 | R1 | 导出 | 待逐条核对 |
| D2-11 | R1 | 保留期限 | 待逐条核对 |
| D2-12 | R1 | 实现与多渠道汇入 | 待逐条核对 |

## D3 · 回复助手与邮件通道（F04）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/D3-%E5%9B%9E%E5%A4%8D%E5%8A%A9%E6%89%8B%E4%B8%8E%E9%82%AE%E4%BB%B6%E9%80%9A%E9%81%93.md) · R1 8 / R2 3

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| D3-01 | R1 | 起草回复 | 待逐条核对 |
| D3-02 | R1 | 不替商户承诺 | 待逐条核对 |
| D3-03 | R1 | 多种语气 | 待逐条核对 |
| D3-04 | R1 | 发送方式一 | 待逐条核对 |
| D3-05 | R1 | 发送方式二 | 待逐条核对 |
| D3-06 | R1 | 人工确认 | 待逐条核对 |
| D3-07 | R1 | 模板 | 待逐条核对 |
| D3-08 | R2 | 附件 | 待逐条核对 |
| D3-09 | R2 | 跟进提醒 | 待逐条核对 |
| D3-10 | R1 | 发送保护 | 待逐条核对 |
| D3-11 | R2 | 回复回流 | 待逐条核对 |

## D4 · 客户与线索（F04）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/D4-%E5%AE%A2%E6%88%B7%E4%B8%8E%E7%BA%BF%E7%B4%A2.md) · R1 1 / R2 6

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| D4-01 | R1 | 联系人与公司 | 待逐条核对 |
| D4-02 | R2 | 商机 | 待逐条核对 |
| D4-03 | R2 | 时间线 | 待逐条核对 |
| D4-04 | R2 | 任务与提醒 | [#219](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/219) 原 D46 自指派及同组织任务回执、完成状态，未实发提醒 |
| D4-05 | R2 | 分组与标签 | 待逐条核对 |
| D4-06 | R2 | 导入 | 待逐条核对 |
| D4-08 | R2 | 数据权利 | 待逐条核对 |

## D5 · 站点 AI 客服（F04/F09）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/D5-%E7%AB%99%E7%82%B9-AI-%E5%AE%A2%E6%9C%8D.md) · R1 0 / R2 9

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| D5-01 | R2 | 聊天窗 | 待逐条核对 |
| D5-02 | R2 | 留资引导 | 待逐条核对 |
| D5-03 | R2 | 边界 | 待逐条核对 |
| D5-04 | R2 | 模型 | 待逐条核对 |
| D5-05 | R2 | 防滥用 | 待逐条核对 |
| D5-06 | R2 | 人工接管 | 待逐条核对 |
| D5-07 | R2 | WhatsApp 接入 | 待逐条核对 |
| D5-08 | R2 | 会话中枢 | 待逐条核对 |
| D5-09 | R2 | 计费 | 待逐条核对 |

## E1 · 报价单与形式发票（F05）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/E1-%E6%8A%A5%E4%BB%B7%E5%8D%95%E4%B8%8E%E5%BD%A2%E5%BC%8F%E5%8F%91%E7%A5%A8.md) · R1 0 / R2 11

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| E1-01 | R2 | 报价内容 | 待逐条核对 |
| E1-02 | R2 | 样品单 | 待逐条核对 |
| E1-03 | R2 | AI 预填 | 待逐条核对 |
| E1-04 | R2 | 人工批准 | 待逐条核对 |
| E1-05 | R2 | 单据生成 | 待逐条核对 |
| E1-06 | R2 | 在线查看 | [局部证据：两品牌旧版只读和进入新版](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/201) |
| E1-07 | R2 | 版本 | [局部证据：同一链接、重新核对，再独立确认](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/201) |
| E1-08 | R2 | 形式发票上的收款信息 | 待逐条核对 |
| E1-09 | R2 | 状态 | 待逐条核对 |
| E1-10 | R2 | 条款模板 | 待逐条核对 |
| E1-11 | R2 | 不代算税费 | 待逐条核对 |

## E2 · 支付机构连接（F05）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/E2-%E6%94%AF%E4%BB%98%E6%9C%BA%E6%9E%84%E8%BF%9E%E6%8E%A5.md) · R1 0 / R2 15

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| E2-01 | R2 | 前置条件 | 待逐条核对 |
| E2-02 | R2 | 新加坡、马来西亚 | 待逐条核对 |
| E2-03 | R2 | Airwallex | 待逐条核对 |
| E2-04 | R2 | Stripe | 待逐条核对 |
| E2-05 | R2 | 银行转账 | 待逐条核对 |
| E2-06 | R2 | 连接方式 | 待逐条核对 |
| E2-07 | R2 | 能力同步 | 待逐条核对 |
| E2-08 | R2 | 收款账户指纹 | 待逐条核对 |
| E2-09 | R2 | 断开 | 待逐条核对 |
| E2-10 | R2 | 测试模式 | 待逐条核对 |
| E2-11 | R2 | 接口抽象 | 待逐条核对 |
| E2-12 | R2 | PayPal | 待逐条核对 |
| E2-13 | R2 | 贴付款链接或收款码 | 待逐条核对 |
| E2-14 | R2 | 接口级接入的先后 | 待逐条核对 |
| E2-16 | R2 | 支付编排的底座 | 待逐条核对 |

## E3 · 收款单与里程碑（F05）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/E3-%E6%94%B6%E6%AC%BE%E5%8D%95%E4%B8%8E%E9%87%8C%E7%A8%8B%E7%A2%91.md) · R1 0 / R2 10

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| E3-01 | R2 | 付款计划 | 待逐条核对 |
| E3-02 | R2 | 支付链接 | 待逐条核对 |
| E3-03 | R2 | 链接属性 | 待逐条核对 |
| E3-04 | R2 | 买家付款页 | 待逐条核对 |
| E3-05 | R2 | 额度与风控 | 待逐条核对 |
| E3-06 | R2 | 状态 | [局部证据 #155](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/155) 同笔订金待核、机构待确认和已到账分开 |
| E3-07 | R2 | 回调处理 | 待逐条核对 |
| E3-08 | R2 | 通知 | 待逐条核对 |
| E3-09 | R2 | 银行转账核销 | [局部证据 #155](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/155) 水单待核不退回待付；实际核销另验 |
| E3-10 | R2 | 订单跟踪 | 待逐条核对 |

## E4 · 对账、退款与争议（F05）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/E4-%E5%AF%B9%E8%B4%A6-%E9%80%80%E6%AC%BE%E4%B8%8E%E4%BA%89%E8%AE%AE.md) · R1 0 / R2 6

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| E4-01 | R2 | 流水 | 待逐条核对 |
| E4-02 | R2 | 报表 | 待逐条核对 |
| E4-03 | R2 | 退款 | 待逐条核对 |
| E4-04 | R2 | 争议与拒付 | 待逐条核对 |
| E4-05 | R2 | 拒付率监控 | 待逐条核对 |
| E4-06 | R2 | 税务提示 | 待逐条核对 |

## F1 · 社媒账号连接（F08）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/F1-%E7%A4%BE%E5%AA%92%E8%B4%A6%E5%8F%B7%E8%BF%9E%E6%8E%A5.md) · R1 0 / R2 8

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| F1-01 | R2 | 接入方式 | 待逐条核对 |
| F1-02 | R2 | 支持的平台 | 待逐条核对 |
| F1-03 | R2 | 租户映射 | 待逐条核对 |
| F1-04 | R2 | 前置检查 | 待逐条核对 |
| F1-05 | R2 | 健康监控 | 待逐条核对 |
| F1-06 | R2 | 断开 | 待逐条核对 |
| F1-07 | R2 | 接口抽象 | 待逐条核对 |
| F1-08 | R2 | 聚合商尽调 | 待逐条核对 |

## F2 · 内容计划（F08）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/F2-%E5%86%85%E5%AE%B9%E8%AE%A1%E5%88%92.md) · R1 0 / R2 9

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| F2-01 | R2 | 输入 | 待逐条核对 |
| F2-02 | R2 | 四周日历 | 待逐条核对 |
| F2-03 | R2 | 多样性规则 | 待逐条核对 |
| F2-04 | R2 | 单条帖子的构成 | 待逐条核对 |
| F2-05 | R2 | 按平台改写 | 待逐条核对 |
| F2-06 | R2 | 链接策略 | 待逐条核对 |
| F2-07 | R2 | 发布时间 | [#210](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/210) 上海租户和纽约市场同帖跨日、取消／恢复局部证据 |
| F2-08 | R2 | 商户设定 | 待逐条核对 |
| F2-09 | R2 | 素材缺口 | 待逐条核对 |

## F3 · 自动发布与闸门（F08）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/F3-%E8%87%AA%E5%8A%A8%E5%8F%91%E5%B8%83%E4%B8%8E%E9%97%B8%E9%97%A8.md) · R1 0 / R2 16

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| F3-01 | R2 | 常设授权 | 待逐条核对 |
| F3-02 | R2 | 闸门一：事实 | 待逐条核对 |
| F3-03 | R2 | 闸门二：平台规则 | 待逐条核对 |
| F3-04 | R2 | 闸门三：独特性 | 待逐条核对 |
| F3-05 | R2 | 闸门四：素材 | 待逐条核对 |
| F3-06 | R2 | 闸门五：额度与幂等 | 待逐条核对 |
| F3-07 | R2 | 闸门六：日历 | 待逐条核对 |
| F3-08 | R2 | 闸门七：授权与状态 | 待逐条核对 |
| F3-09 | R2 | TikTok 例外 | 待逐条核对 |
| F3-10 | R2 | 每周预告 | 待逐条核对 |
| F3-11 | R2 | 发布与重试 | 待逐条核对 |
| F3-12 | R2 | 自动暂停 | 待逐条核对 |
| F3-13 | R2 | 一键停止 | 待逐条核对 |
| F3-14 | R2 | 事后处理 | 待逐条核对 |
| F3-15 | R2 | 留痕 | 待逐条核对 |
| F3-16 | R2 | 新商户的默认设置 | 待逐条核对 |

## F4 · 媒体制作（F08）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/F4-%E5%AA%92%E4%BD%93%E5%88%B6%E4%BD%9C.md) · R1 0 / R2 9

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| F4-01 | R2 | 图文卡片 | 待逐条核对 |
| F4-02 | R2 | 多比例 | 待逐条核对 |
| F4-03 | R2 | 多图帖 | 待逐条核对 |
| F4-04 | R2 | 短视频 | 待逐条核对 |
| F4-05 | R2 | 音乐 | 待逐条核对 |
| F4-06 | R2 | 规格校验 | 待逐条核对 |
| F4-07 | R2 | 标记 | 待逐条核对 |
| F4-09 | R2 | 生成式视频 | 待逐条核对 |
| F4-10 | R2 | 视频供应商可替换 | 待逐条核对 |

## G1 · 站点统计（F11）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/G1-%E7%AB%99%E7%82%B9%E7%BB%9F%E8%AE%A1.md) · R1 7 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| G1-01 | R1 | 事件 | 待逐条核对 |
| G1-02 | R1 | 不用 Cookie | 待逐条核对 |
| G1-03 | R1 | 地理 | 待逐条核对 |
| G1-04 | R1 | 过滤 | 待逐条核对 |
| G1-05 | R1 | 看板 | 待逐条核对 |
| G1-06 | R1 | 存储 | 待逐条核对 |
| G1-07 | R2 | 第三方统计 | 待逐条核对 |
| G1-08 | R1 | 实现 | 待逐条核对 |

## G2 · 询盘漏斗与归因（F11）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/G2-%E8%AF%A2%E7%9B%98%E6%BC%8F%E6%96%97%E4%B8%8E%E5%BD%92%E5%9B%A0.md) · R1 0 / R2 5

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| G2-01 | R2 | 漏斗 | 待逐条核对 |
| G2-02 | R2 | 拆分维度 | 待逐条核对 |
| G2-03 | R2 | 归因规则 | 待逐条核对 |
| G2-04 | R2 | 响应时效 | 待逐条核对 |
| G2-05 | R2 | 流失提示 | 待逐条核对 |

## G3 · 社媒效果回流（F11）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/G3-%E7%A4%BE%E5%AA%92%E6%95%88%E6%9E%9C%E5%9B%9E%E6%B5%81.md) · R1 0 / R2 5

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| G3-01 | R2 | 帖子数据 | 待逐条核对 |
| G3-02 | R2 | 站内转化 | 待逐条核对 |
| G3-03 | R2 | 回写计划 | 待逐条核对 |
| G3-04 | R2 | 平台对比 | 待逐条核对 |
| G3-05 | R2 | 缺口说明 | 待逐条核对 |

## G4 · 经营周报（F11）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/G4-%E7%BB%8F%E8%90%A5%E5%91%A8%E6%8A%A5.md) · R1 0 / R2 5

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| G4-01 | R2 | 内容 | 待逐条核对 |
| G4-02 | R2 | 待办 | 待逐条核对 |
| G4-03 | R2 | 三条建议 | 待逐条核对 |
| G4-04 | R2 | 发送 | 待逐条核对 |
| G4-05 | R2 | 语言 | 待逐条核对 |

## H1 · 模型网关与模型选择（F08）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/H1-%E6%A8%A1%E5%9E%8B%E7%BD%91%E5%85%B3%E4%B8%8E%E6%A8%A1%E5%9E%8B%E9%80%89%E6%8B%A9.md) · R1 25 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| H1-01 | R1 | 统一协议与网关 | 待逐条核对 |
| H1-02 | R1 | 端点登记 | 待逐条核对 |
| H1-03 | R1 | 限制类别 | 待逐条核对 |
| H1-04 | R1 | 供应商政策表 | 待逐条核对 |
| H1-05 | R1 | 商户资格 | [局部证据 #134](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/134) 四种独立资格及证据展示 |
| H1-06 | R1 | 判定看什么 | 待逐条核对 |
| H1-07 | R1 | 首批 20 家 | 待逐条核对 |
| H1-08 | R1 | 核验之前用什么 | [局部证据 #134](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/134) 未知不能选择受限示例 |
| H1-09 | R1 | 路由函数 | [局部证据 #138](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/138) 主备与预算、资格分支；函数另验 |
| H1-10 | R1 | 硬规则 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 撤回前已排队的同号跨模块样例 |
| H1-11 | R1 | 数据库守卫 | 待逐条核对 |
| H1-12 | R1 | 商户选模型 | [局部证据 #138](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/138) 七项主备及中英两种尺寸；供应商正式字段另验 |
| H1-13 | R1 | 检查类任务的模型 | [局部证据 #138](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/138) 检查候选必须过评估；不改闸门 |
| H1-14 | R1 | 脱敏 | 待逐条核对 |
| H1-15 | R1 | 保护性上限 | [局部证据 #138](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/138) 预算耗尽不调用、不切备绕过 |
| H1-16 | R1 | 计量 | 待逐条核对 |
| H1-17 | R1 | 可靠性 | 待逐条核对 |
| H1-18 | R1 | 结构化输出 | 待逐条核对 |
| H1-19 | R1 | 降本手段 | 待逐条核对 |
| H1-20 | R1 | 研发与生产分开 | 待逐条核对 |
| H1-21 | R1 | 供应商条款台账 | 待逐条核对 |
| H1-22 | R1 | 境内处理同意书 | [原简中 #134](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/134) 与 [#209](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/209) v1.3 中英桌面/390、新版重新签署、成员只读；未执行实际同意 |
| H1-23 | R1 | 第二道防线：密钥白名单 | 待逐条核对 |
| H1-24 | R1 | 接入所有模型 | 待逐条核对 |
| H1-25 | R1 | 网关的安全 | 待逐条核对 |
| H1-26 | R2 | 面向买家的客服 | 待逐条核对 |

## H2 · 工作流（F02/F08）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/H2-%E5%B7%A5%E4%BD%9C%E6%B5%81.md) · R1 9 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| H2-01 | R1 | 工作流清单 | 待逐条核对 |
| H2-02 | R2 | R2 新增 | 待逐条核对 |
| H2-03 | R1 | 步骤幂等 | 待逐条核对 |
| H2-04 | R1 | 负载只带编号 | 待逐条核对 |
| H2-05 | R1 | 状态镜像 | 待逐条核对 |
| H2-06 | R1 | 人工等待点 | 待逐条核对 |
| H2-07 | R1 | 补偿 | 待逐条核对 |
| H2-08 | R1 | 公平调度 | 待逐条核对 |
| H2-09 | R1 | 成本与耗时 | 待逐条核对 |
| H2-10 | R1 | 引擎可替换 | 待逐条核对 |

## H3 · 提示词与评估（F08/F10）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/H3-%E6%8F%90%E7%A4%BA%E8%AF%8D%E4%B8%8E%E8%AF%84%E4%BC%B0.md) · R1 7 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| H3-01 | R1 | 提示词登记 | 待逐条核对 |
| H3-02 | R1 | 按模型分别调 | 待逐条核对 |
| H3-03 | R1 | 评估集 | 待逐条核对 |
| H3-04 | R1 | 在生产模型上跑 | 待逐条核对 |
| H3-05 | R1 | 线上质量信号 | 待逐条核对 |
| H3-06 | R1 | 攻击用例集 | 待逐条核对 |
| H3-07 | R2 | 灰度 | 待逐条核对 |
| H3-08 | R1 | 实现 | 待逐条核对 |

## H4 · 检索与知识（F02/F08）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/H4-%E6%A3%80%E7%B4%A2%E4%B8%8E%E7%9F%A5%E8%AF%86.md) · R1 6 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| H4-01 | R1 | 先查事实 | 待逐条核对 |
| H4-02 | R1 | 文档检索 | 待逐条核对 |
| H4-03 | R1 | 租户隔离 | 待逐条核对 |
| H4-04 | R1 | 平台知识库 | 待逐条核对 |
| H4-05 | R1 | 更新 | 待逐条核对 |
| H4-06 | R1 | 可追溯 | 待逐条核对 |

## H5 · 安全护栏（F02/F08）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/H5-%E5%AE%89%E5%85%A8%E6%8A%A4%E6%A0%8F.md) · R1 7 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| H5-01 | R1 | 不可信内容隔离 | 待逐条核对 |
| H5-02 | R1 | 注入检测 | 待逐条核对 |
| H5-03 | R1 | 模型没有工具 | 待逐条核对 |
| H5-04 | R1 | 输出检查 | 待逐条核对 |
| H5-05 | R1 | 行业规则 | 待逐条核对 |
| H5-06 | R1 | 买家侧隔离 | 待逐条核对 |
| H5-07 | R1 | 输入限制 | 待逐条核对 |

## H6 · 自主度与常设授权（F08）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/H6-%E8%87%AA%E4%B8%BB%E5%BA%A6%E4%B8%8E%E5%B8%B8%E8%AE%BE%E6%8E%88%E6%9D%83.md) · R1 3 / R2 2

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| H6-01 | R1 | 四个等级 | 待逐条核对 |
| H6-02 | R1 | 各动作的等级 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) AP-301 必经人工；不能升 L2 |
| H6-03 | R2 | 授权记录 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) D15 原询盘回执撤销、提醒重新签署 |
| H6-04 | R1 | 停止开关 | [局部证据 #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) 原暂停按钮有确认取消 |
| H6-05 | R2 | 升级路径 | 待逐条核对 |

## H7 · 经营助手（对话入口）（F08）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/H7-%E7%BB%8F%E8%90%A5%E5%8A%A9%E6%89%8B-%E5%AF%B9%E8%AF%9D%E5%85%A5%E5%8F%A3.md) · R1 0 / R2 8

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| H7-01 | R2 | 入口 | 待逐条核对 |
| H7-02 | R2 | 能办的事 | 待逐条核对 |
| H7-03 | R2 | 意图路由 | 待逐条核对 |
| H7-04 | R2 | 权限不变 | [局部证据 #192](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/192) D50 无权只读，不能借助手发送 |
| H7-05 | R2 | 自主度不变 | [局部证据 #192](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/192) 同一报价，条件缺失不能发送；真正执行另验 |
| H7-06 | R2 | 上下文 | 待逐条核对 |
| H7-07 | R2 | 模型 | 待逐条核对 |
| H7-08 | R2 | 记录 | 待逐条核对 |

## I1 · 平台运营台（F07/F10）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/I1-%E5%B9%B3%E5%8F%B0%E8%BF%90%E8%90%A5%E5%8F%B0.md) · R1 8 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| I1-01 | R1 | 租户总览 | 待逐条核对 |
| I1-02 | R1 | 五个队列 | 待逐条核对 |
| I1-03 | R1 | 处置动作 | 待逐条核对 |
| I1-04 | R1 | 功能开关 | 待逐条核对 |
| I1-05 | R1 | 模型管理 | 待逐条核对 |
| I1-06 | R1 | 行业包发布 | 待逐条核对 |
| I1-07 | R2 | 公告 | 待逐条核对 |
| I1-08 | R1 | 员工权限 | 待逐条核对 |
| I1-09 | R1 | 默认看不到商户数据 | 待逐条核对 |

## I2 · 信任与安全（F07/F10）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/I2-%E4%BF%A1%E4%BB%BB%E4%B8%8E%E5%AE%89%E5%85%A8.md) · R1 7 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| I2-01 | R1 | 可接受使用政策 | 待逐条核对 |
| I2-02 | R1 | 发布前检测 | 待逐条核对 |
| I2-03 | R1 | 举报处理 | 待逐条核对 |
| I2-04 | R1 | 侵权通知 | 待逐条核对 |
| I2-05 | R1 | 制裁与出口管制 | 待逐条核对 |
| I2-06 | R1 | 申诉 | 待逐条核对 |
| I2-07 | R2 | 滥用指标 | 待逐条核对 |
| I2-08 | R1 | 官方请求 | 待逐条核对 |

## I3 · 审计日志（F07/F10）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/I3-%E5%AE%A1%E8%AE%A1%E6%97%A5%E5%BF%97.md) · R1 6 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| I3-01 | R1 | 覆盖范围 | 待逐条核对 |
| I3-02 | R1 | 字段 | 待逐条核对 |
| I3-03 | R1 | 只增不改 | 待逐条核对 |
| I3-04 | R1 | 保留 | 待逐条核对 |
| I3-05 | R1 | 商户可见 | 待逐条核对 |
| I3-06 | R1 | 不记正文 | 待逐条核对 |

## I4 · 计量与成本（F06/F10）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/I4-%E8%AE%A1%E9%87%8F%E4%B8%8E%E6%88%90%E6%9C%AC.md) · R1 8 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| I4-01 | R1 | 成本归集 | 待逐条核对 |
| I4-02 | R1 | 收入与毛利 | 待逐条核对 |
| I4-03 | R1 | 计量对账 | 待逐条核对 |
| I4-04 | R1 | 异常告警 | 待逐条核对 |
| I4-05 | R1 | 滥用识别 | 待逐条核对 |
| I4-06 | R1 | 平台承担的调用 | 待逐条核对 |
| I4-07 | R1 | 校准 | 待逐条核对 |
| I4-08 | R1 | 第三方按次费用 | 待逐条核对 |

## I5 · 合规运营（F07/F10）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/I5-%E5%90%88%E8%A7%84%E8%BF%90%E8%90%A5.md) · R1 12 / R2 2

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| I5-01 | R1 | 角色界定 | 待逐条核对 |
| I5-02 | R1 | 数据地图 | 待逐条核对 |
| I5-03 | R1 | 子处理方 | 待逐条核对 |
| I5-04 | R1 | 数据主体请求 | [局部证据 #142](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/142) 同一工单四类权利与失败 |
| I5-05 | R1 | 泄露响应 | 待逐条核对 |
| I5-06 | R2 | 数据保护官 | 待逐条核对 |
| I5-07 | R1 | 跨境传输 | 待逐条核对 |
| I5-08 | R1 | 保留与删除 | [局部证据 #142](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/142) 部分清理失败重试；备份另行保留 |
| I5-09 | R1 | 条款体系 | 待逐条核对 |
| I5-10 | R1 | 税务配置 | 待逐条核对 |
| I5-12 | R1 | 中国大陆 | 待逐条核对 |
| I5-13 | R1 | 两家公司之间 | 待逐条核对 |
| I5-14 | R2 | AI 透明度 | 待逐条核对 |
| I5-15 | R1 | 境内处理同意书 | 待逐条核对 |

## I6 · 可观测性、备份与安全工程（F10）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/I6-%E5%8F%AF%E8%A7%82%E6%B5%8B%E6%80%A7-%E5%A4%87%E4%BB%BD%E4%B8%8E%E5%AE%89%E5%85%A8%E5%B7%A5%E7%A8%8B.md) · R1 10 / R2 1

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| I6-01 | R1 | 日志与追踪 | 待逐条核对 |
| I6-02 | R1 | 服务目标 | 待逐条核对 |
| I6-03 | R1 | 告警分级 | 待逐条核对 |
| I6-04 | R1 | 备份与恢复 | 待逐条核对 |
| I6-05 | R1 | 密钥与加密 | 待逐条核对 |
| I6-06 | R1 | 应用安全基线 | 待逐条核对 |
| I6-07 | R1 | 供应链 | 待逐条核对 |
| I6-08 | R1 | 隔离测试 | 待逐条核对 |
| I6-09 | R2 | 渗透测试 | 待逐条核对 |
| I6-10 | R1 | 漏洞披露 | 待逐条核对 |
| I6-11 | R1 | 事件响应手册 | 待逐条核对 |

## I7 · 平台官网与获客（F01）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/I7-%E5%B9%B3%E5%8F%B0%E5%AE%98%E7%BD%91%E4%B8%8E%E8%8E%B7%E5%AE%A2.md) · R1 4 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| I7-01 | R1 | 页面 | 待逐条核对 |
| I7-02 | R1 | 语言 | 待逐条核对 |
| I7-03 | R1 | 自用 | 待逐条核对 |
| I7-04 | R1 | 注册漏斗 | 待逐条核对 |

## J1 · 仓库与工程规范（F12）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/J1-%E4%BB%93%E5%BA%93%E4%B8%8E%E5%B7%A5%E7%A8%8B%E8%A7%84%E8%8C%83.md) · R1 0 / R2 0

本模块没有当期编号行；按原规格保留工程约束，不新增虚构画板。

## J2 · 多模型协作规程（F12）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/J2-%E5%A4%9A%E6%A8%A1%E5%9E%8B%E5%8D%8F%E4%BD%9C%E8%A7%84%E7%A8%8B.md) · R1 9 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| J2-01 | R1 | 唯一规格来源 | 待逐条核对 |
| J2-02 | R1 | 任务卡 | 待逐条核对 |
| J2-03 | R1 | 先写验收测试 | 待逐条核对 |
| J2-04 | R1 | 交叉评审 | 待逐条核对 |
| J2-05 | R1 | 分歧处理 | 待逐条核对 |
| J2-06 | R1 | 上下文包 | 待逐条核对 |
| J2-07 | R1 | 合并门禁 | 待逐条核对 |
| J2-08 | R1 | 不给真实数据 | 待逐条核对 |
| J2-09 | R1 | 方案汇总 | 待逐条核对 |

## J3 · 测试与质量门禁（F12）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/J3-%E6%B5%8B%E8%AF%95%E4%B8%8E%E8%B4%A8%E9%87%8F%E9%97%A8%E7%A6%81.md) · R1 0 / R2 0

本模块没有当期编号行；按原规格保留工程约束，不新增虚构画板。

## J4 · 环境与发布（F12）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/J4-%E7%8E%AF%E5%A2%83%E4%B8%8E%E5%8F%91%E5%B8%83.md) · R1 0 / R2 0

本模块没有当期编号行；按原规格保留工程约束，不新增虚构画板。

## J5 · 开源组件的选用与治理（F10/F12）

[固定规格](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/02a38ec92bfde3fc524576a7ef3b4d0182b26895/docs/spec/modules/J5-%E5%BC%80%E6%BA%90%E7%BB%84%E4%BB%B6%E7%9A%84%E9%80%89%E7%94%A8%E4%B8%8E%E6%B2%BB%E7%90%86.md) · R1 15 / R2 0

| 需求 | 范围 | 功能 | 设计证据 |
| --- | --- | --- | --- |
| J5-01 | R1 | 组件清单 | 待逐条核对 |
| J5-02 | R1 | 许可闸门 | [局部证据 #157](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/157) 来源/许可缺失不能导入；未实审 |
| J5-03 | R1 | AGPL 与 GPL 的用法 | 待逐条核对 |
| J5-04 | R1 | 企业版目录 | 待逐条核对 |
| J5-05 | R1 | 版本锁定与延迟升级 | 待逐条核对 |
| J5-06 | R1 | 出网白名单 | 待逐条核对 |
| J5-07 | R1 | 密钥隔离 | 待逐条核对 |
| J5-08 | R1 | 租户映射与开户编排 | 待逐条核对 |
| J5-09 | R1 | 数据联动 | 待逐条核对 |
| J5-10 | R1 | 备份与恢复 | 待逐条核对 |
| J5-11 | R1 | 接入方式 | 待逐条核对 |
| J5-12 | R1 | 二次开发的界线 | 待逐条核对 |
| J5-13 | R1 | 定期复查 | 待逐条核对 |
| J5-14 | R1 | 分期引入 | 待逐条核对 |
| J5-15 | R1 | 高星优先的查找步骤 | 待逐条核对 |

