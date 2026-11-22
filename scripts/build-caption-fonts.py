"""Compile, verify and record the pinned caption font files.

Pass the downloaded Google Fonts ofl folders and an output directory.
Requires fonttools and brotli. See the output manifest for the upstream revision.
"""
import argparse
import hashlib
import json
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

REVISION = "fa826bb2a3e26df8c1bee99351fc0d039aeed7d2"
FAMILIES = {
    "inter": ("Inter[opsz,wght].ttf", "Inter[opsz,wght].ttf", "Inter-Italic[opsz,wght].ttf"),
    "barlowsemicondensed": ("BarlowSemiCondensed-Medium.ttf", "BarlowSemiCondensed-Bold.ttf", "BarlowSemiCondensed-MediumItalic.ttf"),
    "exo2": ("Exo2[wght].ttf", "Exo2[wght].ttf", "Exo2-Italic[wght].ttf"),
    "chakrapetch": ("ChakraPetch-Medium.ttf", "ChakraPetch-Bold.ttf", "ChakraPetch-MediumItalic.ttf"),
    "ibmplexmono": ("IBMPlexMono-Medium.ttf", "IBMPlexMono-Bold.ttf", "IBMPlexMono-MediumItalic.ttf"),
}
FACES = (("medium", 500), ("bold", 700), ("italic", 500))


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def rename_reserved_family(font, face):
    names = font["name"]
    family = "Caption Lab Mono"
    style = {"medium": "Medium", "bold": "Bold", "italic": "Medium Italic"}[face]
    values = {
        1: family, 2: style, 3: f"CaptionLabMono-{face}-1.0",
        4: f"{family} {style}", 6: f"CaptionLabMono-{style.replace(' ', '')}",
        16: family, 17: style, 18: f"{family} {style}", 21: family, 22: style,
    }
    for entry in names.names:
        if entry.nameID in values:
            entry.string = values[entry.nameID]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    manifest = {"googleFontsRevision": REVISION, "faces": [], "licenses": []}
    for family, filenames in FAMILIES.items():
        src = args.source / family
        license_file = args.output / f"{family}.OFL.txt"
        license_text = (src / "OFL.txt").read_text(encoding="utf-8")
        license_file.write_text("\n".join(line.rstrip() for line in license_text.splitlines()) + "\n",
                                encoding="utf-8", newline="\n")
        manifest["licenses"].append({"file": license_file.name, "sha256": digest(license_file)})
        for (face, weight), filename in zip(FACES, filenames, strict=True):
            source = src / filename
            with TTFont(source, recalcTimestamp=False) as font:
                if "fvar" in font:
                    axes = {axis.axisTag: axis.defaultValue for axis in font["fvar"].axes}
                    axes["wght"] = weight
                    instantiateVariableFont(font, axes, inplace=True, updateFontNames=True)
                if family == "ibmplexmono":
                    rename_reserved_family(font, face)
                options = subset.Options()
                options.name_IDs = ["*"]
                sub = subset.Subsetter(options)
                sub.populate(unicodes=set(range(0x20, 0x250)) | set(range(0x2000, 0x2070)) | {0x20ac, 0x266a, 0x266b})
                sub.subset(font)
                font.flavor = "woff2"
                target = args.output / f"{family}-{face}.woff2"
                font.save(target)
            with TTFont(target) as check:
                assert all(ord(c) in check.getBestCmap() for c in "ÁÉÍÓÖŐÚÜŰáéíóöőúüű")
                assert check["OS/2"].usWeightClass == weight
                assert bool(check["head"].macStyle & 2) == (face == "italic")
                manifest["faces"].append({"file": target.name, "sha256": digest(target),
                                          "source": f"ofl/{family}/{filename}", "sourceSha256": digest(source)})
    (args.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
