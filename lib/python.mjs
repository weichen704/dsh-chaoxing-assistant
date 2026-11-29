// 调用捆绑 Python 做 OCR（验证码 / 反爬字体映射），纯本地、无网络。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { captchaScript, fontmapScript } from './paths.mjs';

let cachedPython = '';
let scanAt = 0;

function exists(p) {
  try {
    return !!p && fs.existsSync(p);
  } catch {
    return false;
  }
}

/** 找可用 python：环境变量 > 用户 .dsh 运行时的捆绑 python > PATH */
export function pythonPath(explicit) {
  for (const p of [explicit, process.env.CHAOXING_PYTHON, cachedPython]) {
    if (exists(p)) return p;
  }
  // 只缓存「真实存在」的绝对路径；PATH 里的裸名字不算命中。
  // 刚扫过仍没找到时短期直接返回 PATH 兜底，避免每次 OCR 都 readdir 一遍运行时目录。
  if (scanAt && Date.now() - scanAt < 60000) return 'python';
  scanAt = Date.now();
  const home = os.homedir();
  const runtimes = path.join(home, '.dsh', 'dsh-runtimes');
  try {
    for (const dir of fs.readdirSync(runtimes)) {
      for (const rel of [
        ['dependencies', 'python', 'python.exe'],
        ['dependencies', 'python', 'bin', 'python3'],
        ['python', 'python.exe'],
      ]) {
        const p = path.join(runtimes, dir, ...rel);
        if (exists(p)) {
          cachedPython = p;
          return p;
        }
      }
    }
  } catch {
    /* ignore */
  }
  return 'python';
}

export function runPython(script, args, { timeoutMs = 300000, python } = {}) {
  const exe = pythonPath(python);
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

/** 识别 4 位验证码图片 → { text, engine } */
export async function ocrCaptcha(imagePath, opts = {}) {
  const r = await runPython(captchaScript, ['--image', imagePath], { timeoutMs: opts.timeoutMs || 30000, python: opts.python });
  const json = lastJsonLine(r.stdout);
  if (!json || !json.text) {
    throw new Error(`验证码识别失败（code=${r.code}）：${(r.stderr || r.stdout || '').slice(-300)}`);
  }
  return { text: String(json.text).trim(), engine: json.engine || 'ddddocr', raw: r.stdout.slice(-300) };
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
export async function buildFontMap(ttfPath, outJson, chars, opts = {}) {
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

/** 用映射表解码一串乱码文字 */
export function decodeText(text, map) {
  if (!text || !map) return String(text || '');
  let out = '';
  for (const ch of String(text)) out += Object.prototype.hasOwnProperty.call(map, ch) ? map[ch] : ch;
  return out;
}
