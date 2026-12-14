#!/usr/bin/env python3
"""Standard Play Store screenshots: the raw capture inside a phone frame on a gradient, with a caption per language.

  python3 frame.py <captions.json> <store-dir> [--only-lang en-GB,id] [--preview out.png]

captions.json (paths are relative to the json file):
{
  "raw": "raw",                              # folder with the raw captures (default: "raw")
  "languages": ["en-GB", "en-US", "id"],     # default: every language used in the captions
  "colors": ["#312e81", "#110928"],          # default gradient (top, bottom), any shot can override it
  "shots": [
    { "src": "home.png",                     # one capture for every language,
      "caption": { "en-GB": "Your phone comes alive", "id": "HP jadi hidup" } },
    { "src": { "en": "settings_en.png", "id": "settings_id.png" },   # or one per language (exact, then "en"/"id" prefix, then "*")
      "caption": { "en": "8 colour styles", "id": "8 gaya warna" }, "colors": ["#be185d", "#2e1065"] }
  ],
  "feature": {                               # optional 1024x500 feature graphic per language
    "title": { "en": "Charging Animation", "id": "Animasi Charger" },
    "subtitle": { "en": "35+ animations for every charge", "id": "35+ animasi setiap charger dicolok" },
    "icon": "icon.png", "shots": [0, 1], "colors": ["#4f46e5", "#180c3c"]
  }
}
A caption keyed "en" serves en-GB and en-US; en-US gets US spelling (colour->color, ...) unless it has its own text.
Landscape captions (wider than tall) produce 1920x1080 images, portrait ones 1080x1920.
Output: <store-dir>/images/<lang>/phoneScreenshots/NN.png (old NN.png there are removed) and featureGraphic/01.png.
"""
import json, os, re, sys, glob
from PIL import Image, ImageDraw, ImageFont, ImageFilter

FONTS = '/usr/share/fonts/truetype/noto/'
US = [('colour', 'color'), ('Colour', 'Color'), ('favourite', 'favorite'), ('Favourite', 'Favorite'), ('organise', 'organize'),
      ('Organise', 'Organize'), ('optimis', 'optimiz'), ('Optimis', 'Optimiz'), ('centre', 'center'), ('Centre', 'Center'),
      ('personalis', 'personaliz'), ('Personalis', 'Personaliz'), ('customis', 'customiz'), ('Customis', 'Customiz'),
      ('memoris', 'memoriz'), ('analys', 'analyz'), ('licence', 'license'), ('travell', 'travel'), ('grey', 'gray')]


def font(w, s): return ImageFont.truetype(FONTS + f'NotoSans-{w}.ttf', s)


def rgb(c):
    if isinstance(c, (list, tuple)): return tuple(int(x) for x in c)
    c = c.lstrip('#'); return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))


