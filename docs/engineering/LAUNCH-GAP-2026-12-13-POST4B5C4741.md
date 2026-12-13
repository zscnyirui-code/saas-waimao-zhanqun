# 上线差距复盘：4b5c4741 之后的 25 个 PR

**这次能在本地把一份灯具目录追到买家页面，也能分清回复交接时间和送达时间。缺的是同一已部署版本上的连贯验收。** 本期另有一项业务修复：没有明细的正式形式发票不能生成，列明的免费样品仍可保留零金额。

承接 [#664 的截点](LAUNCH-GAP-2026-12-13-POST6EBAA614.md)。[固定区间](https://github.com/zscnyirui-code/saas-waimao-zhanqun/compare/4b5c47417931fc25111ae3d0d1d4bfe5cc3df4dd...074893f52ee551ea138f647a68add809756c4fee)为 (4b5c4741, 074893f5]，截至 2026-12-13 12:00:46 UTC。主线第一父链 41 笔提交，其中 25 个不同 PR、16 次台账归并。排除两份登记与两份复盘，本期有 6 项业务或后台改动、15 项仅增验收。下一期从 074893f5 之后起算。

## 三条路径，按顺序验收

### 1. 先确认运行版本

分别按 41 个完整 SHA 查询 GitHub Actions 的 `push` 运行，**41 次都成功返回空列表**。本次未查到自动部署回执，不能据此推断服务器是否更新；查询不含手动触发。#654 是进程内巡检摘要，#659 是隔离数据库里的灰度调整回退，都不证明运行版本。本次没有访问服务器、重跑工作流或部署。

按[部署回执要求](../../infra/deploy/README.md)核对目标 SHA、同步、迁移、构建与重启结果；检查后台健康、数据库、匿名访问状态及版本标记读回。回执只证明那次运行。验收下面两项时仍须确认当时运行的版本，如为更新版本，先核实包含待验改动。

### 2. 商户确认的规格，买家能否按型号读到

[#653 的本地用例](../../packages/local-server/tests/b2-csv-spec-handoff-dot5.test.ts)从两款灯具的 CSV 只选功率与质保，未选材质。四项事实只确认三项时，发布返回 422，站点未上线；补齐第四项再发布后，本地买家入口 `/` 与 `/en` 均读到 GL-A 为 27 W、36 个月，GL-B 为 45 W、18 个月，未出现材质或源文件名。两个入口都是英文，不能当作双语验收。

下一步在已核验版本用受控商户导入原文件，保存重开、确认、预览并发布；按商品 ID、事实版本和发布编号，从买家浏览器核实规格、单位和语言。更正其中一款后核实重发前旧版不变、重发后另一款和旁店不变。#660 的三语改址与 #665 的统计脚本停用是另外两个本地场景，不能替代这条链路。

### 3. 买家提交一次询盘，如何确认只回复一次且有回执

[#645 的数据库用例](../../packages/db-repositories/tests/d3-latest-reply-handoff-dot5.test.ts)用 PGlite 验收询盘、分配、读取与首响。批准和投递事件用合成记录模拟。第一条 `QUEUED` 不计首响，进入 `SENT` 时才记录交给发送方的时间；第二条获批后，第一条迟到的 `DELIVERED` 不覆盖它。第二条交接及送达也不改首响。这里有两次不同的批准，未证明单次批准在重试时只发一封，更未证明外部送达。

下一步用同一受控买家提交并重放询盘，核对只入库一次、分配及收件箱可见性。按询盘、授权、发件和回执编号核对一次授权只交接一封，首响、服务商受理与收件结果分开记录，沙盒不当外部送达。

若回复附带形式发票，[#656 的渲染检查](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/074893f52ee551ea138f647a68add809756c4fee/packages/transactional-docs/src/proforma.ts#L112-L124)拒绝没有明细的非草稿快照；[锁定用例](../../packages/transactional-docs/tests/e1-proforma-empty-lines.test.ts)保留不可付款的空预览，也允许有明细的免费样品显示 USD 0.00。应另核对买家所见附件对应批准版本。渲染通过不代表已经签发、寄送或收款。

## 排重与分片边界

| 类别 | 数量 | PR 与范围 |
| --- | ---: | --- |
| 业务 | 4 | #639 本人商机阶段、#647 争议状态、#649 复制嵌套区块时的编号、#656 形式发票空明细 |
| 商户后台 | 2 | #648 首页未接入状态、#657 样品与售后条款 |
| 仅验收 | 15 | #636 免打扰与向导恢复、#640 换图后重排计划、#645 回复交接、#650 代邀编辑与事实归属、#652 减少动效、#654 跨日巡检、#659 单店灰度回退、#653 目录到买家页、#658 证书声明、#651 留言轮派、#666 共享主图、#661 审批回滚重试、#655 报价确认卡、#665 停用统计、#660 改址后发布 |
| 仅登记 | 2 | #644 历史租约对账、#646 过期译文质检提示；登记不是修复 |
| 既有复盘 | 2 | #635、#664，分别核对合入与截点报告摘要，不重复计算功能 |

25 个 PR 各新增一份分片，16 次归并移除了 23 份。**截点仍有 #656 和 #660 的两份分片。** 截点之后的[下一笔归并](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/2692d006fe51158b04cee2ca769f982076c92afd)在 12:00:49 UTC 移除两片并登记两项任务；它不在本期 41 笔内。下期应把两片作为期初存量，不重复计算两个 PR。

21 对新锁及测试文件从合入到截点的 Git 对象均一致，21 个测试文件的 SHA-256 均匹配。本轮未重跑业务测试。按[盘点要求](agents/dot-fleet-briefs.md)，主线证据与部署验收分开；缺完整逐项评分与权重，不用 PR 数或测试数推算前台、后台、上线工程百分比。

## 只读复核

下段在含区间历史的仓库根目录运行，输出每笔 SHA、分类、测试路径或归并片数。部署记录另按每个完整 SHA 查询 `GET /repos/zscnyirui-code/saas-waimao-zhanqun/actions/runs?event=push&head_sha=<SHA>`，查询失败不计为空，后续重跑可能改变结果。

```bash
python3 - <<'PY'
import hashlib, json, re, subprocess
lo = '4b5c47417931fc25111ae3d0d1d4bfe5cc3df4dd'
hi = '074893f52ee551ea138f647a68add809756c4fee'
def git(*args): return subprocess.check_output(['git', *args])
def sha(data): return hashlib.sha256(data).hexdigest()
def check(ok, label):
    if not ok: raise SystemExit('不符：' + label)
manifest = git('rev-list', '--first-parent', '--reverse', lo+'..'+hi)
check(sha(manifest) == 'b5efe3bfebc2b4db047b2e05401d5399a655e1db5330b2d49e0f8935646958ae', '提交清单')
groups = {'业务': {639,647,649,656}, '后台': {648,657}, '复盘': {635,664}, '登记': {644,646},
          '验收': {636,640,645,650,652,654,659,653,658,651,666,661,655,665,660}}
reports = {635: 'e02fa5c5c0fa308234994e2ae4e2f87ed7b49e2358c4cd45280323a14ae15900',
           664: '97d33949f14ec71ed51ab866d64d21f8fb060dd0ea93f394765188b68125b4e5'}
ledger = {'.eng/events.jsonl','.eng/state.json','DEVELOPMENT.html','PROGRESS.md','TASKS.md','BLOCKERS.md','HANDOVER.md'}
prev, rollups, seen, locks, tests, pending = lo, 0, set(), set(), set(), set()
added = set()
for h in manifest.decode().splitlines():
    parents, title = git('show','-s','--format=%P%n%s',h).decode().splitlines()
    check(parents.split()[0] == prev, h)
    delta = {p:s for s,p in (line.split('\t') for line in
             git('diff','--no-renames','--name-status',prev,h).decode().splitlines())}
    prev = h
    inbox = {p for p in delta if p.startswith('.eng/inbox/')}
    if title == 'chore(eng): 自动合并后归并 .eng/inbox/ 分片台账':
        check(inbox and inbox <= pending and set(delta)-inbox <= ledger, h)
        check(all(delta[p]=='D' for p in inbox) and len(parents.split())==1, h)
        rollups += 1
        pending -= inbox
        print(h, '归并', len(inbox))
        continue
    n = int(re.match(r'Merge pull request #(\d+) ', title)[1])
    check(n not in seen and len(parents.split())==2 and len(inbox)==1, h)
    check(all(delta[p]=='A' for p in inbox), h)
    check(not added & inbox, h)
    added |= inbox
    pending |= inbox
    seen.add(n)
    L = {p for p in delta if p.startswith('.eng/test-locks/')}
    T = {p for p in delta if p.endswith('.test.ts')}
    S = set(delta)-L-T-inbox
    tag = ('登记' if not S and not T and not L else '验收' if not S
           else '复盘' if all(p.startswith('docs/') for p in S)
           else '后台' if any(p.endswith('.tsx') for p in S) else '业务')
    check(n in groups[tag] and len(L)==len(T)==int(tag not in ('登记','复盘')), h)
    print(h, n, tag, *sorted(T))
    if tag=='登记': continue
    if tag=='复盘':
        doc, = S
        for rev in (h,hi):
            check(sha(git('show',rev+':'+doc))==reports[n],doc)
        continue
    check(not locks & L and not tests & T, h)
    locks |= L
    tests |= T
    for p in L | T:
        check(delta[p]=='A' and git('rev-parse',h+':'+p)==git('rev-parse',hi+':'+p), p)
    entry, = json.loads(git('show',hi+':'+next(iter(L))))['files']
    check(entry['path'] in T and sha(git('show',hi+':'+entry['path']))==entry['sha256'], h)
live = set(git('ls-tree','-r','--name-only',hi,'.eng/inbox/').decode().splitlines())
check(live==pending=={'.eng/inbox/C9-RENAME-MARKET-RELEASE-QA-DOT5.json',
                      '.eng/inbox/E1-PROFORMA-EMPTY-LINES.json'}, '截点未归并')
counts = len(manifest.splitlines()),len(seen),rollups,len(added),len(locks),len(tests)
check(counts==(41,25,16,25,21,21) and prev==hi, '总计')
print('提交、PR、归并、新增分片、锁、测试文件', counts)
PY
```
