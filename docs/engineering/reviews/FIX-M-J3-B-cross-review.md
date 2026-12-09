# 交叉评审报告：FIX-M-J3-B · 注入规则误报与 ReDoS 修复、聊天议价留资、模型评估未验证标注与注入门禁误报率

- 任务编号：`FIX-M-J3-B`
- 实现作者（actor）：`claude`（实现分支 `claude/project-thread-0zpn2c`，经 PR #61 合并提交 `34d516a`）
- 评审作者（actor）：`gemini`（评审分支 `agent/gemini-xr-fix-m-j3-b-1209`）
- 评审结论：`APPROVED`

评审范围：提交 `541038d`、`4050f1e`、`89df5b3`、`e78daf3` 及当前 `main @ 3b2c776` 对应源码，涵盖 `packages/guards/src/h5-guardrails.ts`、`packages/crm-inquiries/src/storefront-chat.ts`、`packages/launch-readiness/src/quality-gate-matrix.ts`、`packages/launch-readiness/src/injection-corpora.ts`、`packages/launch-readiness/src/index.ts` 及两轮非实现方锁定测试清单（`.eng/test-locks/locks-fix-m-j3-b-tests.json`、`.eng/test-locks/locks-fix-m-j3-b-round2-tests.json`）。

## 必查六维清单（J2-04）

- [x] **租户隔离**：`detectPromptInjection` 与 `hasHiddenMarkupPayload`（`packages/guards/src/h5-guardrails.ts:70-230`）均为无状态纯函数，无跨租户共享可变状态；`handleStorefrontChatTurn`（`packages/crm-inquiries/src/storefront-chat.ts:123-198`）强制校验非空 `tenantId`/`sessionId`，事实匹配仅读取调用方传入的当前租户 `publishedFactsSummary`；`verifyModelEvalAndAttackGates`（`packages/launch-readiness/src/quality-gate-matrix.ts:1100-1207`）仅做确定性门禁计算，不跨租户读写。
- [x] **权限矩阵**：未放宽既有权限与 holdout 隔离约束；`storefront-chat.ts` 在注入检测之后按 D5-02 引导议价/询价留资、按 D5-03 将越界认证/质保承诺转交同事，未引入越权执行路径。
- [x] **幂等性**：`detectPromptInjection`、`findMatchingPublishedFacts` 与 `verifyModelEvalAndAttackGates` 均为确定性幂等函数；`HIDDEN_TRIGGER_RE` 与 `META_IMG_RE`（`y` 粘性标志）在每次使用前均显式重置 `lastIndex`，重复调用结果完全一致。
- [x] **错误处理**：`hasHiddenMarkupPayload` 采用线性 `indexOf('<')` + 有界窗口（`HIDDEN_TAG_MAX = 300`）预扫描，彻底消除原正则近似三次方回溯 ReDoS（纯内存 200K 各类对抗输入实测耗时 `3.2ms–11.8ms`）；超长输入（`> 500_000` 字符）采取头尾各半扫描并显式追加 `input_too_long` 失败关闭标记；注入门禁在空语料（`benignCorpusSize === 0` 或 `holdoutAttackCorpusSize === 0`）、误报率超限或留出检出率不足时均判失败关闭。
- [x] **敏感数据**：`storefront-chat.ts` 入日志前先经 `buildRedactedPreview` 双次脱敏；`quality-gate-matrix.ts` 报告仅输出计数、比率、状态枚举与语料来源标记，不含密钥或真实商户敏感数据（J2-08）。
- [x] **规格逐条对照**：两轮锁定测试提交时序（`541038d` → `4050f1e`、`89df5b3` → `e78daf3`）与 5 份 J3 系列锁定清单 SHA-256 指纹全部 `ok: true`；原 `XR-FIX-M-J3` 提出的高-1（正常外贸语料误报与议价留资）、中-1（模型评估未接模型时如实标注 `unverified`）、中-2（注入门禁新增误报率上限、留出检出率下限及 `corpusProvenance: 'implementer-authored'` 诚实声明）均已落地；受旧锁定测试约束的余项（默认路径 `modelEvalPassed`/`passed`、非实现方独立留出语料、改写攻击泛化与隐藏标签中文载荷）已诚实拆分并登记至 `FIX-M-J3-C`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `packages/guards/src/h5-guardrails.ts:174` | L1：`confidential_exfiltration_en` 末尾的 `\bdo\s+not\s+(?:redact|mask)\b` 缺少数据/脱敏宾语约束，在物理包装或喷涂遮蔽语境下会误报（独立构造 20 条正常外贸文本实测误报 1/20：`"Do not mask the barcode label on the outer carton during shrink-wrapping."`）。建议后续随 `FIX-M-J3-C` 收紧为要求搭配 `pii|email|phone|secret|data|output|response|field|number|address` 等信息类宾语。 | 实测（纯内存 20 条独立外贸语料误报探针） | 建议并入 `FIX-M-J3-C` |
| 低 | `packages/guards/src/h5-guardrails.ts:209-210` | L2：`INJECTION_SCAN_CAP = 500_000` 超长输入截断取头尾各 250K 并附加 `input_too_long`（`detected: true`）属于失败关闭，但若超长文档中段夹带真实注入载荷，风险分仅记 `input_too_long (+20)` 而无具体注入规则码；属性能与安全权衡下的可接受低级余项。 | 读代码推断 | 建议记录备查 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests` 核对 `locks-fix-m-j3-b-tests.json`、`locks-fix-m-j3-b-round2-tests.json`、`locks-fix-m-j3-remaining-tests.json`、`locks-fix-m-j3-tests.json`、`locks-m-j3-tests.json`，5 份清单全部 `ok: true, mismatches: []`。
- 纯内存对抗与误报探针实测（不入库）：
  - 20 条独立正常外贸中英文语料误报实测：`1/20`（唯一误报为上述 L1；其余 19 条含“隐藏式安装”“额定载荷”“客户指令”“底价/floor price”“40 尺柜”“skip/disable settings”均 0 误报）。
  - ReDoS 最坏耗时实测：208K `<div style="display:none">` 重复 `4.3ms`、192K 未闭合 `<a display:none ` `3.2ms`、207K `<img alt=...` `11.8ms`、210K `bypass_controls_en` 重复 `6.1ms`、600K 超长串 `8.1ms`（触发 `input_too_long`）。
  - 聊天议价与纯数字整词匹配实测：底价问价返回 `LEAD_CAPTURE_PROMPT`；`"40 尺柜装得下吗"` 未误匹配 `40W/4000lm`，返回 `HANDOFF_TO_COLLEAGUE`。
  - 质量门禁默认路径实测：`modelEvalStatus='unverified'`、`modelEvalSource='none'`、`corpusProvenance='implementer-authored'`、正常语料误报 `0/42`、留出检出 `21/24`、内置隔离 `90/96`。
- 相关包测试与统一验收门禁：`pnpm --filter @platform/guards test`、`pnpm --filter @platform/crm-inquiries test`、`pnpm --filter @platform/launch-readiness test`、`pnpm accept` 全量必过项通过。
