"""从 build/icon.png 生成手机版的图标和启动图。在 mobile/ 下运行：python3 tools/make-icons.py
默认只生成 iOS 的；旧安卓套壳（mobile/android）要重新生成时加参数 android。

图标原图是带圆角的 512px，四角透明。这里取圆角内侧的正方形内容，铺满底色，
作为 iOS（系统自己切圆角）和安卓自适应图标（系统自己套形状）的原图。
"""
import sys
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw

BG = (21, 21, 21, 255)  # 图标底色 #151515
SRC = Image.open(Path('../build/icon.png')).convert('RGBA')
assert SRC.size == (512, 512)

# 圆角半径约 95px，60..452 这块正方形整块都在深色区域里，四角补成底色
full = Image.new('RGBA', (512, 512), BG)
full.paste(SRC.crop((60, 60, 452, 452)), (60, 60))
full_1024 = full.resize((1024, 1024), Image.LANCZOS)

# 只留图形、不要底：石框和提示符各自是纯色，按离底色的远近还原出透明度
PROMPT_BOX = (300, 340, 745, 680)  # 提示符 >_ 所在范围，和石框不相交
def mark(frame, prompt):
    out = Image.new('RGBA', full_1024.size, (0, 0, 0, 0))
    r, _, b, _ = full_1024.split()
    alpha = lambda ch, top: ch.point(lambda v: max(0, min(255, round((v - 21) * 255 / (top - 21)))))
    region = Image.new('L', full_1024.size, 0)
    ImageDraw.Draw(region).rectangle(PROMPT_BOX, fill=255)
    out.paste(frame, (0, 0), ImageChops.multiply(alpha(r, 236), ImageChops.invert(region)))
    out.paste(prompt, (0, 0), ImageChops.multiply(alpha(b, 244), region))
    return out

LIGHT_ON_DARK = mark((236, 236, 232, 255), (147, 164, 244, 255))
DARK_ON_LIGHT = mark((24, 24, 27, 255), (147, 164, 244, 255))

# iOS 图标：默认款不能有透明；深色款底由系统铺，要透明；着色款给灰度图，颜色由系统上
assets = Path('ios/App/App/Assets.xcassets')
full_1024.convert('RGB').save(assets / 'AppIcon.appiconset/AppIcon-512@2x.png')
LIGHT_ON_DARK.save(assets / 'AppIcon.appiconset/AppIcon-dark.png')
tinted = Image.new('RGBA', full_1024.size, (0, 0, 0, 255))
tinted.alpha_composite(mark((236, 236, 236, 255), (170, 170, 170, 255)))
tinted.convert('L').save(assets / 'AppIcon.appiconset/AppIcon-tinted.png')

# iOS 启动图：只有图形，底色由 LaunchScreen 的 LaunchBackground 给。196..830 是图形外框
for name, img in {'splash': DARK_ON_LIGHT, 'splash-dark': LIGHT_ON_DARK}.items():
    for scale in (1, 2, 3):
        img.crop((193, 193, 833, 833)).resize((112 * scale,) * 2, Image.LANCZOS).save(
            assets / f'Splash.imageset/{name}@{scale}x.png')
print('ios done')
if 'android' not in sys.argv[1:]:
    sys.exit()

# 安卓：旧版方图、圆图，自适应图标前景（108dp 画布，内容在中间 66% 安全区内，铺满即可）
res = Path('android/app/src/main/res')
for density, base in {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}.items():
    d = res / f'mipmap-{density}'
    square = full_1024.resize((base, base), Image.LANCZOS)
    rounded = Image.new('RGBA', (base, base), (0, 0, 0, 0))
    mask = Image.new('L', (base, base), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, base - 1, base - 1), radius=round(base * 0.18), fill=255)
    rounded.paste(square, (0, 0), mask)
    rounded.save(d / 'ic_launcher.png')
    circle = Image.new('RGBA', (base, base), (0, 0, 0, 0))
    cmask = Image.new('L', (base, base), 0)
    ImageDraw.Draw(cmask).ellipse((0, 0, base - 1, base - 1), fill=255)
    circle.paste(square, (0, 0), cmask)
    circle.save(d / 'ic_launcher_round.png')
    fg = round(base * 108 / 48)
    full_1024.resize((fg, fg), Image.LANCZOS).save(d / 'ic_launcher_foreground.png')

# 启动图：底色铺满，中间放带圆角的原图标
def splash(w, h):
    img = Image.new('RGB', (w, h), BG[:3])
    s = round(min(w, h) * 0.22)
    icon = SRC.resize((s, s), Image.LANCZOS)
    img.paste(icon, ((w - s) // 2, (h - s) // 2), icon)
    return img

for p in sorted(res.glob('drawable*/splash.png')):
    w, h = Image.open(p).size
    splash(w, h).save(p)
print('android done')
