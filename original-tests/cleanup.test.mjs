// 临时数据清理器回归测试（不打包进插件）：node test/cleanup.test.mjs
// 覆盖：TTL 扫描只删旧文件、活跃任务保护、点停止立即清 + 延迟补刀、关闭开关、不碰关键数据。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-cleanup-'));
process.env.CHAOXING_DATA_DIR = path.join(root, 'data');
process.env.CHAOXING_WORKDIR = path.join(root, 'work');

const { TempCleaner } = await import('../lib/cleanup.mjs');
const { paths, appendLog, flushLogsSync } = await import('../lib/paths.mjs');

const NOW = Date.now();
const OLD = NOW - 25 * 3600 * 1000;
const H23 = NOW - 23 * 3600 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exists = (file) => fs.existsSync(file);

function write(file, text = 'x', mtime = NOW) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (mtime !== NOW) fs.utimesSync(file, new Date(mtime), new Date(mtime));
  return file;
}
const writeOld = (file, text = 'x') => write(file, text, OLD);

const p = paths();
const jobs = new Map();
const deps={engine:{jobs}};
const newCleaner = (overrides = {}) =>
  new TempCleaner({
    deps,
    config: { cleanup: { ttlHours: 24, intervalMinutes: 30, ...overrides } },
    log: () => {},
  });

