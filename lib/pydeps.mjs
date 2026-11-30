// OCR 依赖（ddddocr / rapidocr_onnxruntime）的探测与按需安装。
// 为什么需要：插件只带 python/*.py 脚本，不带 Python 依赖包；DSH 自带 runtime python
// 里也没有这三个包。开发机上能识别是因为有人手工往 runtime 的 site-packages 里丢了
// zz-chaoxing-ocr.pth 指向开发机 venv —— 换台电脑就只剩 ModuleNotFoundError，
// 表现为章节测验 quiz-font-abort（不交卷）和 9010 验证码识别失败。
// 做法：首次真正需要 OCR 时，用 runtime python 建一个 --system-site-packages 的 venv
//（继承自带的 numpy/Pillow），pip 走国内镜像装 ddddocr + rapidocr_onnxruntime，
// 失败按清华 → 阿里 → 官方源顺序回退；装好后所有子进程都用这个 venv 的解释器。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { dataDir, ensureDir } from './paths.mjs';

/** 需要能 import 成功的模块（onnxruntime 是 rapidocr 的依赖，导入 rapidocr 会连带加载） */
export const MODULES = ['ddddocr', 'rapidocr_onnxruntime'];
const PIP_PKGS = ['ddddocr', 'rapidocr_onnxruntime'];
const MIRRORS = [
  { name: '清华', url: 'https://pypi.tuna.tsinghua.edu.cn/simple' },
  { name: '阿里', url: 'https://mirrors.aliyun.com/pypi/simple/' },
  { name: '官方', url: '' },
];
const PROBE_TTL = 10 * 60 * 1000;
const FAIL_BACKOFF = 5 * 60 * 1000;
const INSTALL_TIMEOUT = 20 * 60 * 1000;

const st = {
  state: 'unknown', // unknown | checking | ready | missing | installing | failed
  python: '',
  pyVersion: '',
  missing: [],
  message: '',
  progress: 0,
  detail: '',
  at: 0,
  installAt: 0,
  lastError: '',
};

/** 已确认可用的解释器（venv 或配置里那个）。所有子进程优先用它。 */
let active = '';
let probing = null;
let lastFailAt = 0;

function exists(p) {
  try {
    return !!p && fs.existsSync(p);
  } catch {
    return false;
  }
}

/** 依赖安装目录（整个 venv 都在这里） */
export function depsDir() {
  return path.join(dataDir(), 'py');
}

/** venv 里的解释器路径（Windows: Scripts/python.exe，其它: bin/python3） */
export function venvPython() {
  const dir = depsDir();
  if (process.platform === 'win32') return path.join(dir, 'Scripts', 'python.exe');
  return path.join(dir, 'bin', 'python3');
}

/** 探测到的可用解释器；没有就返回空串 */
export function activePython() {
  return active;
}

let scanAt = 0;
let baseCached = '';

/** 兜底解释器：显式 > CHAOXING_PYTHON > 最近一次扫到的 DSH runtime python > PATH 里的 python */
export function basePython(explicit) {
  for (const p of [explicit, process.env.CHAOXING_PYTHON, baseCached]) {
    if (exists(p)) return p;
  }
  // 只缓存「真实存在」的绝对路径；PATH 里的裸名字不算命中。
  // 刚扫过仍没找到时短期直接返回 PATH 兜底，避免每次 OCR 都 readdir 一遍运行时目录。
  if (scanAt && Date.now() - scanAt < 60000) return 'python';
  scanAt = Date.now();
  const runtimes = path.join(os.homedir(), '.dsh', 'dsh-runtimes');
  try {
    for (const dir of fs.readdirSync(runtimes)) {
      for (const rel of [
        ['dependencies', 'python', 'python.exe'],
        ['dependencies', 'python', 'bin', 'python3'],
        ['python', 'python.exe'],
      ]) {
        const p = path.join(runtimes, dir, ...rel);
        if (exists(p)) {
          baseCached = p;
          return p;
        }
      }
    }
  } catch {
    /* ignore */
  }
  return 'python';
}

