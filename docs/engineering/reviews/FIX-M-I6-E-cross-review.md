# 交叉评审报告：FIX-M-I6-E · 日志脱敏白名单、键名与 ID 字段清洗、security.txt 注入拒绝

- 任务编号：`FIX-M-I6-E`
- 实现作者（actor）：`claude.project-thread-0zpn2c`
- 评审作者（actor）：`claude.project-thread-du7ewm-h`
- 评审结论：`APPROVED`（无高、中级发现；低级 7 条，低-A、低-C、低-D、低-E 补进 FIX-M-I6-F）

评审范围：实现提交 `479dbc6`（只改 `packages/growth-ops/src/i6-security-observability.ts`、`packages/growth-ops/src/ops-panorama-impl.ts`，未改测试），随 PR #52（`5e6b75b`）合入；锁定测试提交 `17108a8`，其后 `9166c18` 由测试作者把第 286、288 行的占位串换掉以避开密钥扫描误报，断言语义不变并重新锁定。在 `main`（`880dbf7`）上复核，对照 `docs/engineering/reviews/FIX-M-I6-cross-review.md` 的中-1、低-2、低-4。评审方是另一个 Claude 云端会话（分支 `claude/project-thread-du7ewm-h`，非实现分支），加一个独立的只读安全审查子代理。未改动任何实现与测试。本次不涉及数据库，**未在真库验证**。

## 必查六维清单（J2-04）

- [x] **租户隔离**：没有新表和数据库改动。`emitStructuredLog` 收到非 UUID 的 tenantId 抛 `AppError('invalid_input')`（`i6-security-observability.ts:795-797`）；锁定测试覆盖 A 写 B 查不到、非法 tenantId 不落进合法租户。大写 UUID 只会让本租户查不到该条，不跨租户（已在 FIX-M-I6-F）。
- [x] **权限矩阵**：不适用，未碰 authz 与角色授权格。
- [x] **幂等性**：不适用，没有对外副作用、回调或扣费。
- [x] **错误处理**：非法 tenantId、security.txt 字段含控制字符或非字符串都抛确定性 `invalid_input`（`ops-panorama-impl.ts:515-519`）；requestId/traceId 不合格式换成 `[INVALID_ID]`。余项：context 里抛错的 getter 会让原始 Error 冒出（已在 F）；ID 字段校验 `String()` 结果却存原值（低-A）。
- [x] **敏感数据**：context 改成按键名默认拒绝（`:719-778`），名单外的标量遮蔽，Error 只留 name，异形键名换成 `[key_n]`。实测嵌套对象、数组、`__proto__`、西里尔同形、零宽、大小写、超长键名、context 为数组或字符串都不能绕过白名单。余项见低-A 至低-F；生产代码目前无调用方。测试无真实商户数据。
- [x] **规格逐条对照**：I6-01“结构化日志带租户与请求编号，不含个人数据”在锁定契约范围内满足；I6-10 第二个 security.txt 生成函数已拒绝换行注入。15 份 I6 锁定清单 `verify-tests` 均 ok，实现提交未改测试。

## 原发现复核

- **中-1 已修**：`emitStructuredLog` 改白名单放行，原探针中的姓名、地址、身份证、IBAN、手机号、卡号、passcode/otp/cvv 都不再原样输出（锁定测试 57/57）。`redactSensitivePayload` 按契约仍为黑名单，已补契约键名与自由文本 18 位身份证、IBAN；变体仍有漏报（低-D）。
- **低-2 已修**：CR、LF、CRLF、NEL、LS、PS、VT、FF、NUL、DEL 均被拒绝（实测）；零宽、BOM、RLO、全角空格不构成新行。字段格式校验仍缺（低-E）。
- **低-4 部分修**：`emitStructuredLog` 路径已修；原指的 `redactRecursive` 键名未清洗（低-C），契约未要求，按低级处理。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `packages/growth-ops/src/i6-security-observability.ts:802-805` | 低-A：requestId/traceId 以 `String(x)` 校验却存原值，传带 `toString` 的对象会把整个对象（含姓名）写进日志；`level` 不校验。需调用方绕过 TS 类型 | 实测（探针 E17–E19） | 补进 FIX-M-I6-F |
| 低 | `i6-security-observability.ts:743`、`:754-755`、`:740`、`:804-805` | 低-B：Date 在名单外键下输出 ISO 时间；`Error.name` 可自定义；白名单键下数字无范围约束、标记串原样；ID 只校验格式不脱敏 | 实测（E1–E3、E13、E16） | 已在 FIX-M-I6-F |
| 低 | `i6-security-observability.ts:569-571` | 低-C：`redactSensitivePayload` 不清洗对象键名，邮箱、姓名、手机号作键名原样输出 | 实测（R27） | 补进 FIX-M-I6-F |
| 低 | `i6-security-observability.ts:252-277`、`:435-436` | 低-D：IBAN 小写、连字符、双空格、全角漏报或只遮一半；15 位旧身份证、分组、全角数字漏报；键名黑名单漏 displayName、realName、holderName、consignee、street、city、zip、dob、idNo 等；`Error.message` 自由文本未清洗；emailAddress、ipAddress 误遮 | 实测（R2–R31、E25） | 补进 FIX-M-I6-F |
| 低 | `packages/growth-ops/src/ops-panorama-impl.ts:512-528` | 低-E：`renderWellKnownSecurityTxt` 不校验字段格式：Canonical 可为 `javascript:` 或 `http://`，邮箱可夹带文字，过期时间可为过去；不符合 RFC 9116，与已加固的 `renderSecurityTxt` 不一致 | 实测 | 补进 FIX-M-I6-F（锁定测试补格式断言） |
| 低 | `i6-security-observability.ts:733-735` | 低-F：标识符形状的键名（如 `ZhangWei`、`bob_example_com`）保留 | 实测（E11） | 已在 FIX-M-I6-F |
| 低 | 流程 | 低-G：测试作者与实现者同一 `Claude-Session`，锁定测试在实现后由测试作者改过一次（语义中立，指纹核验通过） | 读 git 记录 | 信息项 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-e-tests.json`：`ok:true`；全部 15 份 `locks-*i6*.json` 均 ok。
- `pnpm --filter @platform/growth-ops exec vitest run tests/fix-m-i6-e.test.ts`：57/57；整包 17 个文件 548/548；下游 `launch-readiness` 60/60；`tsc --noEmit` 通过。
- 评审探针未入库（会话草稿区），E1–E31、R1–R32、S 系列。
- 统一验收门禁：`pnpm accept` 未跑（只读评审）。**未在真库验证**（本次不涉及数据库）。
