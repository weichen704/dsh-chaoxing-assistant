// 人工验证（人脸/活体/实人认证）识别：命中即硬停，绝不尝试绕过、绝不自动点击。
// 借鉴 dsh-cx-learn：把「人机验证」从普通弹窗里区分出来，误报要少、命中要狠。
import { truncate } from './util.mjs';

// 明确是「要求本人做动作」的 UI 文案，出现在课程正文里的概率极低
const STRONG = [
  /请正对摄像头/,
  /请(?:先|立即)?(?:完成|进行|通过|配合)(?:本人|身份|人工|实名|人脸|活体|人机)(?:验证|核验|认证|检测|识别)/,
  /请(?:先)?完成(?:安全验证|身份核验|本人验证|人机验证)/,
  /请(?:按住|拖动)滑块.{0,12}(验证|拼图)/,
  /请输入(?:手机)?短信验证码/,
  /请完成人脸识别/,
  /请?进行人脸识别/,
  /开始人脸识别/,
  /人脸识别失败/,
  /活体检测失败/,
  /请?进行活体检测/,
  /实人认证/,
  /人脸核验/,
  /刷脸验证/,
  /请勿遮挡(面部|脸部|摄像头)/,
  /请?(眨眼|张嘴|摇头|点头).{0,12}(验证|识别)/,
  /人脸识别(中|进行中|已开启)/,
];
const FACE = /(人脸|面部|刷脸|活体)/;
// 只认"验证/采集"语境，避免「第 1 章 人脸识别概述」这类目录标题误停
const VERIFY_CTX = /(验证|核验|认证|检测|采集|摄像头|面部|刷脸|正对|眨眼|张嘴)/;
// 课程正文里常出现「人脸识别技术」这类词，必须带上动作/祈使语境才算
const BODY_STRONG = /(请|需|须|立即|重新)?(完成|进行|开始|通过)?(人脸|面部|刷脸)(识别|验证|核验|认证)/;
// iframe 里可能是课程视频或视频弹题（选项常含「面部表情」），仅凭 FACE+VERIFY_CTX 共现会误判。
// 只有出现「正对摄像头 / 完成人脸识别 / 识别中请保持 / 失败请重试」这类动作文案，才算人工验证。
const FRAME_ACTION = /(请|需要|需|须|立即|重新)[^。！？]{0,6}(正对|看向|面向|对准)[^。！？]{0,6}(摄像头|镜头|人脸|屏幕)|(请|需要|需|须|立即|重新|开始|进行)[^。！？]{0,8}(完成|进行|开始|通过)[^。！？]{0,8}(人脸|面部|刷脸|活体|实人)(识别|验证|核验|认证|检测)|(人脸|面部|刷脸|活体|实人)(识别|验证|核验|认证|检测)[^。！？]{0,6}(中|进行中)[^。！？]{0,6}(请|保持|不要|正对|看向)|(识别|验证|核验|认证|检测)(失败|未通过|超时)[^。！？]{0,12}(请|重试|重新|继续|再次)|请勿遮挡|光线充足|保持不动|不要遮挡/;

/** 单个文本片段是否属于人工验证提示。where: body|dialog|button|frame */
export function detectHumanVerificationText(text, { where = 'body', url = '' } = {}) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!s) return { hit: false };
  if ((where==='button'||where==='dialog') && /(?:身份|本人|人工|人机|实名)(?:验证|核验|认证)|滑块验证|短信验证码/.test(s))
    return {hit:true,label:'需要本人验证',where,url};
  for (const re of STRONG) {
    if (where !== 'body' || s.length <= 240) {
      const m = s.match(re);
      if (m) return { hit: true, label: m[0], where, url };
    }
  }
  if (FACE.test(s) && VERIFY_CTX.test(s)) {
    if (where === 'dialog' || where === 'button') {
      return { hit: true, label: '人脸/活体验证', where, url };
    }
    if (where === 'frame' && s.length <= 240 && FRAME_ACTION.test(s)) {
      return { hit: true, label: '人脸/活体验证', where, url };
    }
    if (where === 'body' && s.length <= 240 && /face|verify|realname|shiming|renzheng/i.test(url)) {
      return { hit: true, label: '人脸/活体验证', where, url };
    }
  }
  if (where === 'body' && s.length <= 600 && BODY_STRONG.test(s) && /face|verify|realname|shiming|renzheng/i.test(url)) {
    return { hit: true, label: '人脸核验页', where, url };
  }
  return { hit: false };
}

