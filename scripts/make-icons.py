"""Builds every app icon from build/icon-source.png (the scroll and quill).

    python3 scripts/make-icons.py      (needs Pillow: pip install pillow)

Writes:
  src/icons/icon-32.png, icon-192.png, icon-512.png   transparent, for tabs and installed web apps
  src/icons/icon-512-maskable.png                     on a solid background, inside the safe zone
                                                      that Android's circle and squircle masks keep
  src/icons/icon-180.png                              iPhone and iPad home screen (no transparency)
  build/icon.png                                      1024px, which electron-builder turns into the
                                                      desktop app's .ico and .icns
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / 'build' / 'icon-source.png'
ICONS = ROOT / 'src' / 'icons'
BACKGROUND = (0x1e, 0x1e, 0x1e, 255)  # the editor's dark background


def art():
    im = Image.open(SOURCE).convert('RGBA')
    im = im.crop(im.getbbox())  # just the drawing
    side = max(im.size)
    square = Image.new('RGBA', (side, side), (0, 0, 0, 0))
    square.paste(im, ((side - im.width) // 2, (side - im.height) // 2))
    return square


def icon(size, fill, background=None):
    """The drawing at `fill` of the width, centred, on transparency or a solid background."""
    canvas = Image.new('RGBA', (size, size), background or (0, 0, 0, 0))
    inner = round(size * fill)
    drawing = art().resize((inner, inner), Image.LANCZOS)
    offset = (size - inner) // 2
    canvas.alpha_composite(drawing, (offset, offset))
    return canvas


def save(im, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path, optimize=True)
    print(f'{path.relative_to(ROOT)}  {im.width}x{im.height}')


save(icon(32, 1.0), ICONS / 'icon-32.png')
save(icon(192, 0.94), ICONS / 'icon-192.png')
save(icon(512, 0.94), ICONS / 'icon-512.png')
save(icon(512, 0.72, BACKGROUND), ICONS / 'icon-512-maskable.png')  # safe zone: the middle 80%
save(icon(180, 0.8, BACKGROUND).convert('RGB'), ICONS / 'icon-180.png')
save(icon(1024, 0.9), ROOT / 'build' / 'icon.png')