/** 跑一个子进程，按行回调（pip 的进度条用 \r 刷新，这里一并切开） */
function runExe(exe, args, { timeoutMs = 120000, env, onLine } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: env || process.env });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String((e && e.message) || e) });
      return;
    }
    let out = '';
    let err = '';
    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      resolve({ code: -2, stdout: out, stderr: `${err}\n（超时 ${timeoutMs}ms）`, timeout: true });
    }, timeoutMs);
    timer.unref?.();
    const feed = (chunk, isErr) => {
      const s = String(chunk);
      if (isErr) err += s;
      else out += s;
      if (err.length > 200000) err = err.slice(-200000);
      if (out.length > 200000) out = out.slice(-200000);
      if (onLine) {
        for (const line of s.split(/[\r\n]+/)) {
          if (line.trim()) {
            try {
              onLine(line.trim(), !!isErr);
            } catch {
              /* ignore */
            }
          }
        }
      }
    };
    child.stdout.on('data', (d) => feed(d, false));
    child.stderr.on('data', (d) => feed(d, true));
    child.on('error', (e) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ code: -1, stdout: out, stderr: `${err}\n${String((e && e.message) || e)}` });
    });
    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ code, stdout: out, stderr: err });
    });
  });
}

const PROBE_SCRIPT = [
  'import json,sys',
  'r={"py":sys.version.split()[0],"missing":[],"why":{}}',
  'for m in ("ddddocr","rapidocr_onnxruntime"):',
  '    try:',
  '        __import__(m)',
  '    except Exception as e:',
  '        r["missing"].append(m); r["why"][m]=(type(e).__name__+": "+str(e))[:300]',
  'print(json.dumps(r))',
].join('\n');

