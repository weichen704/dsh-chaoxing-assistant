// 临时数据清理：用户点「停止」立即清；没点停止则超过 TTL（默认 24 小时）自动清。
// 只清理插件自己产生的运行产物（任务日志 / 验证码 / 截图 / 临时操作文件 / 坏档备份），
// 绝不碰 profiles（Edge 登录态）、fonts、state.json 主档以及账号/课程/答案/作业缓存。
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import * as pathsMod from './paths.mjs';

const { paths } = pathsMod;

const HOUR = 3600 * 1000;
const ACTIVE_ENGINE = new Set(['starting', 'running', 'need_captcha']);
const RUN_LOG_RE = /^job_run_[\w-]{1,100}\.jsonl(?:\.1)?$/i;
const BAD_STATE_RE = /^state\.json\.bad-\d+$/i;
const WORK_TEMP_RE = /^(?:act-[\w-]{3,160}(?:\.out)?\.json|shot-\d+\.png|screen-\d+\.png)$/i;
function isSharedArtifact(p,dir,name) {
  if (dir===p.captchas) return /^(?:cap_[\w-]{1,130}|work_[0-9]{8,20})\.png$/i.test(name);
  if (dir===p.shots) return /^(?:(?:shot|screen)[_-][\w-]{1,100}|work_[\w-]{6,160})\.png$/i.test(name);
  return WORK_TEMP_RE.test(name) || /^(?:tmp_[\w-]{1,100}\.bin|stemimg-[\w-]{5,150}\.json)$/i.test(name);
}
function fingerprint(file) {
  try {
    const stat=fs.lstatSync(file,{bigint:true});
    return stat.isFile()&&stat.nlink===1n ? [stat.dev,stat.ino,stat.ctimeNs,stat.mtimeNs,stat.size].join('-') : '';
  } catch { return ''; }
}
function workDirectory(p, raw) {
  const requested = String(raw || '').trim();
  if (!requested || !path.isAbsolute(requested) || requested.startsWith('\\') || requested.startsWith('//')) return p.tmp;
  const target = path.resolve(requested);
  // An explicit legacy work folder must not grant access to permanent data,
  // base ancestors, or a user's home if the setting points to the wrong place.
  const inside = (parent, child) => {
    const rel = path.relative(parent, child);
    return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
  };
  if (inside(p.base, target) || inside(target, p.base) || target.split(path.sep).some(part => part.toLowerCase()==='.dsh-chaoxing')) return p.tmp;
  if ([path.parse(target).root, homedir(), process.cwd()].some(dir => path.relative(dir, target)==='')) return p.tmp;
  return target;
}

