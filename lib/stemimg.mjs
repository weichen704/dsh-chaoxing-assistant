import { taskPaths } from './task-cache.mjs';
// 测验题干/选项里的内嵌图片：下载 → 识别（Python）→ 把 [[CXIMG:n]] 占位符换成识别文字。
// 为什么单独一个模块：图片下载的鉴权/大小/重定向、sha 缓存、签名和合并逻辑都不该塞进 quiz.mjs，
// 而且 engine 只依赖 imgUnresolved 这一个结论。
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { runStemImages } from './python.mjs';
import { ensureDir } from './paths.mjs';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const DEFAULT_REFERER = 'https://mooc1.chaoxing.com/';
const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 15000;

export const QUIZ_IMG_MARK = /\[\[CXIMG:(\d+)\]\]/g;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function extOf(buf) {
  if (!buf || buf.length < 12) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.slice(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return '';
}

function fetchOnce(url, referer, redirects) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      reject(new Error('bad-url'));
      return;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      reject(new Error('bad-protocol'));
      return;
    }
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || undefined,
        path: u.pathname + u.search,
        family: 4,
        timeout: TIMEOUT_MS,
        headers: {
          'User-Agent': UA,
          Referer: referer || DEFAULT_REFERER,
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
      },
      (res) => {
        const code = Number(res.statusCode) || 0;
        if ([301, 302, 303, 307, 308].includes(code) && res.headers.location && redirects < 4) {
          res.resume();
          resolve(fetchOnce(new URL(res.headers.location, u).href, referer, redirects + 1));
          return;
        }
        if (code !== 200) {
          res.resume();
          reject(new Error('http-' + code));
          return;
        }
        let size = 0;
        const chunks = [];
        res.on('data', (d) => {
          size += d.length;
          if (size > MAX_BYTES) {
            req.destroy(new Error('too-large'));
            return;
          }
          chunks.push(d);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

/** 下载一张学习通图片（带 Referer；p.ananas 不带会 403）。 */
export async function downloadQuizImage(url, referer) {
  const buf = await fetchOnce(url, referer || DEFAULT_REFERER, 0);
  const ext = extOf(buf);
  if (!ext) throw new Error('not-image');
  if (buf.length < 24) throw new Error('too-small');
  return { buf, ext, sha: sha256(buf) };
}

/**
 * 把 [[CXIMG:n]] 换成识别结果；识别不了写【图片】。
 * 纯函数，给单测用；getText(im, idx) 返回该图文字（空串=未识别）。
 */
export function mergeQuizImageMarkers(text, imgs, getText) {
  const src = String(text == null ? '' : text);
  if (src.indexOf('[[CXIMG:') < 0) return src;
  const out = src.replace(QUIZ_IMG_MARK, (m, d) => {
    const idx = Number(d);
    const im = Array.isArray(imgs) ? imgs[idx] : null;
    let t = '';
    try {
      t = String((im && getText ? getText(im, idx) : '') || '');
    } catch {
      t = '';
    }
    return t || '【图片】';
  });
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

/** 图片签名：src+识别文字按排序拼接；OCR 结果变了缓存就失效。 */
export function quizImageSignature(entries) {
  const rows = (entries || [])
    .map((e) => String((e && e.src) || '') + '\t' + String((e && e.text) || ''))
    .sort();
  return crypto.createHash('sha256').update(rows.join('\n')).digest('hex');
}

async function mapLimit(items, limit, fn) {
  const arr = Array.from(items || []);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, arr.length)) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= arr.length) return;
      await fn(arr[i], i);
    }
  });
  await Promise.all(workers);
}

/**
 * 识别 items 里所有内嵌图片，并把占位符合并回 stem / opts[].text。
 * 返回 { imgTotal, imgResolved, imgUnresolved, imgSig, images }。
 * 单张图失败只标未识别，不抛异常（调用方靠 imgUnresolved 决定不交卷）。
 */
