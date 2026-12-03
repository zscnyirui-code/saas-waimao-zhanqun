# 交叉评审报告：M-I6 · 可观测性、备份与安全工程（I6-01..I6-11）

- 任务编号：`M-I6`
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`claude`
- 评审结论：`CHANGES_REQUESTED`（中 5、低 2；M-I6 重开，修复任务 `FIX-M-I6`）

**评审范围**

- 实现：`packages/growth-ops` 中 I6 的安全与可观测性源码，迁移 `0940`（`drill_record` 表）。
- 锁定测试：`packages/growth-ops/tests/m-i6-security-observability.test.ts`（`locks-m-i6-tests.json`）。
- 对照规格：`docs/spec/modules/I6-*.md`。

评审由 Claude 主会话和一个独立只读安全审查子代理完成，没有改动任何实现或测试。

**复现探针**：[m-i6/repro.test.ts](m-i6/repro.test.ts)，共 11 条，每条都按“缺陷存在”来断言，所以通过即表示缺陷复现。

- 运行：`cd packages/growth-ops && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-i6`
- 探针跑在 PGlite 上，**未在真库验证**。

## 1. 租户隔离

- `drill_record` 是平台表，强制 RLS，商户不可见（`0940:54`，`0005:38-52`）。测试 `:327` 实测商户角色查询被拒。
- 日志存在内存数组里，`listTenantLogs` 只按 `tenantId` 过滤，没有接口级的跨租户测试。I6-08 名不副实。

## 2. 权限矩阵

- `drill_record` 只增不改：运营角色的 UPDATE 和 DELETE 都被拒（`0940:55`，测试 `:321-325`）。
- 低：演练记录的 `performedBy` 可由调用方任意填写成别的账号。

## 3. 幂等性

- 演练写入没有幂等键，重复提交会生成两条凭证。
- 限速计数放在进程内存里，多实例或重启后失效。

## 4. 错误处理

- **中（实测 P3、P5）**：SLO 判定和限速对非法输入 fail-open。
  - `evaluateSloObjectives` 四项全是 NaN 时返回 `allMet:true`。
  - 限速的 `maxRequests` 或 `windowMs` 为 NaN 时，100 次请求全部放行。
  - 修法：先校验 `Number.isFinite`，不合法就判违约或拒绝。
- 低（实测 P4）：告警分级区分大小写、不去空白。`suspected_data_breach` 写法稍有不同就降级为工作时间队列。

## 5. 敏感数据

- 信封加密本身正确（AES-GCM，AAD 绑定租户和字段），但主密钥来自内存字符串，没有接云密钥服务。
- **中（实测 P1、P2）**：日志脱敏只匹配固定键名和几条正则，以下内容会原样留在日志里：
  - 键名变体：`secretKey`、`accessKey`、`sessionToken`、`bearerToken`、`db_password_hash`、`stripe_api_key`；
  - 值里夹带的 `Bearer …`、`sk_live_…`；
  - 11 位中国手机号；
  - URL 编码和全角 `＠` 写法的邮箱；
  - 姓名、地址；
  - `event` 字段完全不清洗。

  修法：键名改用子串或令牌规则；值里检测凭据格式；个人数据默认拒绝、按白名单放行。
- 低（实测 P8、P9）：
  - security.txt 生成不校验输入，可注入换行伪造字段，源码里也没有 `/.well-known/security.txt` 路由。
  - `addMasterKeyAndActivate` 能覆盖已存在的密钥版本，覆盖后旧密文全部无法解密。

## 6. 规格逐条对照

- 锁定测试未被改动：`verify-tests` 结果 ok。`@platform/growth-ops` 72/72 通过。
- 测试标题写的是“真库验收套件”（`tests:40`），实际跑在 PGlite 上。
- **中（实测 P6、P7）**：I6-06 的上传与 SSRF 防护没接入任何调用方，而且本身可以绕过。
  - 上传检查对以下情况都返回 `safe:true`：
    - `text/html` 内容配 `.txt` 后缀；
    - SVG 里写 `javascript&#58;`；
    - 带 charset 的 SVG 声明；
    - `.xhtml` 文件；
    - 声明为 jpeg、实际装着 HTML。
  - SSRF 校验放行以下地址：
    - NAT64 `64:ff9b::169.254.169.254`（指向元数据地址）；
    - 6to4 `2002:…`；
    - `::a9fe:a9fe`、`fec0::`；
    - 展开写法的回环 `0:0:0:0:0:0:0:1`。
  - 函数返回 `verifiedIps`，但没有按这些 IP 固定连接的 fetch，防不住 DNS 重绑定。
- **中（实测 P10）**：I6-07 供应链检查没进 CI。
  - CI 只跑 `pnpm accept`（`agents-ci.yml:36`），依赖扫描要加 `--with-audit` 才会跑（`tools/accept/run.mjs:162`）。
  - 没有静态分析，也没有镜像扫描。
  - `auditIncidentRunbooksAndSupplyChain` 只要文件存在就判合规。
- I6-02、I6-03 只是纯函数，没有接监控和告警系统。I6-11 只核对手册文件非空。
- 低：I6-04 只登记调用方自报的演练结果，`infra/` 下没有 PITR、WAL 或快照配置，也不检查“每季度一次”。不能写成“备份与恢复已实现”。
- **中（流程，读事件日志推断）**：源码和测试在同一个提交 `838aac2` 里落地，锁定清单早于认领生成，没有独立的测试作者，违反 J2-03。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 中 | `packages/growth-ops/src`（I6 日志脱敏，约 129-149、177-180、218、417-428 行） | 脱敏可被键名变体、值内凭据、手机号、编码邮箱绕过；`event` 不清洗 | 实测 P1、P2 | 待修（FIX-M-I6） |
| 中 | 同上（上传检查约 704-747 行、SSRF 约 371-393 行） | I6-06 未接入调用方，且可绕过 | 实测 P6、P7 | 待修 |
| 中 | 同上（SLO 约 450-459 行、限速约 684-702 行） | 非法输入 fail-open | 实测 P3、P5 | 待修 |
| 中 | `.github/workflows/agents-ci.yml:36`、`tools/accept/run.mjs:162`、合规审计约 759-783 行 | 供应链扫描没进 CI，合规只查文件存在 | 实测 P10 | 待修 |
| 中 | 提交 `838aac2`、`locks-m-i6-tests.json` | 验收测试由实现方自写 | 读事件日志推断 | 待修（非实现方补写或复核） |
| 低 | I6-04 演练登记约 469-521 行 | 只登记自报结果，无真实备份配置 | 读代码 | 建议，如实标注 |
| 低 | 告警分级约 462 行、security.txt 约 749-757 行、密钥轮换约 318-325 行 | 分级大小写、security.txt 注入、密钥版本覆盖 | 实测 P4、P8、P9 | 建议 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-i6-tests.json`（ok）
- 包测试：`pnpm --filter @platform/growth-ops run test`（72/72）
- 复现：`cd packages/growth-ops && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-i6`（11/11 探针复现）
- 统一验收门禁：`pnpm accept`（见本次任务收尾记录）
