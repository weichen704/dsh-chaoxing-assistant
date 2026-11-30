#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""识别学习通测验题干/选项里的内嵌图片。

背景：题目把 Ω、μ、° 等单位符号做成 <img>（p.ananas.chaoxing.com 的透明 PNG），
以前插件用 innerText 抓题干，图片直接消失，模型看到 "R = 125, C = 31.8F" 就会答错。
本脚本先把透明图合成到白底，再分两路识别：
  * 多字符（如 220、10）走 RapidOCR；
  * 单个字形用 Windows 字体渲染模板做形状匹配（OCR 会把 μ 认成 H，只能当兜底）。
识别不了的返回 ok=false，由 Node 侧把整题标成「图片未识别」并拒绝交卷。
结果按图片 sha256 缓存，同一张图只识别一次。
"""
import argparse
import hashlib
import json
import os
import sys
import tempfile
import traceback

# 常见单位/数学符号 + 拉丁字母数字；顺序不重要，模板会按字体去重。
SYMBOLS = list("Ωμ°±×÷≈≤≥≠∞παβγθλφωΔ√∑∫²³½¼¾Å·—–’“”")
LATIN = list("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")
CANDIDATES = SYMBOLS + LATIN

# (路径, ttc index)；只保留本机存在的。SimSun 覆盖最全，Arial/Times 形状最常用。
FONT_FILES = [
    (r"C:\Windows\Fonts\simsun.ttc", 0),
    (r"C:\Windows\Fonts\cambria.ttc", 0),
    (r"C:\Windows\Fonts\times.ttf", 0),
    (r"C:\Windows\Fonts\segoeui.ttf", 0),
    (r"C:\Windows\Fonts\calibri.ttf", 0),
    (r"C:\Windows\Fonts\seguisym.ttf", 0),
]
# 字形只有 10-20px 高，按小字号渲染模板才匹配得上；大字号反而因笔画细节对不上。
SIZES = (11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22)

_TEMPLATES = {}
_ENGINE = None
_FONTS = None
# 算法升级时改这个数：旧缓存里的识别结果不会再被复用
CACHE_VERSION = 3


def _fonts():
    global _FONTS
    if _FONTS is not None:
        return _FONTS
    from PIL import ImageFont
    out = []
    for path, idx in FONT_FILES:
        if not os.path.exists(path):
            continue
        for size in SIZES:
            try:
                f = ImageFont.truetype(path, size, index=idx)
            except Exception:
                continue
            out.append(f)
    _FONTS = out
    return out


def _flatten(path):
    """打开图片并把透明背景合成到白底（透明像素的 RGB 是 0，直接转灰度会全黑）。"""
    from PIL import Image
    im = Image.open(path)
    im.load()
    if im.mode == "P":
        im = im.convert("RGBA") if "transparency" in im.info else im.convert("RGB")
    if im.mode in ("RGBA", "LA"):
        bg = Image.new("RGBA", im.size, (255, 255, 255, 255))
        im = Image.alpha_composite(bg, im).convert("RGB")
    else:
        im = im.convert("RGB")
    return im


def _bbox(im, th=200):
    import numpy as np
    arr = np.array(im.convert("L"))
    mask = arr < th
    ys, xs = np.where(mask)
    if not len(xs):
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def _mask28(im, th=180):
    """裁掉白边，等比缩放到 28x28 画布中心，返回 bool 蒙版。"""
    import numpy as np
    from PIL import Image
    g = im.convert("L")
    bb = _bbox(g, th)
    if not bb:
        return None
    x0, y0, x1, y1 = bb
    if x1 - x0 < 2 or y1 - y0 < 2:
        return None
    crop = g.crop(bb)
    w, h = crop.size
    scale = min(24.0 / max(1, w), 24.0 / max(1, h))
    nw = max(1, int(round(w * scale)))
    nh = max(1, int(round(h * scale)))
    crop = crop.resize((nw, nh), Image.LANCZOS)
    canvas = Image.new("L", (28, 28), 255)
    canvas.paste(crop, ((28 - nw) // 2, (28 - nh) // 2))
    arr = np.array(canvas) < th
    return arr if arr.any() else None


def _render_mask(ch, font):
    from PIL import Image, ImageDraw
    try:
        bbox = font.getbbox(ch)
        if not bbox:
            return None
        w = max(1, bbox[2] - bbox[0])
        h = max(1, bbox[3] - bbox[1])
        size = max(12, int(getattr(font, "size", 16)) * 2)
        canvas = Image.new("L", (size, size), 255)
        d = ImageDraw.Draw(canvas)
        d.text((size / 2 - w / 2 - bbox[0], size / 2 - h / 2 - bbox[1]), ch, font=font, fill=0)
        return _mask28(canvas)
    except Exception:
        return None


def _templates():
    global _TEMPLATES
    if _TEMPLATES:
        return _TEMPLATES
    fs = _fonts()
    if not fs:
        _TEMPLATES = {}
        return _TEMPLATES
    for ch in CANDIDATES:
        masks = []
        for f in fs:
            m = _render_mask(ch, f)
            if m is not None:
                masks.append(m)
        if masks:
            _TEMPLATES[ch] = masks
    return _TEMPLATES


def _iou(a, b):
    import numpy as np
    best = 0.0
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            bb = np.roll(np.roll(b, dy, axis=0), dx, axis=1)
            inter = np.logical_and(a, bb).sum()
            union = np.logical_or(a, bb).sum()
            if union:
                v = float(inter) / float(union)
                if v > best:
                    best = v
    return best


def _match_glyph(im):
    import numpy as np
    m = _mask28(im)
    if m is None:
        return None
    tpl = _templates()
    scores = []
    for ch, masks in tpl.items():
        s = max((_iou(m, t) for t in masks), default=0.0)
        scores.append((s, ch))
    if not scores:
        return None
    scores.sort(key=lambda x: (-x[0], x[1]))
    top = scores[0]
    second = scores[1] if len(scores) > 1 else (0.0, "")
    return {
        "ch": top[1],
        "score": round(top[0], 4),
        "margin": round(top[0] - second[0], 4),
        "runner": second[1],
        "runnerScore": round(second[0], 4),
    }


def _ocr(im, cache_dir):
    """RapidOCR 识别整张图；返回 {text, score, lines}。"""
    global _ENGINE
    from PIL import Image
    import numpy as np
    if _ENGINE is None:
        from rapidocr_onnxruntime import RapidOCR
        _ENGINE = RapidOCR()
    w, h = im.size
    scale = max(4.0, 80.0 / max(1, h))
    scale = min(scale, 1600.0 / max(1, max(w, h)))
    big = im.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.LANCZOS)
    canvas = Image.new("RGB", (big.width + 40, big.height + 40), (255, 255, 255))
    canvas.paste(big, (20, 20))
    fd, tmp = tempfile.mkstemp(prefix="stemocr_", suffix=".png", dir=cache_dir or None)
    os.close(fd)
    try:
        canvas.save(tmp)
        res, _elapse = _ENGINE(tmp)
    finally:
        try:
            os.unlink(tmp)
        except OSError:
            pass
    if not res:
        return {"text": "", "score": 0.0, "lines": []}
    lines = []
    for row in res:
        try:
            box, text, score = row[0], str(row[1]), float(row[2])
        except Exception:
            continue
        if not text or not text.strip():
            continue
        ys = [p[1] for p in box]
        lines.append((min(ys), text.strip(), score))
    lines.sort(key=lambda x: (x[0], x[1]))
    text = " ".join(x[1] for x in lines).strip()
    score = min((x[2] for x in lines), default=0.0)
    return {"text": text, "score": round(score, 4), "lines": lines}


def _is_cjk(ch):
    return any("\u4e00" <= c <= "\u9fff" for c in ch)


def _decorative(im, bb):
    """细线、纯色小方块视为装饰线，不当作题干内容。"""
    w = bb[2] - bb[0]
    h = bb[3] - bb[1]
    if h <= 2 or w <= 2:
        return True
    if w >= 40 and h <= 4:
        return True
    return False


def _ocr_safe(text):
    """多字符 OCR 结果能不能直接当题干用。

    单位/数值图（220、10、kV）OCR 出来很短、没有公式符号，可信。
    公式/线路图 OCR 往往缺项——实测 132x29 的公式图识别成 "1. =311sin(314+) 6"
    （score 0.74），比看不到图更危险：模型会拿这个残缺式子算。这里一律判为
    无法识别，让 engine 跳过整卷（imgUnresolved>0），宁可不交也不交错。
    """
    t = (text or "").strip()
    if not t or len(t) > 20:
        return False
    for ch in "={}[]\\^_":
        if ch in t:
            return False
    return True


def _decide(im, ocr, glyph, w, h):
    text = (ocr.get("text") or "").strip()
    score = float(ocr.get("score") or 0.0)
    # 长条图 / 多字符：OCR 可信就用（Ω 的 OCR 只有 0.21，不会被这里收走）
    if len(text) >= 2:
        if score >= 0.60 and _ocr_safe(text):
            return {"ok": True, "text": text, "engine": "ocr", "score": score}
        if score >= 0.60 and len(text) > 20:
            return {"ok": False, "error": "complex-image"}
        if score >= 0.60 and not _ocr_safe(text):
            return {"ok": False, "error": "complex-image"}
    # 单个汉字：模板集里没有汉字，只能信高分 OCR
    if len(text) == 1 and _is_cjk(text) and score >= 0.80:
        return {"ok": True, "text": text, "engine": "ocr", "score": score}
    # 单字形模板匹配（主路径）
    if glyph and glyph["score"] >= 0.78 and glyph["margin"] >= 0.08:
        return {"ok": True, "text": glyph["ch"], "engine": "glyph", "score": glyph["score"], "margin": glyph["margin"]}
    # OCR 与模板给出同一个字符
    if glyph and len(text) == 1 and text == glyph["ch"] and score >= 0.55:
        return {"ok": True, "text": text, "engine": "both", "score": score}
    # 数字/拉丁单字符的高分 OCR（有些字体模板没覆盖）
    if len(text) == 1 and text.isalnum() and score >= 0.96 and w * h <= 80 * 80:
        return {"ok": True, "text": text, "engine": "ocr", "score": score}
    return {"ok": False, "error": "unrecognized"}


def recognize(path, cache_dir=""):
    try:
        im = _flatten(path)
        bb = _bbox(im)
        if not bb:
            return {"ok": True, "text": "", "engine": "blank", "score": 0.0, "w": im.width, "h": im.height}
        w = bb[2] - bb[0]
        h = bb[3] - bb[1]
        if _decorative(im, bb):
            return {"ok": True, "text": "", "engine": "decorative", "score": 0.0, "w": w, "h": h}
        glyph = _match_glyph(im)
        ocr = {"text": "", "score": 0.0, "lines": []}
        # 很小的图不跑 OCR：12x12 以下基本是装饰点/裁切标记
        if w >= 8 and h >= 8:
            try:
                ocr = _ocr(im, cache_dir)
            except Exception as e:
                ocr = {"text": "", "score": 0.0, "lines": [], "error": str(e)[:200]}
        out = _decide(im, ocr, glyph, w, h)
        out.update({"w": w, "h": h, "ocr": ocr, "glyph": glyph})
        return out
    except Exception as e:
        return {"ok": False, "error": str(e)[:300], "trace": traceback.format_exc()[-800:]}


def main():
    # Windows 上重定向 stdout 时默认可能是 GBK，Ω/μ 会被替换成 ?；强制按 UTF-8 字节输出。
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--jobs", required=True)
    ap.add_argument("--cache", default="")
    args = ap.parse_args()
    with open(args.jobs, "r", encoding="utf-8") as f:
        jobs = json.load(f)
    cache_dir = args.cache or ""
    if cache_dir:
        os.makedirs(cache_dir, exist_ok=True)
    results = {}
    for job in jobs:
        sha = str(job.get("sha") or "")
        path = job.get("path") or ""
        if not sha or not path or not os.path.exists(path):
            results[sha or path] = {"ok": False, "error": "file-missing"}
            continue
        cf = os.path.join(cache_dir, "v%d_%s.json" % (CACHE_VERSION, sha)) if cache_dir else ""
        if cf and os.path.exists(cf):
            try:
                with open(cf, "r", encoding="utf-8") as f:
                    results[sha] = json.load(f)
                continue
            except Exception:
                pass
        res = recognize(path, cache_dir)
        results[sha] = res
        if cf:
            try:
                with open(cf, "w", encoding="utf-8") as f:
                    json.dump(res, f, ensure_ascii=False)
            except Exception:
                pass
    payload = "RESULT " + json.dumps({"results": results}, ensure_ascii=False) + "\n"
    try:
        sys.stdout.buffer.write(payload.encode("utf-8"))
        sys.stdout.buffer.flush()
    except Exception:
        print(payload, end="")
    return 0


if __name__ == "__main__":
    sys.exit(main())
