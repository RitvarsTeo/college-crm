"""Ask Intake Agent: the cadet's 7 single poses -> WebP files the app serves from src/assets.

Each pose is trimmed to its own pixels, scaled by ONE factor (the tallest standing pose sets it), and placed on one
canvas of the same size with the feet on the same bottom line, centred (the lying pose: same scale and floor, own width). So swapping a pose never makes him jump or
change size. Exports 1x and 2x, a head-and-shoulders peek cut from idle, and checks the budget.

Run: python tools/cadet_export.py <folder with idle.png point.png sleep.png talk.png think.png walk.png wave.png>
"""
import sys
from pathlib import Path
from PIL import Image

POSES = ['idle', 'point', 'sleep', 'talk', 'think', 'walk', 'wave']
HEIGHT = 160            # the walking cadet on the page, in CSS pixels
SLEEP_HEIGHT = 96       # the asleep-for-today tab
PEEK_HEIGHT = 72        # the phone peek and the chat header
BUDGET = 400 * 1024     # every cadet file together
VERSION = 'v2'
OUT = Path(__file__).resolve().parent.parent / 'src' / 'assets'


def trim(im):
    box = im.getchannel('A').point(lambda a: 255 if a > 8 else 0).getbbox()
    return im.crop(box)


def on_canvas(figs, scale, canvas_w, canvas_h):
    out = {}
    for name, im in figs.items():
        w, h = max(1, round(im.width * scale)), max(1, round(im.height * scale))
        small = im.resize((w, h), Image.LANCZOS)
        c = Image.new('RGBA', (canvas_w, canvas_h), (0, 0, 0, 0))
        c.alpha_composite(small, ((canvas_w - w) // 2, canvas_h - h))   # feet on the bottom line
        out[name] = c
    return out


def save(im, name):
    p = OUT / name
    im.save(p, 'WEBP', quality=82, method=6, exact=False)
    return p.stat().st_size


def main(src):
    src = Path(src)
    figs = {n: trim(Image.open(src / f'{n}.png').convert('RGBA')) for n in POSES}
    tallest = max(im.height for n, im in figs.items() if n != 'sleep')
    standing = {n: im for n, im in figs.items() if n != 'sleep'}
    widest = max(im.width for im in standing.values())
    sizes = {}
    for mult in (1, 2):
        h = HEIGHT * mult
        scale = h / tallest
        canvas_w = -(-round(widest * scale) // 2) * 2
        # the standing poses share one canvas; the lying pose keeps the same scale and floor line on its own, wider canvas
        for n, im in on_canvas(standing, scale, canvas_w, h).items():
            sizes[f'cadet-{n}-{h}.{VERSION}.webp'] = save(im, f'cadet-{n}-{h}.{VERSION}.webp')
        sw = -(-round(figs['sleep'].width * scale) // 2) * 2
        sizes[f'cadet-sleep-{h}.{VERSION}.webp'] = save(on_canvas({'sleep': figs['sleep']}, scale, sw, h)['sleep'], f'cadet-sleep-{h}.{VERSION}.webp')
        # asleep for today: the lying pose alone, its own small canvas
        sh = SLEEP_HEIGHT * mult
        sl = figs['sleep']
        s2 = sl.resize((round(sl.width * sh / sl.height), sh), Image.LANCZOS)
        sizes[f'cadet-nap-{sh}.{VERSION}.webp'] = save(s2, f'cadet-nap-{sh}.{VERSION}.webp')
        # the peek: head and shoulders from idle (the top 30 % of the figure), square
        idle = figs['idle']
        top = idle.crop((0, 0, idle.width, round(idle.height * 0.30)))
        side = max(top.width, top.height)
        sq = Image.new('RGBA', (side, side), (0, 0, 0, 0))
        sq.alpha_composite(top, ((side - top.width) // 2, side - top.height))
        ph = PEEK_HEIGHT * mult
        sizes[f'cadet-peek-{ph}.{VERSION}.webp'] = save(sq.resize((ph, ph), Image.LANCZOS), f'cadet-peek-{ph}.{VERSION}.webp')
    total = sum(sizes.values())
    for k, v in sorted(sizes.items()):
        print(f'{k:32} {v/1024:6.1f} KB')
    print(f'{len(sizes)} files, {total/1024:.1f} KB (budget {BUDGET//1024} KB)')
    if total > BUDGET:
        sys.exit('OVER BUDGET')


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent.parent / '_pictures' / 'ask_intake_2026-12-22' / 'sprites')