def grad(w, h, c1, c2, diag=False):
    c1, c2 = rgb(c1), rgb(c2)
    col = Image.new('RGB', (1, 256)); px = col.load()
    for y in range(256): px[0, y] = tuple(int(c1[i] + (c2[i] - c1[i]) * y / 255) for i in range(3))
    if not diag: return col.resize((w, h), Image.BILINEAR)
    big = col.resize((int((w * w + h * h) ** .5) + 2,) * 2, Image.BILINEAR).rotate(-20, resample=Image.BILINEAR)
    return big.crop(((big.width - w) // 2, (big.height - h) // 2, (big.width + w) // 2, (big.height + h) // 2))


def rounded(im, r):
    m = Image.new('L', im.size, 0); ImageDraw.Draw(m).rounded_rectangle([0, 0, im.size[0] - 1, im.size[1] - 1], r, fill=255)
    o = Image.new('RGBA', im.size, (0, 0, 0, 0)); o.paste(im, (0, 0), m); return o


def device(src, max_w, max_h):
    """capture inside a dark rounded bezel, scaled to fit max_w x max_h"""
    s = src.convert('RGB')
    k = min(max_w / (s.width + 28), max_h / (s.height + 28))
    w, h = int(s.width * k), int(s.height * k)
    s = s.resize((w, h), Image.LANCZOS)
    bez = max(10, int(min(w, h) * 0.018)); r = int(min(w, h) * 0.075)
    body = rounded(Image.new('RGB', (w + 2 * bez, h + 2 * bez), (17, 17, 24)), r + bez)
    body.alpha_composite(rounded(s, r), (bez, bez))
    return body


def shadow(size, r):
    w, h = size
    sh = Image.new('RGBA', (w + 80, h + 80), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([40, 52, w + 40, h + 52], r, fill=(0, 0, 0, 120))
    return sh.filter(ImageFilter.GaussianBlur(22))


def wrap(d, text, f, maxw):
    lines, cur = [], ''
    for wd in text.split():
        t = (cur + ' ' + wd).strip()
        if d.textlength(t, font=f) <= maxw or not cur: cur = t
        else: lines.append(cur); cur = wd
    if cur: lines.append(cur)
    return lines


def pick(m, lang, what):
    if not isinstance(m, dict): return m
    for k in (lang, lang.split('-')[0], '*'):
        if k in m: return m[k]
    if lang == 'en-US' and 'en-GB' in m: return us(m['en-GB'])
    if lang == 'en-GB' and 'en-US' in m: return m['en-US']
    sys.exit(f'{what}: no text for {lang} (have {", ".join(m)})')


def us(t):
    for a, b in US: t = t.replace(a, b)
    return t


def text_for(m, lang, what):
    t = pick(m, lang, what)
    if lang == 'en-US' and isinstance(m, dict) and 'en-US' not in m: t = us(t)
    return t


def screenshot(cap, caption, c1, c2):
    land = cap.width > cap.height
    W, H = (1920, 1080) if land else (1080, 1920)
    im = grad(W, H, c1, c2).convert('RGBA'); d = ImageDraw.Draw(im)
    f = font('ExtraBold', 64 if land else 74); lh = int(f.size * 1.24)
    lines = wrap(d, caption, f, W - (360 if land else 140))
    if len(lines) > 3: sys.exit(f'caption too long (more than 3 lines): {caption!r}')
    y = 70 if land else 110
    for ln in lines:
        d.text(((W - d.textlength(ln, font=f)) / 2, y), ln, font=f, fill='white'); y += lh
    top = y + (36 if land else 50)
    ph = device(cap, W - (220 if land else 160), H - top - (50 if land else 60))
    x = (W - ph.width) // 2
    r = int(min(ph.size) * 0.09)
    im.alpha_composite(shadow(ph.size, r), (x - 40, top - 40)); im.alpha_composite(ph, (x, top))
    return im.convert('RGB')


def feature(cfg, lang, base, caps, defcolors):
    W, H = 1024, 500
    c = cfg.get('colors', defcolors)
    fg = grad(W, H, c[0], c[1], diag=True).convert('RGBA'); d = ImageDraw.Draw(fg)
    title = text_for(cfg['title'], lang, 'feature.title'); sub = text_for(cfg.get('subtitle', {'*': ''}), lang, 'feature.subtitle')
    x0, ty = 56, 150
    if cfg.get('icon'):
        ic = Image.open(os.path.join(base, cfg['icon'])).convert('RGBA').resize((96, 96), Image.LANCZOS)
        fg.alpha_composite(rounded(ic, 22), (x0, 110)); ty = 236
    ft = font('ExtraBold', 60); fs = font('SemiBold', 28)
    for ln in wrap(d, title, ft, 500): d.text((x0, ty), ln, font=ft, fill='white'); ty += 70
    for ln in wrap(d, sub, fs, 480): d.text((x0 + 2, ty + 8), ln, font=fs, fill=(230, 232, 255)); ty += 38
    picks = [caps[i] for i in cfg.get('shots', [0, 1]) if i < len(caps)][:2]
    land = picks and picks[0].width > picks[0].height
    spots = [(560, 70, 4), (700, 150, -4)] if land else [(640, 40, 6), (820, 70, -6)]
    for cap, (xx, yy, rot) in zip(picks, spots):
        p = device(cap, 420 if land else 400, 300 if land else 470).rotate(rot, resample=Image.BICUBIC, expand=True)
        fg.alpha_composite(p, (xx, yy))
    return fg.convert('RGB')


def main():
    a = sys.argv[1:]
    if len(a) < 2 or a[0] in ('-h', '--help'): sys.exit(__doc__)
    cfg_path, store = a[0], a[1]
    only = a[a.index('--only-lang') + 1].split(',') if '--only-lang' in a else None
    prev = a[a.index('--preview') + 1] if '--preview' in a else None
    cfg = json.load(open(cfg_path)); base = os.path.dirname(os.path.abspath(cfg_path))
    raw = os.path.join(base, cfg.get('raw', 'raw')); shots = cfg['shots']
    if not 2 <= len(shots) <= 8: sys.exit(f'{len(shots)} shots: Play needs 2-8 phone screenshots')
    langs = cfg.get('languages') or sorted({k for s in shots for k in s['caption']} - {'*', 'en'} | ({'en-GB', 'en-US'} if any('en' in s['caption'] for s in shots) else set()))
    if only: langs = [l for l in langs if l in only]
    defcolors = cfg.get('colors', ['#312e81', '#110928'])
    sheet = []
    for lang in langs:
        out = os.path.join(store, 'images', lang, 'phoneScreenshots'); os.makedirs(out, exist_ok=True)
        for old in glob.glob(os.path.join(out, '*.png')) + glob.glob(os.path.join(out, '*.jpg')): os.remove(old)
        caps = []
        for i, s in enumerate(shots, 1):
            src = os.path.join(raw, pick(s['src'], lang, f'shot {i} src'))
            if not os.path.exists(src): sys.exit(f'missing capture {src}')
            cap = Image.open(src); caps.append(cap)
            c = s.get('colors', defcolors)
            img = screenshot(cap, text_for(s['caption'], lang, f'shot {i} caption'), c[0], c[1])
            img.save(os.path.join(out, f'{i:02d}.png'), optimize=True)
            if lang == langs[0] or i == 1: sheet.append(img)
        print(f'  {lang}: {len(shots)} screenshots -> {out}')
        if cfg.get('feature'):
            fo = os.path.join(store, 'images', lang, 'featureGraphic'); os.makedirs(fo, exist_ok=True)
            for old in glob.glob(os.path.join(fo, '*')): os.remove(old)
            feature(cfg['feature'], lang, base, caps, defcolors).save(os.path.join(fo, '01.png'))
            print(f'  {lang}: feature graphic -> {fo}/01.png')
    if prev and sheet:
        h = 560; row = [s.resize((s.width * h // s.height, h)) for s in sheet]
        c = Image.new('RGB', (sum(r.width + 12 for r in row), h), 'white'); x = 0
        for r in row: c.paste(r, (x, 0)); x += r.width + 12
        c.save(prev); print(f'  preview -> {prev}')


if __name__ == '__main__':
    main()
