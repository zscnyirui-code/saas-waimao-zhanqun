# 交叉评审报告：FRZ-08 统一验收执行各包自己的 test 脚本、三个包脚本编号段修正

- 任务编号：`FRZ-08`
- 实现作者（actor）：`claude`
- 评审作者（actor）：`gemini`
- 评审结论：`APPROVED`（无高、中级发现；2 条低级建议）

评审范围：提交 `6e9ebba` 中 `tools/accept/run.mjs`、`packages/{db-repositories,launch-readiness,local-server}/package.json`、`docs/TESTING.md` 与 `tools/accept/tests/frz08-test-script-honored.test.mjs`。

## 1. 租户隔离

- 本改动不涉及数据表与租户数据；只改验收工具如何调用各包测试。`PLATFORM_DB_ONLY_RANGE=0001-0006` 只限制测试库应用的迁移范围，不改变隔离断言。
- 结论：不适用，无发现。

## 2. 权限矩阵

- 不涉及 `authz.ts` 与角色授权格。子进程环境只覆盖 `PATH`（`run.mjs` 第 132、141 行），其余沿用父进程环境，没有放宽任何权限。

## 3. 幂等性

- `test:<包>` 步骤只读执行，重复运行没有副作用；`scriptPath(p)` 对 `build:` 与 `test:` 复用同一份 PATH 构造（第 132、165 行），消除了重复写法。

## 4. 错误处理

- 改前直接调 `node_modules/.bin/vitest run`，包里的测试脚本写坏了（原 `0001..0006` 的编号段写法）也照样通过；改后用 `/bin/sh -c <脚本>`（第 141 行），脚本坏了统一验收同步失败，方向正确。
- 实测：`node --test tools/accept/tests/frz08-test-script-honored.test.mjs` 5/5 通过（含“PATH 顺序：包里没有 vitest 时用根目录的、仍在包目录下执行”）；`tools/accept/tests` 另 60 项通过。
- 低（读代码推断）：`typecheck` 仍直接调 `tsc -p tsconfig.json --noEmit`、不走包脚本（第 135 行，`docs/TESTING.md` 已写明）。包脚本里若有额外的类型检查参数会被绕过，目前三个相关包的脚本是 `tsc -p tsconfig.json`，没有额外参数，可接受。

## 5. 敏感数据

- 脚本字符串来自仓库内受控的 `package.json`，没有拼接外部输入，不存在命令注入面；报告输出沿用既有 `tail()` 过滤。无发现。

## 6. 规格逐条对照

- 对照 `docs/TESTING.md` 新增条款与 `ENG-08` 统一验收规格：各包 `test` 脚本被执行、环境变量前缀生效、PATH 顺序为包 `.bin`、根 `.bin`、原 PATH；与实现一致。
- `.eng/test-locks/locks-frz08-tests.json` 校验通过（`ok: true`，1 个文件），测试文件未被改动。
- 低（读代码推断）：三个包的编号段写法从 `0001..0006` 改成 `0001-0006`，与 `packages/db` 的 `PLATFORM_DB_ONLY_RANGE` 解析格式匹配；但 `db-repositories` 等包因此只在基线 6 份迁移上跑（见 FRZ-04 评审第 4 节同一条建议）。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `tools/accept/run.mjs:135` | typecheck 不走包脚本，包脚本的额外参数会被绕过 | 读代码推断 | 建议，不阻塞 |
| 低 | `packages/db-repositories/package.json:13` 等 | 三个包只在 0001-0006 基线上跑测试 | 读代码推断 | 建议，不阻塞 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz08-tests.json`（`ok: true`）
- 独立测试：`node --test tools/accept/tests/frz08-test-script-honored.test.mjs`（5/5 通过）
- 统一验收门禁：`pnpm accept`（见本次任务收尾记录）
