# 交叉评审：XR-FIX-ENG-16 · 测试服务器部署加固

- 实现作者（actor）：`gemini-fix-eng-16`（取自 `.eng/state.json` 的 FIX-ENG-16 认领记录）
- 评审作者（actor）：`codex-dot-eng16`
- 评审结论：`CHANGES_REQUESTED`。两个工作流分开了密钥，但默认仍登录同一个系统用户，不能据此认定日常部署没有 root 权限。
- 审查基线：`c9d55f99f99e2cb1e135ba809ceb4c4e53a3fb25`，包含 #78。独立检出；未变更实现、测试、主机、GitHub 设置或凭据。此报告不是发布批准。

## 需修改

| 编号 / 严重度 | 文件与行号（基线） | 观察与验收要求 |
|---|---|---|
| R1 / 高 | `.github/workflows/deploy.yml:18–27`、`deploy-init.yml:20–43`、`infra/deploy/server-init.sh:151–159` | 两套密钥最终都使用 `DEPLOY_USER`，默认同为 `deploy`。初始化要求该登录身份可以免密启动 root shell；新增 sudoers 片段只增加许可，不撤销已有授权。分离 SSH 密钥不等于分离 Unix 权限。显式区分初始化与运行账户；配置缺失或相同应拒绝初始化。迁移时应先由所有者审阅日常用户的**有效**授权（含组和既有规则），再启用自动部署。 |
| R2 / 高 | `infra/deploy/server-init.sh:56–57,107–115,161–164`；`ci-ssh-setup.sh:44–54` | 特权初始化在日常账户拥有的顶层目录内写访问口令文件和版本标记；版本标记还交由日常账户所有，而日常工作流依赖它判断加固版本是否已安装。特权写入目录与版本事实来源应属于 root，应用账户仅拥有需要写入的应用目录；凭据交付与初始化元数据应分开。既有主机的目录状态未核验。 |
| R3 / 中 | `infra/deploy/server-init.sh:153–158`；`deploy.sh:51–55,69–88` | 两条 journalctl 的 sudo 授权以参数通配符结尾，宽于日常脚本实际使用的固定单元、行数和无分页参数。收窄为实际需要的固定只读命令，或无特权的受限日志入口。语法正确不代表权限最小。 |
| R4 / 中 | `infra/deploy/check-deploy-run.mjs:16–33,49–65`；`.github/workflows/deploy.yml:39–49` | 日志 SHA 与所选 run 的完整 SHA 确有比对。但显式 `--run` 不校验工作流或目标分支；自动模式在所有工作流最近 50 条 main push 中挑已完成的 deploy，可能漏查或选到较早提交。若要验收指定提交，应定位 deploy 工作流并要求目标分支、事件及期望 SHA 匹配，无精确匹配就不出绿证。同步后、构建前写入的标记只标识候选版本，不能单独作为已上线版本。 |
| R5 / 中 | `infra/deploy/deploy.sh:14–21`；`server-init.sh:28–54,161–165`；`README.md:24–29` | 日常部署现在安全地要求预装与 packageManager 一致的 pnpm；初始化及所有者步骤却未安装或检查该版本。新主机可能显示初始化完成，下步立即失败。补上明确的所有者预配及版本核验，或在受信的初始化阶段完成；不要恢复日常 sudo 安装。 |

## 必查六维

- **租户隔离**：未改租户或 RLS。README:3–4 明确仅合成数据、禁真实商户数据及生产凭据。HTTP Basic Auth 和 local 档位不是生产隔离；本次未验收跨租户访问或 staging。
- **权限矩阵**：两个独立 Environment、不同 secret、两条 main 条件、初始化还要求所有者与显式确认，源码属实。Environment 的分支/审批配置、旧 repo secret 是否移除及主机的有效权限未核实；R1–R3 阻止权限验收。
- **幂等性**：两个 workflow 共用 concurrency 且不取消进行中的部署；这不是原子发布或回滚。早写的候选 SHA 及初始化标记不能替代成功发布凭证（R2、R4）。
- **错误处理**：`deploy.sh:58–90` 的 503 和其他非 200 退出失败；200 必须是可解析且含 `ok === true && db === "ok"` 的 JSON。反向代理的 401 是独立证据 CLI 的验收项，部署脚本末尾的观测本身不阻断 job。无密钥或初始化版本不符的日常流程设计为跳过，不能将绿色 job 等同于已部署。
- **敏感数据**：SSH 准备脚本在写私钥前设置 umask 077 且核对主机指纹；健康文件采用 mktemp 和 EXIT 清理。只使用合成夹具，未读取 secrets 值或实际日志。R2 的目录边界未满足。
- **规格逐条对照**：原 ENG-16 的 H1/H2 仅部分修复（R1–R3）；M1 的测试数据限制已记录，staging/HTTPS 仍是另案；M2 的 503 失败关闭已核实。L1/L2 的非回滚说明和临时文件已落实，L3 的结果前缀及 SHA 比较已落实但仍缺 run 身份约束（R4）。R5 是新部署路径回归。

## 复核记录与边界

- `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-eng-16-tests.json --json`：1 个锁定文件匹配，无漂移。
- `node --test tools/accept/tests/fix-eng16-deploy-hardening.test.mjs`：**10/10**；以源码形态和 Shell 语法为主，不验证有效 sudo 权限。另检查了 SSH 准备脚本的 Bash 语法及证据 CLI 的 Node 语法。
- 实际 `GET /api/health` 路由程序直接调用，只有数据库依赖替换为内存夹具：**3/3**（健康 200、无可用角色 503、数据库不可用 503）。未模拟或连接真实服务器。
- 实际 `check-deploy-run.mjs` 入口，仅替换其 `gh api` 子进程返回值：**4/4**（匹配时成功；SHA 不符、缺迁移行、跳过而无部署证据时分别失败）。R1–R5 来自源码审阅，不是对线上缺陷的复现。
- 未运行整库 `pnpm accept`、初始化、部署、生产环境探测或实时 GitHub Actions 验证；不对当前主机或仓库控制台状态作结论。修复后应重跑锁定测试，新增上述边界的防御性回归测试，再进行独立复审。
