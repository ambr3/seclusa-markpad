#!/usr/bin/env python3
"""Regenerate the Seclusa MarkPad app icon.

    python3 tools/make_icons.py

Needs Pillow. Draws the same minimal mark as static/logo.svg at 512:
a flat dark tile, one thin orange rule, and a crisp geometric white S.
"""

from pathlib import Path
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "assets" / "seclusa-markpad.png"

SIZE = 1024
BG = (15, 17, 23, 255)
FG = (243, 245, 249, 255)
ACCENT = (255, 140, 66, 255)


def make_tile(size):
    s = size / SIZE

    def box(x0, y0, x1, y1):
        return [int(round(x0 * s)), int(round(y0 * s)), int(round(x1 * s)), int(round(y1 * s))]

    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, size - 1, size - 1], radius=int(190 * s), fill=255
    )
    tile = Image.new("RGBA", (size, size), BG)
    d = ImageDraw.Draw(tile)

    d.rounded_rectangle(box(214, 292, 230, 732), radius=max(1, int(8 * s)), fill=ACCENT)
    h = 76 / 2
    d.rectangle(box(390 - h, 312 - h, 770 + h, 312 + h), fill=FG)
    d.rectangle(box(390 - h, 312 - h, 390 + h, 512 + h), fill=FG)
    d.rectangle(box(390 - h, 512 - h, 652 + h, 512 + h), fill=FG)
    d.rectangle(box(652 - h, 512 - h, 652 + h, 712 + h), fill=FG)
    d.rectangle(box(272 - h, 712 - h, 652 + h, 712 + h), fill=FG)

    out.paste(tile, (0, 0), mask)
    return out


def main():
    OUT.parent.mkdir(parents=True, exist_ok=True)
    make_tile(512).save(OUT)
    print("icon written to", OUT)


if __name__ == "__main__":
    main()
