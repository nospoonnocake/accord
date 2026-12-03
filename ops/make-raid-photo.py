# Makes sites/raid/hero.jpg from the Pexels original: blurs the real game on the screens and covers the readable brands.
# Photo: "Men in Gaming Tournament" by Vladimir Srajber, https://www.pexels.com/photo/men-in-gaming-tournament-19228385/
# Usage: python ops/make-raid-photo.py <original.jpg> sites/raid/hero.jpg   (needs Pillow)
import sys
from PIL import Image, ImageDraw, ImageFilter
src, out = sys.argv[1:]
im = Image.open(src).convert('RGB').resize((2000, 1333), Image.LANCZOS)
def mask(poly, feather):
    m = Image.new('L', im.size, 0); ImageDraw.Draw(m).polygon(poly, fill=255)
    return m.filter(ImageFilter.GaussianBlur(feather))
def blur(poly, r, feather=2):
    # Blur only the region's own pixels, so dark bezels don't bleed in.
    box = (min(x for x,_ in poly), min(y for _,y in poly), max(x for x,_ in poly), max(y for _,y in poly))
    full = im.filter(ImageFilter.GaussianBlur(r)); im.paste(full, (0,0), mask(poly, feather))
def patch(poly, dx, dy, feather=3):
    moved = Image.new('RGB', im.size); moved.paste(im, (-dx, -dy)); im.paste(moved, (0,0), mask(poly, feather))
def box(a,b,c,d): return [(a,b),(c,b),(c,d),(a,d)]
blur([(758,208),(1042,152),(1064,508),(806,648)], 22, 3)
blur([(1290,92),(1505,50),(1505,236),(1400,240),(1340,262),(1290,284)], 16, 3)
blur([(1560,50),(1645,40),(1645,200),(1600,240),(1565,235)], 14, 3)
SCREEN = [(191,400),(245,372),(300,350),(350,333),(400,318),(475,299),(550,283),(640,271),(737,262),(736,785),(660,808),(605,826),(550,848),(500,872),(450,900),(400,934),(350,972),(300,1014),(232,1084)]
blur(SCREEN, 60, 1)
patch(box(155,155,235,240), -95, 4, 6)                # monitor maker
patch(box(1360,518,1400,608), 36, 0, 2)               # headset
patch(box(1352,304,1406,332), 0, 22, 2)
patch(box(1358,366,1388,390), 0, 26, 3)
patch([(1243,352),(1266,308),(1308,284),(1314,296),(1290,350),(1254,374)], 40, 42, 4)  # cap
patch([(1818,648),(1836,520),(1870,508),(1872,600),(1845,652)], -45, 225, 5)  # chair
patch(box(0,1105,170,1250), 330, 80, 10)               # leaflets
im.save(out, quality=80)
