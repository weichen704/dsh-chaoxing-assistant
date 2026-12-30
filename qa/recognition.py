"""Offline synthetic symbol and trace fixtures. Requires Pillow and NumPy, no OCR models."""
import os
import sys
import tempfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'python'))
import stemimg as s
from PIL import Image, ImageDraw, ImageFont

def offline(*args):
    return {'text': '', 'score': 0, 'lines': []}

s._ocr = offline
with tempfile.TemporaryDirectory(prefix='cx-symbols-') as tmp:
    path = os.path.join(tmp, 'test.png')
    for text in ['Ω', 'μ', 'φ', 'ω', '≤', '±', 'Δ', 'Φ', '√', '∂', 'θ', '∫', '∞', 'μF', 'kΩ', '220Ω']:
        im = Image.new('RGBA', (140, 42), (0, 0, 0, 0))
        draw = ImageDraw.Draw(im)
        for i, value in enumerate(text):
            draw.text((i*24+3, 4), value, font=ImageFont.truetype('C:/Windows/Fonts/times.ttf', 20), fill='black')
        im.save(path)
        r = s.recognize(path)
        assert r.get('ok') and r['text'] == text, (text, r)
    print('PASS 13 single glyphs and 3 spaced units on transparent backgrounds, offline Times New Roman')
    for width in [1, 2, 4]:
        im = Image.new('RGB', (240, 140), 'white')
        d = ImageDraw.Draw(im)
        d.line([(83, 25), (12, 25), (12, 115), (225, 115), (225, 25), (150, 25)], fill='black', width=width)
        d.rectangle((83, 16, 150, 34), outline='black', width=width)
        d.text((110, 44), 'R', fill='black')
        im.save(path)
        r = s.recognize(path)
        assert not r['ok'] and r['error']=='line-diagram' and r['geometry']['junctions']>=4, r
        print('PASS line diagram remains unresolved, width', width, r['geometry'])
    for text in ['1. =311sin(314+) 6','R1=3','i(t)','x^2','R1']:
        assert not s._ocr_safe(text)
    for text in ['2.2kΩ', '31.8μF', '220', 'kV']:
        assert s._ocr_safe(text)
    print('PASS formula fragments rejected and complete unit grammar retained')


    def render(topology, defect=''):
        image = Image.new('RGB', (310, 166), 'white')
        draw = ImageDraw.Draw(image)
        if topology == 'series':
            boxes = [(68,80), (229,80)]
            wires = [(10,80,43,80),(93,80,204,80),(254,80,299,80)]
        else:
            boxes = [(150,48), (150,134)]
            wires = [(10,91,47,91),(250,91,299,91),(47,48,47,134),(250,48,250,134)]
            for _,y in boxes:
                wires += [(47,y,125,y),(175,y,250,y)]
        for wire in wires:
            draw.line(wire, fill='black')
        font = ImageFont.truetype('C:/Windows/Fonts/cambria.ttc',18)
        for i, (x,y) in enumerate(boxes):
            draw.rectangle((x-25,y-10,x+25,y+10), outline='black')
            if defect=='missing-label' and i==1:
                continue
            draw.text((x-12,y-37),'R',font=font,fill='black')
            draw.text((x+3,y-37),str(1 if defect=='duplicate' else i+1),font=font,fill='black')
        if defect=='gap':
            draw.line((102,80,115,80),fill='white')
        if defect=='crossing':
            draw.line((161,42,161,112),fill='black')
        if defect=='unreadable':
            draw.ellipse((122,111,135,124),outline='black')
        if defect=='colour':
            draw.line((150,80,172,80),fill='red')
        image.save(path)
        return s.recognize(path)
    for kind, expected in [('series',3),('parallel',2)]:
        item=render(kind)
        assert item.get('ok') and item.get('engine')=='resistor-network', (kind,item)
        assert item['geometry']=={'resistors':2,'nodes':expected,'ports':2}
        assert 'R1 连接 N1 和 N2' in item['text']
        assert ('R2 连接 N2 和 N3' if expected==3 else 'R2 连接 N1 和 N2') in item['text']
        print('PASS interpreted',kind,'resistor network',item['geometry'])
    for problem in ['duplicate','missing-label','gap','crossing','unreadable','colour']:
        item=render('series',problem)
        assert not item.get('ok'), (problem,item)
    print('PASS six invalid/ambiguous drawings held for review')

    import subprocess
    render('parallel')
    valid = Path(tmp) / 'good.png'
    valid.write_bytes(Path(path).read_bytes())
    render('series', 'crossing')
    env = dict(os.environ, CHAOXING_PYDEPS_AUTO='0', CHAOXING_DATA_DIR=os.path.join(tmp, 'case'),
               CHAOXING_WORKDIR=os.path.join(tmp, 'task'), PYTHONDONTWRITEBYTECODE='1')
    subprocess.run(['node', str(Path(__file__).with_name('circuit-bridge.mjs')), str(valid), path, sys.executable], check=True, env=env)
