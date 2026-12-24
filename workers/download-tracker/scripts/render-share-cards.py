#!/usr/bin/env python3
"""Pre-render 1200x630 share cards for Aziel Corpus Library.

Uses only images and the FragGate pipeline line already in this repo.
Does not invent a score, a render, or a schematic. Re-run from the worker
directory after editing PAGES:

  python3 scripts/render-share-cards.py

Author: Aziel Eliab.
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageEnhance, ImageFont, ImageOps
from PIL.PngImagePlugin import PngInfo

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"
SRC = ROOT / "src"
OUT = PUBLIC / "cards"
W, H = 1200, 630

PAPER = (246, 241, 230)
INK = (18, 18, 18)
MUTED = (58, 54, 48)
GOLD = (140, 106, 47)

FONT_BOLD = "/usr/share/fonts/truetype/macos/Inter-Bold.ttf"
FONT_MED = "/usr/share/fonts/truetype/macos/Inter-Medium.ttf"
FONT_REG = "/usr/share/fonts/truetype/macos/Inter-Regular.ttf"
if not Path(FONT_BOLD).exists():
    FONT_BOLD = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"
    FONT_MED = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"
    FONT_REG = FONT_MED

# Contiguous prefix of the published FragGate concept line in
# dossiers/fraggate-aziel-dossier-1.0.md. Ellipsis marks the cut.
PIPELINE_SNIPPET = "CallEnvelope → FragGate → Lamb Lens → SweepGate → Sentinel → …"

PAGES = [
    {
        "path": "/",
        "file": "home.png",
        "kicker": "PUBLIC MASTER",
        "title": "Aziel\nCorpus Library",
        "subtitle": "What matters is the record.",
        "kind": "render",
        "source": "public/film/corpus-poster.jpg",
        "photo": "poster",
        "alt": "Aziel Corpus Library share card. The published film still of the archive shelves, with the library name. Author Aziel Eliab.",
    },
    {
        "path": "/runtime",
        "file": "runtime.png",
        "kicker": "AZIEL CORPUS LIBRARY",
        "title": "Aziel Runtime",
        "subtitle": "one door — discover, route, refuse",
        "schematic": PIPELINE_SNIPPET,
        "kind": "render",
        "source": "public/film/og.jpg",
        "schematic_source": "dossiers/fraggate-aziel-dossier-1.0.md",
        "photo": "door",
        "alt": "Aziel Runtime share card. The published door render, and a snippet of the FragGate pipeline. Author Aziel Eliab.",
    },
    {
        "path": "/search",
        "file": "search.png",
        "title": "Search",
        "subtitle": "Search the public shelf.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Search. Author Aziel Eliab.",
    },
    {
        "path": "/aziel-library",
        "file": "aziel-library.png",
        "title": "Aziel Library",
        "subtitle": "Operator collection.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Aziel Library. Author Aziel Eliab.",
    },
    {
        "path": "/corpus",
        "file": "corpus.png",
        "title": "Corpus",
        "subtitle": "Public shelf.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Corpus. Author Aziel Eliab.",
    },
    {
        "path": "/voynich",
        "file": "voynich.png",
        "title": "voynich",
        "subtitle": "Unseal test lattice.",
        "kind": "title",
        "alt": "Aziel Corpus Library. voynich. Author Aziel Eliab.",
    },
    {
        "path": "/software",
        "file": "software.png",
        "title": "Softwares",
        "subtitle": "Plain → Gate → Lock.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Softwares. Author Aziel Eliab.",
    },
    {
        "path": "/doors",
        "file": "doors.png",
        "title": "Doors",
        "subtitle": "Public doors.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Doors. Author Aziel Eliab.",
    },
    {
        "path": "/how-its-scored",
        "file": "how-its-scored.png",
        "title": "How it's scored",
        "subtitle": "How records are scored.",
        "kind": "title",
        "alt": "Aziel Corpus Library. How it's scored. Author Aziel Eliab.",
    },
    {
        "path": "/tree",
        "file": "tree.png",
        "title": "Tree",
        "subtitle": "Corpus tree.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Tree. Author Aziel Eliab.",
    },
    {
        "path": "/map",
        "file": "map.png",
        "title": "Map",
        "subtitle": "Temporal map.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Map. Author Aziel Eliab.",
    },
    {
        "path": "/historical",
        "file": "historical.png",
        "title": "Historical",
        "subtitle": "Historical geography.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Historical. Author Aziel Eliab.",
    },
    {
        "path": "/forensics",
        "file": "forensics.png",
        "title": "Forensics",
        "subtitle": "Forensics and OCR.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Forensics. Author Aziel Eliab.",
    },
    {
        "path": "/receipts",
        "file": "receipts.png",
        "title": "Receipts",
        "subtitle": "Public receipts.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Receipts. Author Aziel Eliab.",
    },
    {
        "path": "/receipts/verify",
        "file": "receipts-verify.png",
        "title": "Receipts verify",
        "subtitle": "Verify a receipt.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Receipts verify. Author Aziel Eliab.",
    },
    {
        "path": "/receipts/sites",
        "file": "receipts-sites.png",
        "title": "Receipt sites",
        "subtitle": "Sites with filed receipts.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Receipt sites. Author Aziel Eliab.",
    },
    {
        "path": "/AzielEliab",
        "file": "aziel-eliab.png",
        "title": "Aziel Eliab",
        "subtitle": "Publisher of this library.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Aziel Eliab. Author Aziel Eliab.",
    },
    {
        "path": "/aziel",
        "file": "aziel.png",
        "title": "Aziel",
        "subtitle": "Public handles.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Aziel. Author Aziel Eliab.",
    },
    {
        "path": "/who",
        "file": "who.png",
        "title": "Who is\nAziel Eliab",
        "subtitle": "Published work.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Who is Aziel Eliab. Author Aziel Eliab.",
    },
    {
        "path": "/donate",
        "file": "donate.png",
        "title": "Donate",
        "subtitle": "Donate.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Donate. Author Aziel Eliab.",
    },
    {
        "path": "/upload",
        "file": "upload.png",
        "title": "Upload",
        "subtitle": "File a record.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Upload. Author Aziel Eliab.",
    },
    {
        "path": "/gazetteer",
        "file": "gazetteer.png",
        "title": "Gazetteer",
        "subtitle": "World gazetteer.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Gazetteer. Author Aziel Eliab.",
    },
    {
        "path": "/ocr",
        "file": "ocr.png",
        "title": "OCR",
        "subtitle": "Hosted OCR.",
        "kind": "title",
        "alt": "Aziel Corpus Library. OCR. Author Aziel Eliab.",
    },
    {
        "path": "/pattern",
        "file": "pattern.png",
        "title": "Pattern",
        "subtitle": "Pattern clusters.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Pattern. Author Aziel Eliab.",
    },
    {
        "path": "/health",
        "file": "health.png",
        "title": "Health",
        "subtitle": "Library health.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Health. Author Aziel Eliab.",
    },
    {
        "path": "/verify",
        "file": "verify.png",
        "title": "Verify",
        "subtitle": "Verify the shelf.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Verify. Author Aziel Eliab.",
    },
    {
        "path": "/witness",
        "file": "witness.png",
        "title": "Witness",
        "subtitle": "Witness log.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Witness. Author Aziel Eliab.",
    },
    {
        "path": "/receipt",
        "file": "receipt.png",
        "title": "Receipt",
        "subtitle": "A filed receipt.",
        "kind": "title",
        "alt": "Aziel Corpus Library. Receipt. Author Aziel Eliab.",
    },
    {
        "path": "",
        "file": "record.png",
        "title": "Record",
        "subtitle": "A filed record.",
        "kind": "title",
        "role": "record",
        "alt": "Aziel Corpus Library. Record. Author Aziel Eliab.",
    },
    {
        "path": "",
        "file": "library.png",
        "title": "Aziel\nCorpus Library",
        "subtitle": "The public shelf.",
        "kind": "title",
        "role": "library",
        "alt": "Aziel Corpus Library. Author Aziel Eliab.",
    },
]


def font(path, size):
    return ImageFont.truetype(path, size)


def lift_photo(path):
    im = Image.open(PUBLIC / path).convert("RGB")
    lut = [min(255, int(((i / 255) ** 0.58) * 255)) for i in range(256)]
    r, g, b = im.split()
    im = Image.merge("RGB", (r.point(lut), g.point(lut), b.point(lut)))
    im = ImageOps.autocontrast(im, cutoff=1)
    im = ImageEnhance.Contrast(im).enhance(1.18)
    im = ImageEnhance.Color(im).enhance(1.08)
    return im


def cover(im, w, h):
    scale = max(w / im.width, h / im.height)
    nw, nh = int(im.width * scale), int(im.height * scale)
    im = im.resize((nw, nh), Image.Resampling.LANCZOS)
    left = max(0, (nw - w) // 2)
    top = max(0, (nh - h) // 2)
    return im.crop((left, top, left + w, top + h))


def draw_rails(img):
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, 15, H), fill=INK)
    d.rectangle((16, 0, 23, H), fill=GOLD)


def wrap(draw, text, face, width):
    words = text.split()
    lines, cur = [], ""
    for word in words:
        trial = word if not cur else cur + " " + word
        if draw.textlength(trial, font=face) <= width:
            cur = trial
        else:
            if cur:
                lines.append(cur)
            cur = word
    if cur:
        lines.append(cur)
    return lines or [""]


def paint_title(page):
    img = Image.new("RGB", (W, H), PAPER)
    draw_rails(img)
    d = ImageDraw.Draw(img)
    x = 64
    title = page["title"]
    lines = title.split("\n")
    size = 96 if max(len(s) for s in lines) <= 16 else 78
    if len(lines) == 1 and len(lines[0]) > 18:
        size = 72
    face = font(FONT_BOLD, size)
    kicker_f = font(FONT_MED, 28)
    sub_f = font(FONT_REG, 34)
    foot_f = font(FONT_MED, 26)
    y = 150
    d.text((x, y), "AZIEL CORPUS LIBRARY", font=kicker_f, fill=INK)
    y += 52
    d.rectangle((x, y, x + 96, y + 6), fill=GOLD)
    y += 28
    for line in lines:
        d.text((x, y), line, font=face, fill=INK)
        y += size + 6
    sub = page.get("subtitle") or ""
    if sub:
        y += 8
        d.text((x, y), sub, font=sub_f, fill=MUTED)
    d.text((x, H - 78), "Aziel Eliab", font=foot_f, fill=INK)
    return img


def paint_photo(page):
    src = "film/corpus-poster.jpg" if page["photo"] == "poster" else "film/og.jpg"
    photo = cover(lift_photo(src), 620, 558)
    img = Image.new("RGB", (W, H), PAPER)
    img.paste(photo, (36, 36))
    d = ImageDraw.Draw(img)
    d.rectangle((36, 36, 36 + 620 - 1, 36 + 558 - 1), outline=INK, width=3)
    x = 688
    max_w = W - x - 36
    kicker_f = font(FONT_MED, 22)
    title_f = font(FONT_BOLD, 64 if page["photo"] == "door" else 58)
    sub_f = font(FONT_REG, 28)
    snip_f = font(FONT_REG, 22)
    foot_f = font(FONT_MED, 24)
    y = 56
    kicker = page.get("kicker") or "AZIEL CORPUS LIBRARY"
    d.text((x, y), kicker, font=kicker_f, fill=INK)
    y += 40
    d.rectangle((x, y, x + 84, y + 6), fill=GOLD)
    y += 24
    for line in page["title"].split("\n"):
        d.text((x, y), line, font=title_f, fill=INK)
        y += 70
    sub = page.get("subtitle") or ""
    if sub:
        y += 8
        for line in wrap(d, sub, sub_f, max_w):
            d.text((x, y), line, font=sub_f, fill=MUTED)
            y += 36
    snip = page.get("schematic") or ""
    if snip:
        y += 16
        d.text((x, y), "Pipeline", font=kicker_f, fill=INK)
        y += 32
        for line in wrap(d, snip, snip_f, max_w):
            d.text((x, y), line, font=snip_f, fill=INK)
            y += 28
    d.text((x, H - 72), "Aziel Eliab", font=foot_f, fill=INK)
    return img


def save_png(img, page):
    info = PngInfo()
    title = page["title"].replace("\n", " ")
    info.add_text("Title", title)
    info.add_text("Card", page["file"])
    info.add_text("Kind", page["kind"])
    if page.get("source"):
        info.add_text("Source", page["source"])
    if page.get("schematic_source"):
        info.add_text("Schematic", page["schematic_source"])
    img.save(OUT / page["file"], pnginfo=info, optimize=True)


def js_string(s):
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def write_manifest():
    rows = []
    for page in PAGES:
        bits = [
            "path: " + js_string(page["path"]),
            "file: " + js_string(page["file"]),
            "alt: " + js_string(page["alt"]),
            "kind: " + js_string(page["kind"]),
            "title: " + js_string(page["title"].replace("\n", " ")),
        ]
        if page.get("source"):
            bits.append("source: " + js_string(page["source"]))
        if page.get("schematic_source"):
            bits.append("schematicSource: " + js_string(page["schematic_source"]))
        if page.get("role"):
            bits.append("role: " + js_string(page["role"]))
        rows.append("  Object.freeze({ " + ", ".join(bits) + " }),")
    text = (
        "/** Share-card manifest. Generated by scripts/render-share-cards.py. Author: Aziel Eliab. */\n"
        "export const SHARE_CARD_MANIFEST = Object.freeze([\n"
        + "\n".join(rows)
        + "\n]);\n"
    )
    (SRC / "share-card-manifest.js").write_text(text)


def write_glyphs():
    face = font(FONT_BOLD, 32)
    # ASCII plus the dashes and arrow used on record titles and the score line.
    chars = [chr(c) for c in range(32, 127)]
    chars += ["–", "—", "→", "…"]
    glyphs = {}
    max_w = 0
    for ch in chars:
        mask = face.getmask(ch, mode="1")
        w, h = mask.size
        # Baseline box: Inter 32px bold fits in a 32px row with a little pad.
        box_h = 36
        crop = Image.new("L", (max(w, 1), box_h), 0)
        glyph = Image.frombytes("L", (w, h), bytes(mask))
        top = max(0, 28 - h)
        crop.paste(glyph, (0, top))
        # Threshold to bits, width capped at 32.
        cw = min(crop.width, 32)
        rows = []
        px = crop.load()
        for y in range(box_h):
            bits = 0
            for x in range(cw):
                if px[x, y] > 80:
                    bits |= 1 << (31 - x)
            rows.append(bits)
        glyphs[ch] = (cw if ch != " " else 10, rows)
        max_w = max(max_w, cw if ch != " " else 10)
    if max_w > 32:
        raise SystemExit("glyph wider than 32px: " + str(max_w))
    lines = [
        "/** Glyph atlas for record share cards. Generated by scripts/render-share-cards.py. */",
        "export const GLYPH_H = 36;",
        "export const GLYPHS = {",
    ]
    for ch, (cw, rows) in glyphs.items():
        key = ch.replace("\\", "\\\\").replace('"', '\\"')
        lines.append('  "' + key + '": [' + str(cw) + ", " + ", ".join(str(r) for r in rows) + "],")
    lines.append("};")
    lines.append("")
    (SRC / "share-glyphs.js").write_text("\n".join(lines))


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for page in PAGES:
        img = paint_photo(page) if page.get("photo") else paint_title(page)
        if img.size != (W, H):
            raise SystemExit("bad size " + page["file"])
        save_png(img, page)
        print(page["file"], (OUT / page["file"]).stat().st_size)
    write_manifest()
    write_glyphs()
    print("manifest", SRC / "share-card-manifest.js")
    print("glyphs", SRC / "share-glyphs.js")


if __name__ == "__main__":
    main()