function toInt(v, d) {
  if (v === undefined || v === null || v === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? Math.floor(n) : d;
}

function fileStat(file) {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}

/**
 * 插件临时数据清理器。
 * - start()：启动 5 秒后扫一次，之后每 intervalMinutes 扫一次（只清超过 ttlHours 的）
 * - afterStop()：用户点「停止」时同步清一次；任务真正退出前还会写最后几行日志，
 *   所以 10s/45s/5min 后再按“停止时刻已存在的路径”补刀，新任务的新文件不会误删
 * - dispose()：清掉所有 timer（插件卸载时调用；未清完的交给下次启动的 TTL 扫描）
 */
export class TempCleaner {
  constructor({ deps = {}, config = {}, log = () => {} } = {}) {
    this.deps = deps;
    this.log = typeof log === 'function' ? log : () => {};
    const raw = config && typeof config === 'object' ? config : {};
    const c = raw.cleanup && typeof raw.cleanup === 'object' ? raw.cleanup : {};
    this.enabled = raw.cleanup !== false && c.enabled !== false;
    this.ttlMs = Math.max(1, toInt(c.ttlHours ?? process.env.CHAOXING_TEMP_TTL_HOURS, 24)) * HOUR;
    this.intervalMs = Math.max(1, toInt(c.intervalMinutes, 30)) * 60 * 1000;
    const defer = Array.isArray(c.deferMs)
      ? c.deferMs.map((n) => toInt(n, -1)).filter((n) => n >= 0)
      : null;
    this.deferMs = defer && defer.length ? defer : [10 * 1000, 45 * 1000, 5 * 60 * 1000];
    // A delayed stop callback must never follow a later host's environment.
    this.locations = { ...paths() };
    this.workDir = workDirectory(this.locations, c.workDir || process.env.CHAOXING_WORKDIR);
    this._timers = new Set();
    this._interval = null;
    this._busy = false;
    this._started = false;
    this._lastSweep = 0;
  }

  start() {
    if (!this.enabled || this._started) return this;
    this._started = true;
    // 启动时先让插件跑起来，5 秒后再扫，避免和 DSH 启动/浏览器拉起抢 IO
    this._schedule(() => this.sweep('startup'), 5000);
    this._interval = setInterval(() => this.sweep('interval'), this.intervalMs);
    if (typeof this._interval.unref === 'function') this._interval.unref();
    return this;
  }

  dispose() {
    this._disposed=true;
    this._started = false;
    for (const t of this._timers) clearTimeout(t);
    this._timers.clear();
    if (this._interval) {
      clearInterval(this._interval);
      this._interval = null;
    }
  }

  /** 启动时/定时扫描：只删“最后修改时间”超过 TTL 的文件 */
  sweep(why = 'interval') {
    if (!this.enabled) return { ok: true, enabled: false, deleted: 0, bytes: 0, skipped: 0 };
    if (this._busy) return { ok: true, busy: true, deleted: 0, bytes: 0, skipped: 0 };
    const cutoff = Date.now() - this.ttlMs;
    const out = this._purge({
      forceLogs: false,
      stopping: false,
      sharedCutoff: cutoff,
      pruneLog: true,
    });
    this._lastSweep = Date.now();
    const note = {
      ev: 'temp-cleanup',
      why: String(why || 'interval').slice(0, 40),
      files: out.deleted,
      bytes: out.bytes,
      skipped: out.skipped,
    };
    if (out.pruned) note.prunedLines = out.pruned;
    if (out.deleted || out.pruned) this._note(note);
    return {
      ok: true,
      deleted: out.deleted,
      bytes: out.bytes,
      skipped: out.skipped,
      pruned: out.pruned,
    };
  }

  /** 用户点「停止」：立即清本轮/历史任务产物，并安排三次延迟补刀 */
  afterStop(reason = 'stop') {
    if (!this.enabled) return { ok: true, enabled: false, deleted: 0, bytes: 0, skipped: 0 };
    if (this._busy) return { ok: true, busy: true, deleted: 0, bytes: 0, skipped: 0 };
    const now = Date.now();
    const why = String(reason || 'stop').slice(0, 80);
    // 停止中的 job（stopRequested=true）视为可清，其他仍在跑的 job 的日志/共享临时文件保留
    const first = this._purge({
      forceLogs: true,
      stopping: true,
      sharedCutoff: now,
      pruneLog: false,
      collectShared: true,
    });
    if (first.deleted) {
      this._note({
        ev: 'temp-cleanup',
        why: `stop:${why}`,
        files: first.deleted,
        bytes: first.bytes,
        skipped: first.skipped,
      });
    }
    // 任务退出前还会 append 一行 end 日志，立即删掉后该文件会重新出现；
    // 只重试“停止那一刻已存在”的路径，新任务的 job 文件名唯一，不会误删。
    const stopLogs = first.runLogs;
    const stopShared = first.shared;
    for (const ms of this.deferMs) {
      this._schedule(() => {
        const out = this._purge({
          exactRunLogs: stopLogs,
          exactShared: stopShared,
          forceLogs: true,
          stopping: true,
          sharedCutoff: now,
          pruneLog: false,
        });
        if (out.deleted) {
          this._note({
            ev: 'temp-cleanup',
            why: `stop-delayed:${why}`,
            files: out.deleted,
            bytes: out.bytes,
            skipped: out.skipped,
          });
        }
      }, ms);
    }
    return {
      ok: true,
      deleted: first.deleted,
      bytes: first.bytes,
      skipped: first.skipped,
      deferred: this.deferMs.length,
    };
  }

  _schedule(fn, ms) {
    const t = setTimeout(() => {
      this._timers.delete(t);
      try {
        fn();
      } catch (e) {
        this._note({ ev: 'temp-cleanup-error', err: String((e && e.message) || e).slice(0, 300) });
      }
    }, Math.max(0, ms));
    if (typeof t.unref === 'function') t.unref();
    this._timers.add(t);
    return t;
  }

  /**
   * 核心清理。返回 {deleted, bytes, skipped, pruned, runLogs, shared}。
   * @param {object} opts
   * @param {boolean} opts.forceLogs  true=停止时清所有非活跃 job 日志；false=只清超过 TTL 的
   * @param {boolean} opts.stopping   是否把 stopRequested=true 的 job 视为“已停”
   * @param {number} opts.sharedCutoff 共享目录（验证码/截图/tmp/workDir）文件的 mtime 上限
   * @param {boolean} opts.pruneLog    是否裁剪 plugin.jsonl 旧行 + 清坏档/轮转日志
   * @param {string[]|null} opts.exactRunLogs 只重试这些任务日志路径
   * @param {boolean} opts.collectShared 是否先记录（不一定删除）共享目录旧文件，供延迟补刀
   * @param {{file:string,key:string}[]|null} opts.exactShared 只重试仍符合初次快照的共享文件
   */
  _purge({
    forceLogs,
    stopping,
    sharedCutoff,
    pruneLog,
    exactRunLogs = null,
    collectShared = false,
    exactShared = null,
  }) {
    if (this._busy || this._disposed || this.deps.store?.canRun?.(true)===false) return { deleted: 0, bytes: 0, skipped: 0, pruned: 0, runLogs: [], shared: [] };
    this._busy = true;
    const out = { deleted: 0, bytes: 0, skipped: 0, pruned: 0, runLogs: [], shared: [] };
    try {
      // 插件日志是 250ms 批量落盘的（见 paths.mjs）；先落盘再删，避免删完又被缓冲区重新写出来
      try {
        if (typeof pathsMod.flushLogsSync === 'function') pathsMod.flushLogsSync();
      } catch {
        /* 旧版 paths.mjs 没有这个导出也不影响清理 */
      }
      const p = this.locations;
      const active = this._activeIds({ includeStopping: !stopping });
      // 共享文件必须等任务真正退出，即使已经点击停止也不能提前删除。
      // TTL 扫描仍把它们算作存活，避免任务还没退完就被删了日志/验证码。
      const hasLive = this._hasLiveJobs({ includeStopping: !stopping }) || !!this.deps.autopilot?.running ||
        !!this.deps.taskCache?.busy() || !!this.deps.uiBridge?.isBusy?.();

      // 任务日志只处理插件命名的网页任务文件。
      const candidates = exactRunLogs ? exactRunLogs.slice() : this._jobLogFiles(p.logs);
      for (const file of candidates) {
        const id = this._jobIdFromLog(file);
        if (id && active.has(id)) continue;
        if (!exactRunLogs && stopping && fingerprint(file)) out.runLogs.push(file);
        if (!forceLogs) {
          const st = fileStat(file);
          if (!st || !st.isFile() || st.mtimeMs > sharedCutoff) continue;
        }
        this._unlink(file, out);
      }

      // 2) 共享临时目录：只有完全没有在跑的任务时才删，避免删掉别的任务正在用的验证码/截图
      // 点停止时不受 mtime 限制：同一毫秒内刚生成的文件 mtime 可能晚于 now，也要收进补刀清单。
      const sharedCut = stopping ? Number.POSITIVE_INFINITY : sharedCutoff;
      let sharedFiles = [];
      if (exactShared) {
        sharedFiles = exactShared.filter(x=>x.key && fingerprint(x.file)===x.key).map(x=>x.file);
      } else if (collectShared || !hasLive) {
        for (const dir of [p.captchas, p.shots, p.tmp]) {
          for (const file of this._walk(dir, 0)) {
            if (!isSharedArtifact(p,dir,path.basename(file))) continue;
            if (this._olderThan(file, sharedCut)) sharedFiles.push(file);
          }
        }
        for (const file of this.workDir===p.tmp ? [] : this._walk(this.workDir, 0)) {
          if (!WORK_TEMP_RE.test(path.basename(file))) continue;
          if (this._olderThan(file, sharedCut)) sharedFiles.push(file);
        }
      }
      if (collectShared) out.shared = sharedFiles.map(file=>({file,key:fingerprint(file)})).filter(x=>x.key);
      if (!hasLive) {
        for (const file of sharedFiles) this._unlink(file, out);
      }

      // 3) 全局旧档只在 TTL 扫描时清（点停止时保留，方便排查）
      if (pruneLog) {
        for (const name of this._readdir(p.base)) {
          if (!BAD_STATE_RE.test(name)) continue;
          const file = path.join(p.base, name);
          if (!this._olderThan(file, sharedCutoff)) continue;
          this._unlink(file, out);
        }
        const rotated = path.join(p.logs, 'plugin.jsonl.1');
        if (this._olderThan(rotated, sharedCutoff)) this._unlink(rotated, out);
        this._prunePluginLog(sharedCutoff, out);
      }
      return out;
    } finally {
      this._busy = false;
    }
  }

  /** 正在运行的网页任务 */
  _activeIds({ includeStopping }) {
    const out = new Set();
    try {
      for (const job of this.deps.engine?.jobs?.values?.() || []) {
        if (!job || !ACTIVE_ENGINE.has(job.state)) continue;
        if (!includeStopping && job.stopRequested) continue;
        out.add(String(job.id));
      }
    } catch {
      /* ignore */
    }
    return out;
  }

  _hasLiveJobs({ includeStopping = true } = {}) {
    try {
      for (const job of this.deps.engine?.jobs?.values?.() || []) {
        if (!job || !ACTIVE_ENGINE.has(job.state)) continue;
        if (!includeStopping && job.stopRequested) continue;
        return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  _jobLogFiles(dir) {
    const out = [];
    for (const name of this._readdir(dir)) {
      if (!RUN_LOG_RE.test(name)) continue;
      out.push(path.join(dir, name));
    }
    return out;
  }

  _jobIdFromLog(file) {
    const name = path.basename(file);
    if (!RUN_LOG_RE.test(name)) return '';
    return name.replace(/^job_/i, '').replace(/\.jsonl(?:\.1)?$/i, '');
  }

  _olderThan(file, cutoff) {
    const st = fileStat(file);
    return !!(st && st.isFile() && st.mtimeMs <= cutoff);
  }

  /** 解析成真实目录（跟随 junction/symlink）；不存在或不是目录返回 '' */
  _realDir(dir) {
    try {
      // Node 26 + Windows：fs.realpathSync 会把目录联接（junction）当成普通目录原样返回，
      // 只有 realpathSync.native 才真正解析到目标。这里优先用 native，拿不到再退回 JS 版，
      // 否则 junction 下的文件会被当成「数据目录内」而被删除（会删到数据目录外面去）。
      let real = '';
      try {
        real = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(dir) : fs.realpathSync(dir);
      } catch {
        real = fs.realpathSync(dir);
      }
      return real && path.relative(path.resolve(dir),real)==='' && !fs.lstatSync(dir).isSymbolicLink() && fs.statSync(real).isDirectory() ? real : '';
    } catch {
      return '';
    }
  }

  /**
   * 允许清理的根目录：数据目录，以及显式配置的 workDir。
   * 根目录本身可能被替换成 junction/mount，所以先 realpath 再比较；
   * 不在任何根目录下的文件一律不删（防 junction/workDir 把删除带出数据目录）。
   */
  _roots() {
    const baseAbs = path.resolve(this.locations.base);
    const baseReal = this._realDir(baseAbs);
    const out = [];
    if (baseReal) out.push(baseReal);
    // workDir 是显式配置的外部目录时允许；但如果它词法上位于数据目录内，
    // realpath 又跑到外面（tmp 被换成 junction），就不能把它当根目录，
    // 否则 junction 的目标会整体变成「可删范围」。
    const wdAbs = path.resolve(this.workDir);
    const wdReal = this._realDir(wdAbs);
    if (wdReal) {
      const rel = path.relative(baseAbs, wdAbs);
      const lexInBase = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      if (!lexInBase) {
        out.push(wdReal);
      } else {
        const relReal = baseReal ? path.relative(baseReal, wdReal) : '..';
        const realInBase = relReal === '' || (!relReal.startsWith('..') && !path.isAbsolute(relReal));
        if (realInBase && !out.includes(wdReal)) out.push(wdReal);
      }
    }
    return out;
  }

  _contained(dir) {
    const roots = this._roots();
    if (!roots.length) return '';
    const real = this._realDir(dir);
    if (!real) return '';
    for (const root of roots) {
      const rel = path.relative(root, real);
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return real;
    }
    return '';
  }

  _walk(dir, depth, out = []) {
    const real = this._contained(dir);
    if (!real) return out;
    this._walkInner(real, depth, out);
    return out;
  }

  _walkInner(dir, depth, out) {
    for (const name of this._readdir(dir)) {
      const full = path.join(dir, name);
      const st = fileStat(full);
      if (!st) continue;
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (depth > 0) {
          // 逐层再校验一次：`All Users` 这类 junction 的 lstat 已是 symlink，这里兜住真实目录挂载
          const sub = this._contained(full);
          if (sub) this._walkInner(sub, depth - 1, out);
        }
        continue;
      }
      if (st.isFile()) out.push(full);
    }
    return out;
  }

  _readdir(dir) {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  }

  _unlink(file, out) {
    const st = fileStat(file);
    if (!st || !st.isFile() || st.nlink!==1) return false;
    // 删除前再校验一次父目录真实位置（防 junction / 符号链接把删除带出数据目录）
    if (!this._contained(path.dirname(file))) {
      out.skipped += 1;
      return false;
    }
    try {
      fs.unlinkSync(file);
      out.deleted += 1;
      out.bytes += st.size;
      return true;
    } catch {
      // Windows 上文件可能正被 Edge/PowerShell 占用：静默跳过，交给延迟补刀或 TTL 下次扫描
      out.skipped += 1;
      return false;
    }
  }

  /** 按行时间戳裁剪 plugin.jsonl（小文件不动，避免频繁重写） */
  _prunePluginLog(cutoff, out) {
    const file = path.join(this.locations.logs, 'plugin.jsonl');
    const st = fileStat(file);
    if (!st || !st.isFile() || st.nlink!==1 || !this._contained(path.dirname(file)) || st.size < 32 * 1024) return;
    let raw = '';
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return;
    }
    const keep = [];
    let dropped = 0;
    for (const line of raw.split('\n')) {
      if (!line) continue;
      let at = 0;
      try {
        const rec = JSON.parse(line);
        at = Date.parse(rec.at || rec.t || '');
      } catch {
        at = 0;
      }
      if (at && at < cutoff) {
        dropped += 1;
        continue;
      }
      keep.push(line);
    }
    if (!dropped) return;
    try {
      const tmp = `${file}.${process.pid}.clean.tmp`;
      fs.writeFileSync(tmp, keep.length ? keep.join('\n')+'\n' : '', {encoding:'utf8',flag:'wx',mode:0o600});
      fs.renameSync(tmp, file);
      out.pruned += dropped;
    } catch {
      out.skipped += 1;
    }
  }

  _note(obj) {
    try {
      this.log(obj);
    } catch {
      /* ignore */
    }
  }
}
