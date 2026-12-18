import { taskPaths } from './task-cache.mjs';
// 调用 Python 做 OCR（验证码 / 反爬字体映射）。
// 解释器顺序：显式配置 > CHAOXING_PYTHON > 已装好 OCR 依赖的插件 venv > DSH runtime python > PATH。
// 依赖（ddddocr / rapidocr_onnxruntime）由 pydeps.mjs 在首次需要时自动安装，见那个文件。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { captchaScript, fontmapScript, stemimgScript } from './paths.mjs';
import { activePython, basePython, ensure, isDepsError, status as pydepsStatus } from './pydeps.mjs';

function exists(p) {
  try {
    return !!p && fs.existsSync(p);
  } catch {
    return false;
  }
}

/** 找可用 python：显式 > 环境变量 > 已就绪的 venv > DSH runtime python > PATH */
export function pythonPath(explicit) {
  for (const p of [explicit, process.env.CHAOXING_PYTHON, activePython(), basePython(explicit)]) {
    if (exists(p)) return p;
  }
  return 'python';
}

/** 依赖缺失时抛出的错误：带上可执行的下一步，别让用户只看到 ModuleNotFoundError */
function depsError(dep, cause) {
  const msg =
    (dep && dep.message) ||
    `OCR 依赖未就绪（${String((cause && cause.message) || cause || '').slice(0, 200)}）`;
  const e = new Error(msg);
  e.deps = dep || null;
  e.code = 'CHAOXING_OCR_DEPS';
  return e;
}

/** 先跑；碰到「依赖没装」再装上重跑一次。装不上就把可读原因抛出去。 */
async function runWithDeps(run, opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : null;
  // 已知缺失/上次装失败：先补装，省得先抛一次 ModuleNotFoundError
  const pre = pydepsStatus();
  if (pre.state === 'missing' || pre.state === 'failed') {
    log?.({ ev: 'ocr-deps-install', why: '首次需要字体解码/验证码识别，正在自动安装识别依赖（约 150MB，只装一次）' });
    const d = await ensure({ explicit: opts.python, log });
    if (!d.ok) throw depsError(d);
    log?.({ ev: 'ocr-deps-ready', python: d.python, ms: d.ms });
  }
  try {
    return await run();
  } catch (e) {
    if (!isDepsError(e.message)) throw e;
    log?.({ ev: 'ocr-deps-missing', err: String(e.message || '').slice(0, 200) });
    log?.({ ev: 'ocr-deps-install', why: '缺少识别依赖，正在自动安装（约 150MB，只装一次），稍等' });
    const d = await ensure({ explicit: opts.python, force: true, log });
    if (!d.ok) throw depsError(d, e);
    log?.({ ev: 'ocr-deps-ready', python: d.python, ms: d.ms });
    return run();
  }
}

export function runPython(script, args, { timeoutMs = 300000, python } = {}) {
  const exe = activePython() || pythonPath(python);
  if (!exe) return Promise.reject(new Error('找不到可用的 python，请设置环境变量 CHAOXING_PYTHON'));
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [script, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      reject(new Error(`python 脚本超时（${timeoutMs}ms）：${path.basename(script)}`));
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8').slice(-4000),
      });
    });
  });
}

function lastJsonLine(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const idx = line.indexOf('{');
    if (idx < 0) continue;
    try {
      return JSON.parse(line.slice(idx));
    } catch {
      /* try next */
    }
  }
  return null;
}

/** 识别 4 位验证码图片 → { text, engine }（依赖缺失时自动装一次再重试） */
export async function ocrCaptcha(imagePath, opts = {}) {
  return runWithDeps(async () => {
    const r = await runPython(captchaScript, ['--image', imagePath], { timeoutMs: opts.timeoutMs || 30000, python: opts.python, log: opts.log });
    const json = lastJsonLine(r.stdout);
    if (!json || !json.text) {
      throw new Error(`验证码识别失败（code=${r.code}）：${(r.stderr || r.stdout || '').slice(-300)}`);
    }
    return { text: String(json.text).trim(), engine: json.engine || 'ddddocr', raw: r.stdout.slice(-300) };
  }, opts);
}

/** 从 stdout 里找最后一行可解析的 JSON 对象（fontmap.py --json-stdout 把映射表打成一行） */
function parseMapJson(text) {
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.startsWith('{') || !l.endsWith('}')) continue;
    try {
      const o = JSON.parse(l);
      // 只认真正的映射表（值必须是单个字）。--out 模式会把 RESULT {need,mapped,out}
      // 打到 stdout，旧逻辑会把它误当成映射表。
      if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
      const keys = Object.keys(o);
      if (keys.length && keys.every((k) => typeof o[k] === 'string' && o[k].length === 1)) return o;
    } catch {
      /* 不是这一行 */
    }
  }
  return null;
}

/** 从 fontmap.py 的 RESULT 行解析 {need,mapped,out}（json-stdout 模式下在 stderr） */
function parseMapResult(text) {
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.startsWith('RESULT ')) continue;
    try {
      const o = JSON.parse(l.slice(7).trim());
      if (o && typeof o === 'object' && !Array.isArray(o)) return o;
    } catch {
      /* 不是这一行 */
    }
  }
  return null;
}

