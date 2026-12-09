#!/usr/bin/env node
// ENG-16 验收核对：读 main 上最近一次 deploy 工作流的运行与日志（经 gh api），
// 检查三件事：运行结论为 success；后台健康 JSON 为 ok:true 且 db:ok；不带密码经 nginx 访问返回 401。
// 只打印抽出的关键行，IP 地址一律遮掉。用法：node infra/deploy/check-deploy-run.mjs [--repo owner/name] [--run <id>]
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const repo = opt('--repo') ?? 'zscnyirui-code/saas-waimao-zhanqun';
const gh = (path) => execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const mask = (s) => s.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<ip>');

let runId = opt('--run');
if (!runId) {
  const runs = JSON.parse(gh(`repos/${repo}/actions/runs?branch=main&event=push&per_page=50`)).workflow_runs;
  const run = runs.find((r) => r.name === 'deploy' && r.status === 'completed');
  if (!run) {
    console.error('main 上没有已完成的 deploy 运行');
    process.exit(1);
  }
  runId = String(run.id);
}
const run = JSON.parse(gh(`repos/${repo}/actions/runs/${runId}`));
console.log(`deploy 运行 ${run.id}：head ${run.head_sha.slice(0, 7)}，${run.created_at}，结论 ${run.conclusion}`);

const jobs = JSON.parse(gh(`repos/${repo}/actions/runs/${runId}/jobs`)).jobs;
const log = jobs.map((j) => gh(`repos/${repo}/actions/jobs/${j.id}/logs`)).join('\n');

const failures = [];
if (run.conclusion !== 'success') failures.push(`运行结论不是 success：${run.conclusion}`);

const healthLine = log.split('\n').find((l) => l.includes('后台健康：'));
let health = null;
if (healthLine) {
  console.log(mask(healthLine.replace(/^\S+\s/, '')));
  try {
    health = JSON.parse(healthLine.slice(healthLine.indexOf('{')));
  } catch {
    failures.push('后台健康输出不是 JSON');
  }
} else {
  failures.push('日志里没有后台健康输出');
}
if (health && !(health.ok === true && health.db === 'ok')) failures.push('后台健康不是 ok:true / db:ok');

const migrateLine = log.split('\n').find((l) => l.includes('迁移就绪：'));
if (migrateLine) {
  console.log(mask(migrateLine.replace(/^\S+\s/, '')));
} else {
  failures.push('日志里没有“迁移就绪：”结果行');
}

const commitLine = log.split('\n').find((l) => l.includes('已部署提交：'));
if (commitLine) {
  const deployedSha = commitLine.slice(commitLine.indexOf('已部署提交：') + '已部署提交：'.length).trim();
  console.log(`已部署提交：${deployedSha.slice(0, 7)}`);
  if (deployedSha !== run.head_sha) {
    failures.push(`服务器已部署提交（${deployedSha}）与本次运行 head_sha（${run.head_sha}）不一致`);
  }
} else {
  failures.push('日志里没有“已部署提交：”校验行');
}

// deploy.sh 用 curl -f 访问 nginx：不带密码时 curl 报 401，或打印 http_code 401
const nginx401 = /returned error: 401|不带密码应为 401）：401/.test(log);
console.log(`经 nginx 不带密码访问：${nginx401 ? '401（口令保护生效）' : '未见 401'}`);
if (!nginx401) failures.push('不带密码经 nginx 访问没有返回 401');

if (failures.length) {
  for (const f of failures) console.error(`✗ ${f}`);
  process.exit(1);
}
console.log('✓ deploy 全绿、后台健康 ok:true、nginx 口令保护生效（带密码登录未自动化核对）');
