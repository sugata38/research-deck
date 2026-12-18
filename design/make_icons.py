"""ResearchDeck のアイコンを描く。

せどりーAI の「S.」と同じ作り方（太さ 95 の棒と、外の半径 147・内の半径 52 の輪）で R を組む。
- 上の部品: 縦の棒と半円の輪で「D」（ResearchDeck の D）。それだけで D に読める
- 下の部品: 棒の続き（D とは 24 のすき間で分ける）
- 右の斜めの脚: 青。せどりーAI の緑の点の代わりに、脚が点を兼ねる（R. の「.」）
寸法は design/mock-r.html の SVG と同じ。点を無くした分、文字を右へ 104 寄せて真ん中に置く。

使い方: python3 design/make_icons.py  （research-deck/icons/ に 16・32・48・128 と、確認用の design/icon1024.png を書く）
"""
import os
from pathlib import Path

from PIL import Image, ImageDraw

# RD_ROOT を渡すと、そのリポジトリの research-deck/icons と design/ に書く
ROOT = Path(os.environ.get("RD_ROOT") or Path(__file__).resolve().parent.parent)
OUT = ROOT / "research-deck" / "icons"

BG = (246, 246, 247, 255)   # せどりーAI の Theme.background（ライト）
INK = (18, 18, 20, 255)     # Theme.text
BLUE = (37, 99, 235, 255)   # ResearchDeck の色（#2563EB）。theme.css の --rd-brand と同じ

SS = 4      # 4 倍で描いてから縮める
SHIFT = 104  # 文字（x 248〜567）を 1024 の真ん中に寄せる
LOW = 571    # 下の部品の上端（D の下端 547 ＋ すき間 24）


def s(v):
    return v * SS


def x(v):
    return s(v + SHIFT)


def ink_mask(size=1024):
    """D と、その下の棒（黒の部分）"""
    m = Image.new("L", (s(size), s(size)), 0)
    d = ImageDraw.Draw(m)
    # D: 縦の棒（y 253〜547）
    d.rectangle([x(248), s(253), x(343) - 1, s(547) - 1], fill=255)
    # D: 輪の上と下の横棒
    d.rectangle([x(343), s(253), x(420), s(348) - 1], fill=255)
    d.rectangle([x(343), s(452), x(420), s(547) - 1], fill=255)
    # D: 右の半円の輪（外 147・内 52）
    cx, cy = 420, 400
    d.pieslice([x(cx - 147), s(cy - 147), x(cx + 147), s(cy + 147)], -90, 90, fill=255)
    d.pieslice([x(cx - 52), s(cy - 52), x(cx + 52), s(cy + 52)], -90, 90, fill=0)
    # D の下の棒（すき間を空ける）
    d.rectangle([x(248), s(LOW), x(343) - 1, s(777) - 1], fill=255)
    return m


def leg_mask(size=1024):
    """右の斜めの脚（青。点を兼ねる）"""
    m = Image.new("L", (s(size), s(size)), 0)
    # 傾きは (472,777)→(430,587) の線のまま、上端を LOW まで延ばす
    dx = (587 - LOW) * 42 / 190
    ImageDraw.Draw(m).polygon([(x(430 - dx), s(LOW)), (x(525 - dx), s(LOW)), (x(567), s(777)), (x(472), s(777))], fill=255)
    return m


# ツールバーの 16・32 では、まわりの余白を詰めて文字を大きく見せる（文字の中心から 660 角を切り出す）
TIGHT = (182, 185, 842, 845)
# 拡張機能の画面の 48 と、ストアの 128（96 角の絵）でも余白を詰める。文字（高さ 524）が地の高さの約 7 割になる 750 角。
# 地いっぱい（1024 角）だと文字が地の半分ほどしかなく、小さく見えた（2026-12-18）
MID = (137, 140, 887, 890)


def tile(px, crop=None):
    """灰白の地いっぱいに描いた px 角の画像。crop を渡すと、その範囲（1024 の座標）だけを使う"""
    big = Image.new("RGBA", (s(1024), s(1024)), BG)
    big.paste(Image.new("RGBA", big.size, INK), (0, 0), ink_mask())
    big.paste(Image.new("RGBA", big.size, BLUE), (0, 0), leg_mask())
    if crop:
        big = big.crop(tuple(s(v) for v in crop))
    return big.resize((px, px), Image.LANCZOS)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for px in (16, 32):
        tile(px, TIGHT).save(OUT / f"icon{px}.png")
    tile(48, MID).save(OUT / "icon48.png")
    # 128 は Chrome ウェブストアの決まりに合わせ、96 角の絵の周りに 16px の透明な余白を取る
    icon128 = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    icon128.paste(tile(96, MID), (16, 16))
    icon128.save(OUT / "icon128.png")
    # 宣伝タイル（design/store/promo.html）で使う。128 と同じ余白にする
    tile(1024, MID).save(ROOT / "design" / "icon1024.png")
    print("書きました:", ", ".join(f"icon{px}.png" for px in (16, 32, 48, 128)))


if __name__ == "__main__":
    main()