export async function resolveQuizImages(items, opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const referer = opts.referer || DEFAULT_REFERER;
  const list = Array.isArray(items) ? items : [];
  const occurrences = [];
  for (const it of list) {
    (it.imgs || []).forEach((im) => occurrences.push({ it, kind: 'stem', im }));
    for (const o of it.opts || []) (o.imgs || []).forEach((im) => occurrences.push({ it, kind: 'opt', opt: o, im }));
  }
  if (!occurrences.length) {
    return { imgTotal: 0, imgResolved: 0, imgUnresolved: 0, imgSig: quizImageSignature([]), images: [] };
  }
  const dir = ensureDir(path.join(taskPaths().stemimg, 'img'));
  const unique = new Map();
  for (const occ of occurrences) {
    const src = String((occ.im && occ.im.src) || '');
    if (!src) continue;
    if (!unique.has(src)) unique.set(src, { src, w: Number(occ.im.w) || 0, h: Number(occ.im.h) || 0 });
  }
  const all = [...unique.values()];
  await mapLimit(all, 3, async (u) => {
    try {
      const r = await downloadQuizImage(u.src, referer);
      u.sha = r.sha;
      u.ext = r.ext;
      u.file = path.join(dir, r.sha + '.' + r.ext);
      if (!fs.existsSync(u.file) || fs.statSync(u.file).size !== r.buf.length) fs.writeFileSync(u.file, r.buf);
    } catch (e) {
      u.error = String((e && e.message) || e).slice(0, 120);
    }
  });
  const jobs = all.filter((u) => u.file).map((u) => ({ sha: u.sha, path: u.file }));
  let results = {};
  if (jobs.length) {
    try {
      const r = await runStemImages(jobs, { cache: taskPaths().stemimg, python: opts.python, timeoutMs: opts.timeoutMs || 180000, log });
      results = (r && r.results) || {};
    } catch (e) {
      const msg = String((e && e.message) || e);
      log({ ev: 'quiz-img-ocr-fail', err: msg.slice(0, 200), n: jobs.length });
      for (const u of all) u.error = u.error || 'ocr:' + msg.slice(0, 100);
    }
  }
  for (const u of all) {
    const r = results[u.sha];
    u.result = r || null;
    u.text = r && r.ok ? String(r.text || '') : '';
    u.ok = !!(r && r.ok);
    if (!u.ok && !u.error) u.error = (r && r.error) || 'unrecognized';
  }
  const bySrc = new Map(all.map((u) => [u.src, u]));
  const getText = (im) => {
    const u = bySrc.get(String((im && im.src) || ''));
    return u && u.ok ? u.text : '';
  };
  for (const it of list) {
    it.stem = mergeQuizImageMarkers(it.stem, it.imgs, getText);
    for (const o of it.opts || []) o.text = mergeQuizImageMarkers(o.text, o.imgs, getText);
  }
  const resolvedOcc = occurrences.filter((occ) => {
    const u = bySrc.get(String((occ.im && occ.im.src) || ''));
    return !!(u && u.ok);
  }).length;
  const images = all.map((u) => ({
    src: u.src,
    sha: u.sha || '',
    w: u.w,
    h: u.h,
    text: u.text,
    ok: !!u.ok,
    engine: (u.result && u.result.engine) || '',
    score: u.result && Number.isFinite(Number(u.result.score)) ? Number(u.result.score) : null,
    error: u.error || '',
  }));
  const out = {
    imgTotal: occurrences.length,
    imgResolved: resolvedOcc,
    imgUnresolved: occurrences.length - resolvedOcc,
    imgSig: quizImageSignature(images),
    images,
  };
  log({
    ev: 'quiz-img',
    total: out.imgTotal,
    resolved: out.imgResolved,
    unresolved: out.imgUnresolved,
    imgs: images.slice(0, 8).map(x=>({ok:x.ok,err:x.ok?'':['complex-image','unrecognized'].includes(x.error)?x.error:'unavailable'})),
  });
  return out;
}
