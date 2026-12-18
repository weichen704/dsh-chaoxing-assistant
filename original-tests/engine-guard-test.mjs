// 引擎侧两项保护的单测：同账号互斥、终态任务淘汰（不启动浏览器/不跑任务）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine } from '../lib/engine.mjs';

let fails = 0;
const ok = (cond, name, extra) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
};

const make = () => {
  const e = Object.create(Engine.prototype);
  e.jobs = new Map();
  e.seq = 0;
  return e;
};

// [1] 同账号互斥
{
  const e = make();
  e.jobs.set('j1', { id: 'j1', account: 'zzh', state: 'running', kind: 'run' });
  const r = e.start({ account: 'zzh', course: { courseid: '1' } });
  ok(r && r.already === true, '同账号 running → already', r);
  ok(r.id === 'j1', '返回正在跑的 job id', r.id);
  ok(e.jobs.size === 1, '没有创建新 job', e.jobs.size);

  const scan = make();
  scan.jobs.set('s1', { id: 's1', account: { name: 'zzh' }, state: 'starting', kind: 'scan' });
  const r2 = scan.start({ account: 'zzh', course: { courseid: '1' } });
  ok(r2 && r2.already === true, '对象账号 vs 字符串账号也能互斥', r2);

  const cap = make();
  cap.jobs.set('c1', { id: 'c1', account: 'zzh', state: 'need_captcha' });
  ok(cap.start({ account: 'zzh', course: {} }).already === true, '等验证码的任务也算 busy');

  const other = make();
  other.jobs.set('j1', { id: 'j1', account: 'zzh', state: 'done', kind: 'run' });
  // 终态不算 busy：这里只验证 _busyJobFor 为 null（不真的 start，避免拉起浏览器）
  ok(other._busyJobFor('zzh') === null, '终态任务不阻塞新任务');
  ok(other._busyJobFor('someone-else') === null, '别的账号不阻塞');
}

// [2] 终态淘汰
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-evict-'));
  const e = make();
  const now = Date.now();
  for (let i = 0; i < 30; i += 1) {
    const id = 'job' + i;
    const logPath = path.join(dir, id + '.jsonl');
    fs.writeFileSync(logPath, 'x\\n');
    e.jobs.set(id, { id, state: 'done', endedAt: now - i * 1000, logPath });
  }
  e.jobs.set('live', { id: 'live', state: 'running', startedAt: now, logPath: path.join(dir, 'live.jsonl') });
  fs.writeFileSync(path.join(dir, 'live.jsonl'), 'x\\n');

  e.evictTerminalJobs();
  ok(e.jobs.size === 21, '保留 20 个终态 + 1 个运行中', e.jobs.size);
  ok(e.jobs.has('live'), '运行中的任务没被删');
  ok(e.jobs.has('job0') && e.jobs.has('job19'), '保留最近的 20 个', [...e.jobs.keys()].slice(0, 3));
  ok(!e.jobs.has('job20') && !e.jobs.has('job29'), '淘汰最旧的 10 个');
  ok(!fs.existsSync(path.join(dir, 'job20.jsonl')), '被淘汰 job 的日志文件已删');
  ok(fs.existsSync(path.join(dir, 'job0.jsonl')), '保留 job 的日志文件还在');
  ok(fs.existsSync(path.join(dir, 'live.jsonl')), '运行中 job 的日志没被删');

  // 少于 keep 时不删
  const small = make();
  small.jobs.set('a', { id: 'a', state: 'done', endedAt: 1, logPath: '' });
  small.jobs.set('b', { id: 'b', state: 'error', endedAt: 2, logPath: '' });
  small.evictTerminalJobs();
  ok(small.jobs.size === 2, '少量终态不触发淘汰');
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(fails ? '\n结果：' + fails + ' 失败' : '\n结果：全部通过');
process.exit(fails ? 1 : 0);