const cleaner = newCleaner();
let failed = false;
try {
  // ---------- 夹具 ----------
  const stateFile = write(
    p.stateFile,
    JSON.stringify({ version: 1, accounts: { zzh: { nick: '测试' } }, answers: { q1: 'A' }, courses: { c1: {} } }),
    OLD,
  );
  writeOld(path.join(p.profiles, 'edge-a2', 'Preferences'));
  writeOld(path.join(p.fonts, 'font.ttf'));

  // 任务日志：旧的应删，新的（没超 TTL）应留
  const oldJobLog = writeOld(path.join(p.logs, 'job_run_old.jsonl'), '{"ev":"old"}\n');
  const newJobLog = write(path.join(p.logs, 'job_run_new.jsonl'), '{"ev":"new"}\n');
  const h23Log = write(path.join(p.logs, 'job_run_23h.jsonl'), '{"ev":"23h"}\n', H23);

  writeOld(path.join(p.captchas, 'cap_old.png'));
  const capNew = write(path.join(p.captchas, 'cap_new.png'));
  writeOld(path.join(p.shots, 'shot_old.png'));
  const shotNew = write(path.join(p.shots, 'shot_new.png'));
  writeOld(path.join(p.tmp, 'tmp_old.bin'));
  const tmpNew = write(path.join(p.tmp, 'tmp_new.bin'));

  const work = process.env.CHAOXING_WORKDIR;
  writeOld(path.join(work, 'uia2.cache.ps1'));
  writeOld(path.join(work, 'act-1-2-3.json'));
  writeOld(path.join(work, 'act-1-2-3.out.json'));
  writeOld(path.join(work, 'shot-123.png'));
  writeOld(path.join(work, 'screen-123.png'));
  writeOld(path.join(work, 'keep.txt'));
  const actNew = write(path.join(work, 'act-9-9-9.json'));
  const shotNew2 = write(path.join(work, 'shot-999.png'));

  const badState = writeOld(path.join(p.base, 'state.json.bad-123'));
  const rotated = writeOld(path.join(p.logs, 'plugin.jsonl.1'));

  // plugin.jsonl：一半旧行一半新行，体积超过 32KB 触发裁剪
  const pluginLog = path.join(p.logs, 'plugin.jsonl');
  const lines = [];
  for (let i = 0; i < 500; i += 1) {
    lines.push(JSON.stringify({ at: new Date(i % 2 ? OLD : NOW).toISOString(), ch: 'test', i, pad: 'x'.repeat(100) }));
  }
  fs.writeFileSync(pluginLog, `${lines.join('\n')}\n`);

  // junction 逃逸：tmp 下挂一个指向数据目录外的 junction，里面的旧文件不能被删
  const outside = path.join(root, 'outside');
  const escapeOld = writeOld(path.join(outside, 'shot-555.png'));
  let junctionWorks = false;
  try {
    fs.symlinkSync(outside, path.join(p.tmp, 'jct'), 'junction');
    junctionWorks = true;
  } catch {
    /* Windows 上普通用户可建 junction；失败就跳过这条断言 */
  }

  // ---------- 1) TTL 扫描 ----------
  const s1 = cleaner.sweep('test-sweep');
  assert.equal(s1.ok, true);
  assert.equal(exists(oldJobLog), false, '超过 24h 的 job 日志应删除');
  assert.equal(exists(newJobLog), true, '没超 TTL 的 job 日志应保留');
  assert.equal(exists(h23Log), true, '23h 的日志未到 TTL 应保留');
  assert.equal(exists(path.join(p.captchas, 'cap_old.png')), false, '旧验证码应删除');
  assert.equal(exists(capNew), true, '新验证码应保留');
  assert.equal(exists(path.join(p.shots, 'shot_old.png')), false, '旧截图应删除');
  assert.equal(exists(shotNew), true, '新截图应保留');
  assert.equal(exists(path.join(p.tmp, 'tmp_old.bin')), false, '旧 tmp 应删除');
  assert.equal(exists(tmpNew), true, '新 tmp 应保留');
  assert.equal(exists(path.join(work, 'act-1-2-3.json')), false, '旧动作文件应删除');
  assert.equal(exists(path.join(work, 'act-1-2-3.out.json')), false, '旧动作结果应删除');
  assert.equal(exists(path.join(work, 'uia2.cache.ps1')), true, '不处理旧脚本');
  assert.equal(exists(path.join(work, 'shot-123.png')), false, '旧桌面截图应删除');
  assert.equal(exists(path.join(work, 'screen-123.png')), false, '旧屏幕截图应删除');
  assert.equal(exists(actNew), true, '新动作文件应保留');
  assert.equal(exists(shotNew2), true, '新桌面截图应保留');
  assert.equal(exists(path.join(work, 'keep.txt')), true, '不匹配临时文件名的文件必须保留');
  assert.equal(exists(badState), false, '旧坏档备份应删除');
  assert.equal(exists(rotated), false, '旧轮转日志应删除');
  assert.equal(exists(stateFile), true, 'state.json 主档不能删');
  assert.equal(exists(path.join(p.profiles, 'edge-a2', 'Preferences')), true, 'profiles 登录态不能删');
  assert.equal(exists(path.join(p.fonts, 'font.ttf')), true, 'fonts 不能删');
  assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).accounts.zzh.nick, '测试', 'state.json 内容不能被改');
  const kept = fs.readFileSync(pluginLog, 'utf8').split('\n').filter(Boolean);
  assert.equal(kept.length, 250, 'plugin.jsonl 只保留新行');
  assert.ok(s1.deleted >= 10, `应删除多个文件（实际 ${s1.deleted}）`);
  if (junctionWorks) assert.equal(exists(escapeOld), true, 'junction 指向数据目录外的文件不能删');

  // ---------- 2) 活跃任务保护 ----------
  jobs.set('run_live', { id: 'run_live', state: 'running' });
  const liveLog = writeOld(path.join(p.logs, 'job_run_live.jsonl'), '{"ev":"live"}\n');
  const liveCap = writeOld(path.join(p.captchas, 'cap_live_old.png'));
  cleaner.sweep('test-active');
  assert.equal(exists(liveLog), true, '运行中任务的日志不能删');
  assert.equal(exists(liveCap), true, '运行中任务的验证码不能删');
  jobs.delete('run_live');

  // ---------- 3) 点停止：立即清 + 延迟补刀 ----------
  jobs.clear();
  jobs.set('run_stop', { id: 'run_stop', state: 'running', stopRequested: true });
  jobs.set('run_other', { id: 'run_other', state: 'running', stopRequested: false });
  const stopLog = write(path.join(p.logs, 'job_run_stop.jsonl'), '{"ev":"start"}\n');
  const otherLog = write(path.join(p.logs, 'job_run_other.jsonl'), '{"ev":"other"}\n');
  const stopCap = write(path.join(p.captchas, 'cap_stop.png'));

  const stopper = newCleaner({ deferMs: [60, 120] });
  const r1 = stopper.afterStop('test-stop');
  assert.equal(r1.ok, true);
  assert.ok(r1.deleted >= 1);
  assert.equal(exists(stopLog), false, 'stopRequested 的任务日志应立即删除');
  assert.equal(exists(otherLog), true, '其他仍在运行的任务日志应保留');
  assert.equal(exists(stopCap), true, '还有任务在跑时共享验证码应保留');
  assert.equal(jobs.get('run_stop').state, 'running', '删除磁盘日志不能改内存里的任务状态');

  // 模拟任务退出前又补写了一行 end 日志；延迟补刀应只删这条旧路径
  jobs.get('run_other').state = 'done';
  write(stopLog, '{"ev":"end"}\n');
  await sleep(220);
  assert.equal(exists(stopLog), false, '延迟补刀应清掉停止后补写的日志');
  assert.equal(exists(stopCap), false, '任务都退出后延迟补刀应清共享验证码');
  assert.equal(exists(otherLog), true, '延迟补刀不能删其他任务的日志');

  // ---------- 4) 开关 ----------
  const off = new TempCleaner({ deps, config: { cleanup: false }, log: () => {} });
  const offFile = writeOld(path.join(p.logs, 'job_run_off.jsonl'), '{"ev":"off"}\n');
  const r2 = off.sweep('off');
  assert.equal(r2.enabled, false);
  assert.equal(exists(offFile), true, 'cleanup:false 时不能清任何东西');

  // ---------- 6) 与 250ms 批量落盘日志配合：先落盘再删，flush 不能复活已删文件 ----------
  jobs.clear();
  const bufLog = path.join(p.logs, 'job_run_buf.jsonl');
  appendLog(bufLog, { at: new Date().toISOString(), ev: 'buffered' });
  cleaner.afterStop('buffer-stop');
  assert.equal(exists(bufLog), false, '停止清理应先落盘再删，且 flush 不能复活文件');
  flushLogsSync();
  assert.equal(exists(bufLog), false, 'flush 后不能复活已删任务日志');

  // 缓冲里的旧行也必须参与 plugin.jsonl 裁剪，不能被 flush 重新写回
  appendLog(pluginLog, { at: new Date(OLD).toISOString(), ch: 'buffered-old', pad: 'x'.repeat(100) });
  cleaner.sweep('buffer-prune');
  assert.equal(fs.readFileSync(pluginLog, 'utf8').includes('buffered-old'), false, '缓冲的旧行应被裁剪');

  // ---------- 7) 清理日志自身不会写脏数据 ----------
  jobs.clear();
  write(path.join(p.logs, 'job_run_final.jsonl'));
  cleaner.sweep('final');
  assert.equal(exists(p.stateFile), true);
  stopper.dispose();
  cleaner.dispose();
  console.log(JSON.stringify({ ok: true, deleted: s1.deleted, bytes: s1.bytes, pruned: s1.pruned }, null, 2));
} catch (e) {
  failed = true;
  console.error('FAILED:', e && e.stack ? e.stack : e);
  console.error('temp dir kept for inspection:', root);
  throw e;
} finally {
  if (!failed) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}
