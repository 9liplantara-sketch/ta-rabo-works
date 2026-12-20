#!/usr/bin/env python3
"""Generate VType web icons from the official app-icon geometry."""
from pathlib import Path
import json

ROOT = Path(__file__).resolve().parents[1]
GEOM = json.loads((ROOT / "assets/vtype/icon-geometry.json").read_text())
MARK = GEOM["mark"]
PLATE = GEOM["plate"]
CANVAS = GEOM["canvas"]


def arm(start, end, color):
    return (
        f'<path d="M{start[0]} {start[1]}L{end[0]} {end[1]}" '
        f'stroke="{color}" stroke-width="{MARK["strokeWidth"]}" '
        f'stroke-linecap="round" fill="none"/>'
    )


def write(path, svg):
    path.write_text(svg)
    print(f"wrote {path.relative_to(ROOT)}")


color = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {CANVAS} {CANVAS}" role="img">
  <title>VType</title>
  <rect x="{PLATE["inset"]}" y="{PLATE["inset"]}" width="{CANVAS - PLATE["inset"] * 2}" height="{CANVAS - PLATE["inset"] * 2}" rx="{PLATE["radius"]}" fill="{PLATE["fill"]}" stroke="{PLATE["stroke"]}" stroke-width="{PLATE["strokeWidth"]}"/>
  {arm(MARK["leftTop"], MARK["vertex"], MARK["charcoal"])}
  {arm(MARK["rightTop"], MARK["vertex"], MARK["cyan"])}
</svg>
'''

# Crop around the V so the list icon matches the visual weight of other software marks.
mono = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="220 240 584 584" role="img">
  <title>VType</title>
  {arm(MARK["leftTop"], MARK["vertex"], MARK["mono"])}
  {arm(MARK["rightTop"], MARK["vertex"], MARK["mono"])}
</svg>
'''

write(ROOT / "assets/vtype/icon.svg", color)
write(ROOT / "assets/software/vtype.svg", mono)