/** 把页面探针结果分类（纯函数，便于单测）。raw: {url, dialogs, buttons, frames, body} */
export function classifyHumanScan(raw) {
  if (!raw) return { hit: false };
  const url = String(raw.url || '');
  if(raw.challenge===true||/\/antispider(?:ShowVerify)?(?:[/?#.]|$)/i.test(url))
    return {hit:true,label:'网页验证需本人处理',where:'page',url}
  const dialogs = Array.isArray(raw.dialogs) ? raw.dialogs : [];
  const buttons = Array.isArray(raw.buttons) ? raw.buttons : [];
  const frames = Array.isArray(raw.frames) ? raw.frames : [];
  const body = String(raw.body || '');
  for (const t of dialogs) {
    const r = detectHumanVerificationText(t, { where: 'dialog', url });
    if (r.hit) return r;
  }
  for (const t of frames) {
    const r = detectHumanVerificationText(t, { where: 'frame', url });
    if (r.hit) return r;
  }
  for (const t of buttons) {
    const r = detectHumanVerificationText(t, { where: 'button', url });
    if (r.hit) return r;
  }
  return detectHumanVerificationText(body, { where: 'body', url });
}

// 页面探针：只收集文本，不做判断（判断放在 Node 侧纯函数里，方便回归测试）。
export const HUMAN_SCAN_EXPR = `(function () {
  function txt(el) {
    try { return String((el && (el.innerText || el.textContent)) || '').replace(/\\s+/g, ' ').trim(); } catch (e) { return ''; }
  }
  function visible(el) {
    if (!(el && (el.offsetParent || el.getClientRects().length))) return false;
    var css = el.ownerDocument.defaultView.getComputedStyle(el);
    return css.visibility!=='hidden' && css.display!=='none' && css.opacity!=='0';
  }
  function excerpt(t,limit) {
    var match=t.search(/请(?:先|立即)?(?:完成|进行|通过|配合|正对)|请(?:按住|拖动)滑块|短信验证码|滑块验证|身份核验|人工验证|人脸核验|人机验证|活体检测失败|人脸识别失败|刷脸验证/);
    return t.slice(Math.max(0,match-40),Math.max(0,match-40)+limit);
  }
  var dialogs = [];
  var challenge = false;
  var buttons = [];
  var frames = [];
  var dsels = ['#workpop', '#confirmSubWin', '.mask', '.popup', '.dialog', '.modal', '[role=dialog]', '[role=alertdialog]', '[aria-modal=true]', '.layui-layer', '.aui_state_focus',
    '.colorbox', '.face-box', '.faceDetect', '#faceDiv', '.verify-box', '.captcha-box'];
  for (var s = 0; s < dsels.length; s++) {
    var els = [];
    try { els = document.querySelectorAll(dsels[s]); } catch (e) { els = []; }
    for (var i = 0; i < els.length; i++) {
      var t = txt(els[i]);
      if (t && visible(els[i]) && /(人脸|面部|脸部|刷脸|活体|认证|验证|核验|摄像头|滑块|短信验证码|识别失败|实人认证)/.test(t)) dialogs.push(excerpt(t,380));
    }
  }
  var bs = [];
  try { bs = document.querySelectorAll('a,button,[role=button],input[type=button],span.btn'); } catch (e) { bs = []; }
  for (var b = 0; b < bs.length && buttons.length < 40; b++) {
    var bt = txt(bs[b]) || String((bs[b] && bs[b].value) || '');
    if (bt && bt.length <= 16 && visible(bs[b])) buttons.push(bt.trim());
  }
  var visited = 0;
  function walk(d, depth) {
    if (!d || depth > 10 || visited++ >= 192) return;
    try {
      var gates=d.querySelectorAll('#workVerifyImg, #ucode, img[src*="processVerifyPng"]');
      for(var gate of gates)if(visible(gate))challenge=true;
      var fs = d.querySelectorAll('iframe');
      for (var f = 0; f < fs.length && visited < 192; f++) {
        try {
          if (!visible(fs[f])) continue;
          var inner = fs[f].contentDocument;
          if (!inner || !inner.body) continue;
          var ft = txt(inner.body);
          if (/(人脸|面部|脸部|刷脸|活体|认证|验证|核验|摄像头|滑块|短信验证码)/.test(ft)) frames.push(excerpt(ft,420));
          var boxes = inner.querySelectorAll(dsels.join(','));
          for (var j = 0; j < boxes.length; j++) if (visible(boxes[j])){
            var boxText=txt(boxes[j]);
            if(/(人脸|面部|脸部|刷脸|活体|认证|验证|核验|摄像头|滑块|短信验证码|识别失败|实人认证)/.test(boxText))dialogs.push(excerpt(boxText,380));
          }
          walk(inner, depth + 1);
        } catch (e) {}
      }
    } catch (e) {}
  }
  walk(document, 0);
  var body = '';
  try {
    var bodyText = txt(document.body);
    body = bodyText.slice(0, 1200);
    var request = bodyText.match(/请(?:输入(?:手机)?短信验证码|(?:按住|拖动)滑块.{0,12}(?:验证|拼图)|(?:先|立即)?(?:完成|进行|通过|配合)(?:本人|身份|人工|实名|人脸|活体|人机)(?:验证|核验|认证|检测|识别))/);
    if (request) frames.push(request[0]);
  } catch (e) { body = ''; }
  return { url: String(location.href || ''), challenge:challenge, dialogs: dialogs, buttons: buttons, frames: frames, body: body };
})()`;

/** 扫当前页（含同源 iframe）是否出现人工验证。 */
export async function scanHumanVerification(page) {
  const raw = await page.evaluate(HUMAN_SCAN_EXPR).catch(() => null);
  if (!raw || typeof raw !== 'object') return {hit:false, unavailable:true};
  const r = classifyHumanScan(raw);
  if (r.hit) r.url = truncate(r.url || '', 140);
  return r;
}

/** 目录发现及独立工具使用相同保护。检测异常时也停止写入。 */
export async function requireInteractivePage(page) {
  const result = await scanHumanVerification(page);
  if (!result.hit && !result.unavailable) return;
  const reason = result.hit ? 'HUMAN_VERIFICATION' : 'PAGE_UNVERIFIED';
  const msg = result.hit ? '检测到人工验证，请在原网页完成后手动继续。' : '无法核实网页状态，请检查页面后手动继续。';
  throw Object.assign(new Error(msg), {cxStop:reason});
}
