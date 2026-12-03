# Semgrep 规则包（本地入库）

CI 的静态分析（`.github/workflows/agents-ci.yml`）用 `--config tools/accept/semgrep-rules/` 读取本目录，不在运行时联网拉取规则。

| 文件 | 来源 URL | 下载日期 |
|---|---|---|
| `javascript.yml` | https://semgrep.dev/c/p/javascript | 2026-12-03 |
| `typescript.yml` | https://semgrep.dev/c/p/typescript | 2026-12-03 |
| `nodejsscan.yml` | https://semgrep.dev/c/p/nodejsscan | 2026-12-03 |

许可：Semgrep Rules License v1.0。只供内部使用，不对外分发（不要把本目录随产品、镜像或开源仓库对外发布）。

更新方式：重新用 `curl -sSfL <来源 URL> -o <文件>` 下载，核对内容以 `rules:` 开头，并更新上表的下载日期。
