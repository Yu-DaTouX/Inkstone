"""从 build/icon.png 生成手机版的图标和启动图。在 mobile/ 下运行：python3 tools/make-icons.py

图标原图是带圆角的 512px，四角透明。这里取圆角内侧的正方形内容，铺满底色，
作为 iOS（系统自己切圆角）和安卓自适应图标（系统自己套形状）的原图。
"""
from pathlib import Path
from PIL import Image, ImageDraw

BG = (21, 21, 21, 255)  # 图标底色 #151515
SRC = Image.open(Path('../build/icon.png')).convert('RGBA')
assert SRC.size == (512, 512)

# 圆角半径约 95px，60..452 这块正方形整块都在深色区域里，四角补成底色
full = Image.new('RGBA', (512, 512), BG)
full.paste(SRC.crop((60, 60, 452, 452)), (60, 60))
full_1024 = full.resize((1024, 1024), Image.LANCZOS)

# iOS：1024 方图，不能有透明
full_1024.convert('RGB').save('ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png')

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
for p in sorted(Path('ios/App/App/Assets.xcassets/Splash.imageset').glob('*.png')):
    splash(2732, 2732).save(p)
print('done')