function mapStats(map, result) {
  const mapped = Object.keys(map || {}).length;
  const need = result && Number(result.need) > 0 ? Number(result.need) : mapped;
  return { need, mapped };
}

/**
 * 建立字体映射：ttf → { 乱码字: 真字 }。
 * outJson 已存在且字符覆盖时直接复用。
 */
async function buildFontMapOnce(ttfPath, outJson, chars, opts = {}) {
  if (exists(outJson)) {
    try {
      const cached = JSON.parse(fs.readFileSync(outJson, 'utf8'));
      const need = Array.from(String(chars || '')).filter((c) => c && !(c in cached));
      if (!chars || need.length === 0) return { map: cached, cached: true, ...mapStats(cached) };
    } catch {
      /* 缓存坏了就重建 */
    }
  }
  // 让 python 把映射表打到 stdout、Node 负责落盘：python 子进程可能没有数据目录写权限
  // （2026-11 的 [Errno 13] Permission denied 就是它），而 Node 刚把同一目录下的 .ttf 写成功。
  // fontmap.py 原生支持 --json-stdout；只有老版本不认这个参数时才退回 --out（兼容旧安装）。
  const mkArgs = (mode) => {
    const a = ['--ttf', ttfPath];
    if (mode === 'stdout') a.push('--json-stdout');
    else a.push('--out', outJson);
    if (chars && String(chars).trim()) a.push('--chars', String(chars));
    return a;
  };
  let r = await runPython(fontmapScript, mkArgs('stdout'), { timeoutMs: opts.timeoutMs || 300000, python: opts.python });
  if (r.code !== 0 && /缺少 --out|unknown|unrecognized|未知参数|no such option|invalid option/i.test(`${r.stderr || ''}\n${r.stdout || ''}`)) {
    r = await runPython(fontmapScript, mkArgs('out'), { timeoutMs: opts.timeoutMs || 300000, python: opts.python });
  }
  if (r.code !== 0) {
    throw new Error(`字体映射失败（code=${r.code}）：${(r.stderr || r.stdout).slice(-400)}`);
  }
  const map = parseMapJson(r.stdout);
  const result = parseMapResult(r.stderr) || parseMapResult(r.stdout);
  if (!map || !Object.keys(map).length) {
    // 老脚本/参数不兼容时可能仍然写了 --out 文件，沿用文件；否则就是真的没解析出来。
    if (exists(outJson)) {
      try {
        const fromFile = JSON.parse(fs.readFileSync(outJson, 'utf8'));
        if (fromFile && typeof fromFile === 'object') return { map: fromFile, cached: false, ...mapStats(fromFile, result), stdout: r.stdout.slice(-200), via: 'file' };
      } catch {
        /* ignore */
      }
    }
    throw new Error(`字体映射结果读不出来：stdout 里没有 JSON（code=${r.code}）`);
  }
  try {
    fs.writeFileSync(outJson, JSON.stringify(map) + '\n', 'utf8');
  } catch (e) {
    // 缓存写不进去不影响本次解码（Node 已经拿到映射）；下次重新 OCR 即可，不能因此把整卷判失败。
    return { map, cached: false, ...mapStats(map, result), stdout: r.stdout.slice(-200), writeError: String((e && e.message) || e) };
  }
  return { map, cached: false, ...mapStats(map, result), stdout: r.stdout.slice(-200) };
}

/**
 * 批量识别测验题干/选项里的图片（stemimg.py）。
 * jobs: [{ sha, path }]；返回 { results: { sha: { ok, text, engine, score, ... } } }。
 * 图片下载与占位符合并在 lib/stemimg.mjs，这里只负责进程调用与依赖兜底。
 */
export async function runStemImages(jobs, opts = {}) {
  const list = (Array.isArray(jobs) ? jobs : []).filter((j) => j && j.sha && j.path);
  if (!list.length) return { results: {} };
  return runWithDeps(async () => {
    const file = path.join(taskPaths().tmp, `stemimg-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.json`);
    try {
      fs.writeFileSync(file, JSON.stringify(list), 'utf8');
      const r = await runPython(stemimgScript, ['--jobs', file, '--cache', taskPaths().stemimg], {
        timeoutMs: opts.timeoutMs || 180000,
        python: opts.python,
      });
      const json = lastJsonLine(r.stdout);
      if (!json || !json.results) {
        throw new Error(`题干图片识别失败（code=${r.code}）：${(r.stderr || r.stdout || '').slice(-300)}`);
      }
      return { results: json.results, code: r.code };
    } finally {
      try {
        fs.unlinkSync(file);
      } catch {
        /* ignore */
      }
    }
  }, opts);
}

/** 建字体映射（依赖缺失时自动装一次再重试） */
export async function buildFontMap(ttfPath, outJson, chars, opts = {}) {
  return runWithDeps(() => buildFontMapOnce(ttfPath, outJson, chars, opts), opts);
}

/** 用映射表解码一串乱码文字 */
export function decodeText(text, map) {
  if (!text || !map) return String(text || '');
  let out = '';
  for (const ch of String(text)) out += Object.prototype.hasOwnProperty.call(map, ch) ? map[ch] : ch;
  return out;
}
