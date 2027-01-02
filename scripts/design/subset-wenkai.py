"""把霞鹜文楷的完整 woff2 精简成随包的两份字体，只删字，不改字形、度量和排版特性。

    python3 -m pip install fonttools brotli
    python3 scripts/design/subset-wenkai.py <放原版 woff2 的目录> <Unihan_OtherMappings.txt>

- 原版：npm 包 @fontsource/lxgw-wenkai@5.3.1 的 files/ 目录（霞鹜文楷 1.311）
- Unihan_OtherMappings.txt：Unicode 官方 Unihan 数据（unicode.org 的 Unihan.zip），《通用规范汉字表》取其中的 kTGH 字段
"""
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

OUT = Path(__file__).resolve().parents[2] / 'src/renderer/src/assets/fonts/lxgw-wenkai'
FILES = {'lxgw-wenkai-latin-300-normal.woff2': 'LXGWWenKai-Light.woff2', 'lxgw-wenkai-latin-700-normal.woff2': 'LXGWWenKai-Bold.woff2'}


def double_byte(codec, leads, trails):
    for lead in leads:
        for trail in trails:
            try:
                yield ord(bytes([lead, trail]).decode(codec))
            except UnicodeDecodeError:
                pass


def is_han(code):
    return 0x3400 <= code <= 0x4DBF or 0x4E00 <= code <= 0x9FFF or 0xF900 <= code <= 0xFAFF or code >= 0x20000


def is_hangul(code):
    return 0xAC00 <= code <= 0xD7A3


def wanted_han(unihan):
    general = {int(row[0][2:], 16) for row in (line.split('\t') for line in unihan.read_text('utf-8').splitlines()) if row[0].startswith('U+') and row[1] == 'kTGH'}
    if len(general) != 8105:
        raise SystemExit(f'《通用规范汉字表》应有 8105 字，读到 {len(general)}')
    gb2312 = set(double_byte('gb2312', range(0xB0, 0xF8), range(0xA1, 0xFF)))
    big5_common = {c for c in double_byte('big5', range(0xA4, 0xC7), [*range(0x40, 0x7F), *range(0xA1, 0xFF)]) if is_han(c)}
    return general | gb2312 | big5_common


def build(source, name, han):
    font = TTFont(source)
    have = set(font.getBestCmap())
    keep = {c for c in have if (c in han if is_han(c) else not is_hangul(c))}
    options = subset.Options()
    options.layout_features = ['*']
    options.name_IDs = ['*']
    options.name_languages = ['*']
    options.notdef_outline = True
    tool = subset.Subsetter(options)
    tool.populate(unicodes=keep)
    tool.subset(font)
    font.flavor = 'woff2'
    font.save(OUT / name)
    return f'{name}: {len(have)} -> {len(keep)} 字，缺 {len(han - have)}，{source.stat().st_size} -> {(OUT / name).stat().st_size} 字节'


def main():
    source, unihan = Path(sys.argv[1]), Path(sys.argv[2])
    han = wanted_han(unihan)
    OUT.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor() as pool:
        for done in [pool.submit(build, source / name, target, han) for name, target in FILES.items()]:
            print(done.result())


if __name__ == '__main__':
    main()