/** 在指定解释器里导入一次依赖，返回 {ok, py, missing, why} */
export async function probe(exe, { timeoutMs = 120000 } = {}) {
  if (!exe) return { ok: false, missing: MODULES.slice(), why: {}, error: '没有可用的 python' };
  const r = await runExe(exe, ['-c', PROBE_SCRIPT], { timeoutMs, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  if (r.code !== 0) {
    return {
      ok: false,
      py: '',
      missing: MODULES.slice(),
      why: {},
      error: (r.stderr || r.stdout || '').trim().slice(-400) || `python 退出码 ${r.code}`,
      code: r.code,
    };
  }
  let info = null;
  const lines = String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0 && !info; i--) {
    const idx = lines[i].indexOf('{');
    if (idx < 0) continue;
    try {
      info = JSON.parse(lines[i].slice(idx));
    } catch {
      /* 不是这一行 */
    }
  }
  if (!info) return { ok: false, py: '', missing: MODULES.slice(), why: {}, error: `探测输出解析失败：${String(r.stdout).slice(-200)}` };
  const missing = Array.isArray(info.missing) ? info.missing : [];
  return { ok: missing.length === 0, py: info.py || '', missing, why: info.why || {} };
}

function nowIso() {
  return new Date().toISOString();
}

function markReady(exe, info) {
  active = exe;
  st.state = 'ready';
  st.python = exe;
  st.pyVersion = info.py || st.pyVersion;
  st.missing = [];
  st.message = '';
  st.progress = 0;
  st.detail = '';
  st.at = Date.now();
  st.installAt = st.installAt || 0;
}

function missingText(info) {
  const why = info.why || {};
  const bits = (info.missing || []).map((m) => `${m}（${String(why[m] || '未安装').slice(0, 120)}）`);
  return bits.join('；');
}

/** 只探测、不安装：插件启动时用，避免陌生机器一开插件就偷偷下 150MB */
export async function check({ explicit, log } = {}) {
  if (st.state === 'ready' && active && Date.now() - st.at < PROBE_TTL) return status();
  if (probing) return probing;
  probing = (async () => {
    st.state = 'checking';
    st.at = Date.now();
    const tried = [];
    for (const exe of [explicit, process.env.CHAOXING_PYTHON, active, venvPython(), basePython(explicit)]) {
      if (!exe || tried.includes(exe)) continue;
      tried.push(exe);
      // PATH 里的裸 'python' 只有最后才试一次
      if (exe === 'python' && tried.length < 2) continue;
      const info = await probe(exe);
      if (info.ok) {
        markReady(exe, info);
        log?.({ ev: 'pydeps-ready', python: exe, py: info.py });
        return status();
      }
      st.lastError = info.error || missingText(info);
      st.missing = info.missing || [];
      st.pyVersion = info.py || st.pyVersion;
    }
    st.state = 'missing';
    st.python = '';
    st.message = depsMissingText();
    st.at = Date.now();
    log?.({ ev: 'pydeps-missing', tried: tried.length, why: st.lastError.slice(0, 200) });
    return status();
  })().finally(() => {
    probing = null;
  });
  return probing;
}

function depsMissingText() {
  return (
    '缺少 OCR 依赖（ddddocr / rapidocr_onnxruntime）：章节测验的字体解码和验证码识别会失败。' +
    '首次需要时会自动安装（约 150MB，走国内镜像），也可以在面板点「安装依赖」立即装。'
  );
}

/** 确保依赖可用；缺了就装（镜像回退）。成功返回 {ok:true, python} */
export async function ensure({ explicit, force = false, log, onProgress } = {}) {
  if (!force && st.state === 'ready' && active) return { ok: true, python: active, state: 'ready', installed: false, missing: [], message: '' };
  if (!force && process.env.CHAOXING_PYDEPS_AUTO === '0') {
    return {
      ok: false,
      python: active,
      state: 'missing',
      installed: false,
      missing: st.missing.slice(),
      message:
        'OCR 依赖未安装，且自动安装已被关闭（config.pythonDeps.autoInstall=false）：' +
        '请自行安装 ddddocr 与 rapidocr_onnxruntime，或设置 CHAOXING_PYTHON 指向已装好的 python。',
    };
  }
  if (lastFailAt && Date.now() - lastFailAt < FAIL_BACKOFF && !force) {
    return { ok: false, python: active, state: 'failed', installed: false, missing: st.missing, message: st.message, backoff: true };
  }
  const t0 = Date.now();
  const snap = await check({ explicit, log });
  if (snap.state === 'ready') return { ok: true, python: active, state: 'ready', installed: false, missing: [], message: '' };
  const s = await install({ explicit, log, onProgress });
  return { ...s, ms: Date.now() - t0 };
}

function progressFn(onProgress, log) {
  let last = 0;
  return (line) => {
    const m = /(\d{1,3})%/.exec(line);
    if (m) {
      const pct = Math.min(100, Number(m[1]));
      if (pct !== st.progress) st.progress = pct;
      if (Date.now() - last > 4000) {
        last = Date.now();
        log?.({ ev: 'pydeps-progress', pct });
        try {
          onProgress?.(pct);
        } catch {
          /* ignore */
        }
      }
      return;
    }
    if (/error|Errno|失败|Could not|No matching|Downloading/i.test(line) && !/^\s*$/.test(line)) {
      st.detail = line.slice(0, 200);
    }
  };
}

/** 建 venv（--system-site-packages 继承 numpy/Pillow）+ 按镜像顺序 pip 安装 */
async function install({ explicit, log, onProgress }) {
  const dir = depsDir();
  ensureDir(dir);
  const builder = basePython(explicit);
  if (!builder) {
    st.state = 'failed';
    st.message = '找不到可用的 python：请设置 CHAOXING_PYTHON 指向已装好依赖的 python。';
    return { ok: false, python: '', state: 'failed', installed: false, missing: MODULES.slice(), message: st.message };
  }
  st.state = 'installing';
  st.progress = 0;
  st.message = '正在准备 OCR 运行环境（首次约 1-3 分钟，需要联网）…';
  st.at = Date.now();
  log?.({ ev: 'pydeps-install-start', builder, dir });
  const py = venvPython();
  let baseOk = false;
  try {
    const b = await probe(builder, { timeoutMs: 60000 });
    baseOk = !!b.py;
  } catch {
    baseOk = false;
  }
  if (!baseOk) {
    st.state = 'failed';
    st.lastError = `基础 python 不可用：${builder}`;
    st.message = `OCR 依赖安装失败：${st.lastError}。请检查 python 是否可执行，或设置 CHAOXING_PYTHON。`;
    log?.({ ev: 'pydeps-install-fail', why: st.lastError });
    return { ok: false, python: '', state: 'failed', installed: false, missing: MODULES.slice(), message: st.message };
  }
  // 老 venv 可能指向已经没了的 runtime python（DSH 升级/换版本）：先探一下，坏的直接删掉重建
  if (exists(py)) {
    const alive = await runExe(py, ['-c', 'import sys; print(sys.version.split()[0])'], { timeoutMs: 30000 });
    if (alive.code !== 0) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      log?.({ ev: 'pydeps-venv-stale', dir });
    }
  }
  // venv 坏掉（DSH 升级删了 runtime python / 半装状态）就重建
  if (!exists(py)) {
    const mk = await runExe(builder, ['-m', 'venv', '--system-site-packages', dir], { env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, timeoutMs: 180000 });
    if (mk.code !== 0 || !exists(py)) {
      st.state = 'failed';
      st.lastError = (mk.stderr || mk.stdout || '').trim().slice(-400) || `venv 创建失败（${mk.code}）`;
      st.message = `OCR 依赖安装失败：无法创建 python 环境（${st.lastError.slice(0, 160)}）`;
      log?.({ ev: 'pydeps-venv-fail', why: st.lastError });
      return { ok: false, python: '', state: 'failed', installed: false, missing: MODULES.slice(), message: st.message };
    }
    log?.({ ev: 'pydeps-venv', dir });
  }
  const onLine = progressFn(onProgress, log);
  let lastErr = '';
  for (const mirror of MIRRORS) {
    st.detail = `正在从${mirror.name}源安装…`;
    log?.({ ev: 'pydeps-pip', mirror: mirror.name });
    const args = [
      '-m', 'pip', 'install',
      '--disable-pip-version-check', '--no-input', '--no-warn-script-location',
      '--timeout', '30', '--retries', '2',
    ];
    if (mirror.url) args.push('-i', mirror.url);
    args.push(...PIP_PKGS);
    const r = await runExe(py, args, { env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, timeoutMs: INSTALL_TIMEOUT, onLine });
    if (r.code === 0) {
      const info = await probe(py);
      if (info.ok) {
        st.installAt = Date.now();
        lastFailAt = 0;
        markReady(py, info);
        log?.({ ev: 'pydeps-install-ok', mirror: mirror.name, python: py, py: info.py });
        return { ok: true, python: py, state: 'ready', installed: true, missing: [], message: '' };
      }
      lastErr = `装完了但导入失败：${missingText(info)}`;
      break; // 装进去却 import 不了（通常是 VC++ 运行库/DLL 问题），换源没用
    }
    lastErr = (r.stderr || r.stdout || '').trim().split(/\r?\n/).slice(-6).join(' ').slice(-400) || `pip 退出码 ${r.code}`;
    log?.({ ev: 'pydeps-pip-fail', mirror: mirror.name, code: r.code, why: lastErr.slice(0, 200) });
  }
  st.state = 'failed';
  st.lastError = lastErr;
  st.message =
    `OCR 依赖安装失败：${lastErr.slice(0, 300)}。` +
    '章节测验的字体解码和验证码识别需要 ddddocr + rapidocr_onnxruntime：可检查网络后点面板「安装依赖」重试，' +
    '或设置环境变量 CHAOXING_PYTHON 指向已装好依赖的 python。';
  lastFailAt = Date.now();
  st.at = Date.now();
  return { ok: false, python: '', state: 'failed', installed: false, missing: MODULES.slice(), message: st.message };
}

/** 给面板/doctor 用的快照（同步，不触发探测） */
export function status() {
  return {
    state: st.state,
    python: active || st.python || '',
    base: baseCached || '',
    venv: venvPython(),
    venvExists: exists(venvPython()),
    pyVersion: st.pyVersion,
    missing: st.missing.slice(),
    message: st.message,
    detail: st.detail,
    progress: st.progress,
    lastError: st.lastError,
    installAt: st.installAt,
    at: st.at,
  };
}

/** 在线程外跑一次「装好没有」的探测并写面板状态（apply 时后台调用） */
export function warm({ explicit, log } = {}) {
  setTimeout(() => {
    check({ explicit, log }).catch(() => {});
  }, 5000).unref?.();
}

/** 判断一个报错是不是「依赖没装」而不是别的问题 */
export function isDepsError(msg) {
  return /ModuleNotFoundError|No module named|ImportError|DLL load failed|onnxruntime|ddddocr|rapidocr/i.test(String(msg || ''));
}
