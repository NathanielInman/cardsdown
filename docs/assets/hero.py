#!/usr/bin/env python3
"""Writes docs/assets/hero.svg: the README's animated hero.

A 12 second loop of one round in a Cards Down room. Teammates' cards land
face down while the side panel ticks them off, you pick a 5 from your hand,
then a click on Reveal cards flips the table: a split vote from 3 to 13, the
two outliers outlined, stats and the vote chart filling in, and the prompt
that names who should talk first. A click on Next round clears the table and
the round lands in the log.

Pure CSS animation inside the SVG, so GitHub plays it in an <img>. It follows
the viewer's light or dark setting, and with reduced motion it is a still of
the revealed table. The site's own fonts are embedded so it renders the same
everywhere. Every name and ticket is made up.

    python3 docs/assets/hero.py
"""

import base64
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
W, H = 1200, 660
T = 12.0  # loop seconds
STILL = 6.6  # the moment the reduced-motion still shows

# Tokens from public/styles.css: (light, dark)
TOKENS = {
    "bg": ("#E9EEE6", "#080C0B"),
    "surface": ("#FFFFFF", "#131B18"),
    "surface2": ("#E7ECE5", "#1A2420"),
    "ink": ("#14201B", "#E3EBE6"),
    "muted": ("#56665E", "#94A49C"),
    "line": ("#D2D9D1", "#25312C"),
    "stage": ("#EDF2EC", "#0E1513"),
    "felt": ("#21614A", "#1D5240"),
    "felt2": ("#153F31", "#0F2C22"),
    "rail": ("#3A2A1F", "#1E1510"),
    "onfelt": ("#ECF3EE", "#ECF3EE"),
    "onfeltdim": ("#B7CDBF", "#A9C1B3"),
    "card": ("#FBFAF5", "#F0EDE4"),
    "cardink": ("#18221E", "#18221E"),
    "cardline": ("#D9D5C8", "#C9C4B6"),
    "back": ("#6E2A25", "#6A2723"),
    "brass": ("#A8731A", "#D8A445"),
    "onbrass": ("#1C1407", "#1C1407"),
    "warn": ("#B8402E", "#E3735F"),
    "warnsoft": ("#F6E4DF", "#2A1A17"),
    "good": ("#2D7A4C", "#62C08A"),
    # Results bars: felt and brass mixed into surface2, as in public/styles.css
    "barfelt": ("#98B4A7", "#1B362D"),
    "barbrass": ("#C4A975", "#826A34"),
}

DISPLAY = "Bricolage Grotesque, Avenir Next, Segoe UI, sans-serif"
BODY = "Instrument Sans, Helvetica Neue, Segoe UI, sans-serif"
MONO = "IBM Plex Mono, Menlo, Consolas, monospace"

# The story, in seconds.
LAND = {"Ana": 0.6, "Dev": 1.1, "Chloe": 1.6, "Jo": 2.2, "Ben": 2.7, "Eli": 3.2, "Fatima": 3.7}
PICK = 2.0  # you click the 5 in your hand
REVEAL = 4.7  # click on Reveal cards
FLIP = 4.8  # first card turns
RESULTS = 5.4
PROMPT = 6.0
NEXT = 9.2  # click on Next round
CLEAR = 9.35
LOGGED = 9.6
FADE_OUT = 11.5

# Seats clockwise from the bottom, you first.
SEATS = ["Jo", "Ana", "Ben", "Chloe", "Dev", "Eli", "Fatima"]
VOTE = {"Jo": "5", "Ana": "3", "Ben": "5", "Chloe": "5", "Dev": "8", "Eli": "5", "Fatima": "13"}
OUTLIERS = {"Ana", "Fatima"}
DECK = ["0", "½", "1", "2", "3", "5", "8", "13", "21", "?", "cup"]

# Layout
FRAME = (24, 24, W - 48, H - 48)
BAR_H = 56
SIDE_W = 330
TABLE_CX, TABLE_CY = 24 + (W - 48 - SIDE_W) / 2, 300
SEAT_RX, SEAT_RY = 340, 172
CARD_W, CARD_H = 54, 76
BTN = (TABLE_CX, 362)  # center of the Reveal / Next round button


def esc(s):
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def pct(t):
    return f"{max(0.0, min(100.0, t / T * 100)):.2f}%"


class Svg:
    def __init__(self):
        self.parts = []
        self.keyframes = []
        self.n = 0

    def add(self, s):
        self.parts.append(s)

    def anim(self, prop, pts, still):
        """Keyframes for one property: pts is [(seconds, value)], held flat between points.
        Returns a style string; the base value is what the reduced-motion still shows."""
        name = f"k{self.n}"
        self.n += 1
        frames = " ".join(f"{pct(t)} {{ {prop}: {v}; }}" for t, v in pts)
        self.keyframes.append(f"@keyframes {name} {{ {frames} }}")
        return f"{prop}: {still}; animation-name: {name};"


def value_at(pts, t):
    v = pts[0][1]
    for pt, pv in pts:
        if pt <= t:
            v = pv
    return v


def show(svg, spans, ramp=0.15):
    """Opacity animation visible during each (start, end) span."""
    pts = [(0, 0)]
    for a, b in spans:
        pts += [(max(0, a - ramp), 0), (a, 1), (b, 1), (min(T, b + ramp), 0)]
    pts.sort(key=lambda p: p[0])
    # Keyframes at the same offset collapse to the last one, so a span that runs
    # to the end of the loop has to end on 1, not on a fade at 100%.
    end = 1 if any(b >= T for _, b in spans) else 0
    pts = [p for p in pts if p[0] < T] + [(T, end)]
    still = 1 if any(a <= STILL <= b for a, b in spans) else 0
    return f'class="a" style="{svg.anim("opacity", pts, still)}"'


def text(x, y, s, size=13, cls="ink", weight=400, anchor="start", font=BODY, extra=""):
    return (f'<text x="{x:.1f}" y="{y:.1f}" font-family="{font}" font-size="{size}" font-weight="{weight}" '
            f'text-anchor="{anchor}" class="t-{cls}" {extra}>{esc(s)}</text>')


CUP = ('<g transform="translate({x},{y}) scale({s})"><path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9Z" fill="none" '
       'class="s-cardink" stroke-width="2"/><path d="M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16" fill="none" class="s-cardink" stroke-width="2"/></g>')


def seat_pos(i):
    a = math.radians(90 + i * 360 / len(SEATS))
    return TABLE_CX + SEAT_RX * math.cos(a), TABLE_CY + SEAT_RY * math.sin(a)


def card_back(x, y, w, h, r=6):
    return (f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" class="f-back s-card" stroke-width="2.5"/>'
            f'<rect x="{x + 1.5}" y="{y + 1.5}" width="{w - 3}" height="{h - 3}" rx="{r - 1}" fill="url(#hatch)"/>')


def card_front(x, y, w, h, v, size, r=6):
    out = f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" class="f-card s-cardline" stroke-width="1"/>'
    if v == "cup":
        s = w / 40
        out += CUP.format(x=x + w / 2 - 10 * s, y=y + h / 2 - 11 * s, s=s)
    else:
        out += text(x + w / 2, y + h / 2 + size * 0.35, v, size, "cardink", 800, "middle", DISPLAY)
    return out


def build():
    svg = Svg()
    fx, fy, fw, fh = FRAME
    side_x = fx + fw - SIDE_W

    # Window, bar, stage, side panel
    svg.add(f'<rect width="{W}" height="{H}" class="f-bg"/>')
    svg.add(f'<rect x="{fx}" y="{fy}" width="{fw}" height="{fh}" rx="18" class="f-surface s-line" stroke-width="1" filter="url(#shadow)"/>')
    svg.add(f'<clipPath id="win"><rect x="{fx}" y="{fy}" width="{fw}" height="{fh}" rx="18"/></clipPath>')
    svg.add('<g clip-path="url(#win)">')
    svg.add(f'<rect x="{fx}" y="{fy + BAR_H}" width="{fw - SIDE_W}" height="{fh - BAR_H}" fill="url(#stage)"/>')
    svg.add(f'<line x1="{fx}" y1="{fy + BAR_H}" x2="{fx + fw}" y2="{fy + BAR_H}" class="s-line"/>')
    svg.add(f'<line x1="{side_x}" y1="{fy + BAR_H}" x2="{side_x}" y2="{fy + fh}" class="s-line"/>')

    # Bar
    by = fy + BAR_H / 2
    svg.add(f'<g transform="translate({fx + 18},{by - 13})"><rect x="2" y="2" width="14" height="20" rx="3" class="f-felt" transform="rotate(-11 9 12)"/>'
            f'<rect x="7" y="2" width="14" height="20" rx="3" class="f-back s-card" stroke-width="1.4" transform="rotate(8 14 12)"/></g>')
    svg.add(f'<circle cx="{fx + 60}" cy="{by}" r="4" class="f-good"/>')
    svg.add(text(fx + 72, by + 5, "platform", 15, "ink", 600))
    svg.add(text(fx + 470, by + 5, "1:42", 13, "muted", 400, "start", MONO))
    pills = [("Auto-reveal", 112), ("System  Light  Dark", 168), ("Copy invite", 106)]
    px = fx + fw - 18 - 86
    svg.add(f'<rect x="{px}" y="{by - 16}" width="86" height="32" rx="16" class="f-surface s-line"/>')
    svg.add(f'<circle cx="{px + 17}" cy="{by}" r="11" class="f-brass"/>')
    svg.add(text(px + 17, by + 4, "J", 11, "onbrass", 700, "middle"))
    svg.add(text(px + 34, by + 5, "Jo", 13, "ink", 600))
    for label, w in reversed(pills):
        px -= w + 10
        svg.add(f'<rect x="{px}" y="{by - 16}" width="{w}" height="32" rx="16" class="f-surface2"/>')
        svg.add(text(px + w / 2, by + 4.5, label, 12, "muted", 500, "middle"))

    # Felt
    fl, ft, fw2, fh2 = TABLE_CX - 300, TABLE_CY - 118, 600, 236
    svg.add(f'<rect x="{fl}" y="{ft}" width="{fw2}" height="{fh2}" rx="{fh2 / 2}" fill="url(#felt)" filter="url(#shadow)"/>')
    svg.add(f'<rect x="{fl + 5}" y="{ft + 5}" width="{fw2 - 10}" height="{fh2 - 10}" rx="{fh2 / 2 - 5}" fill="none" class="s-rail" stroke-width="10"/>')
    svg.add(f'<rect x="{fl + 10.5}" y="{ft + 10.5}" width="{fw2 - 21}" height="{fh2 - 21}" rx="{fh2 / 2 - 10.5}" fill="none" class="s-brass" stroke-width="1" opacity=".75"/>')

    # Center text
    cx = TABLE_CX
    svg.add(f'<g {show(svg, [(0, CLEAR)])}>' + text(cx, 280, "Round 1", 34, "onfelt", 700, "middle", DISPLAY) + '</g>')
    svg.add(f'<g {show(svg, [(CLEAR, T)])}>' + text(cx, 280, "Round 2", 34, "onfelt", 700, "middle", DISPLAY) + '</g>')
    svg.add(f'<g {show(svg, [(0, CLEAR)])}>' + text(cx, 308, "PLAT-212 Rate-limit the CSV export", 14, "onfelt", 400, "middle")
            + f'<line x1="{cx - 130}" y1="316" x2="{cx + 130}" y2="316" class="s-onfeltdim" stroke-dasharray="3 3" opacity=".5"/></g>')
    svg.add(f'<g {show(svg, [(CLEAR, T)])}>' + text(cx, 308, "Label this round (optional)", 14, "onfeltdim", 400, "middle")
            + f'<line x1="{cx - 130}" y1="316" x2="{cx + 130}" y2="316" class="s-onfeltdim" stroke-dasharray="3 3" opacity=".5"/></g>')

    # Status: n of 7 voted, then the spread
    times = sorted(LAND.values())
    edges = [0] + times + [REVEAL]
    for n in range(len(times) + 1):
        a, b = edges[n], edges[n + 1]
        svg.add(f'<g {show(svg, [(a, b)], ramp=0.05)}>' + text(cx, 336, f"{n} of 7 voted", 13, "onfeltdim", 400, "middle") + '</g>')
    svg.add(f'<g {show(svg, [(REVEAL, CLEAR)], ramp=0.05)}>' + text(cx, 336, "Spread 3 to 13", 13, "onfeltdim", 400, "middle") + '</g>')
    svg.add(f'<g {show(svg, [(CLEAR, T)], ramp=0.05)}>' + text(cx, 336, "0 of 7 voted", 13, "onfeltdim", 400, "middle") + '</g>')

    # Button
    bx, byy = BTN
    def button(label, w):
        return (f'<rect x="{bx - w / 2}" y="{byy - 17}" width="{w}" height="34" rx="17" class="f-brass"/>'
                + text(bx - 9, byy + 5, label, 14, "onbrass", 600, "middle")
                + f'<rect x="{bx + w / 2 - 32}" y="{byy - 9}" width="17" height="18" rx="4" fill="none" class="s-onbrass" opacity=".4"/>'
                + text(bx + w / 2 - 23.5, byy + 4, label[0] if label[0] == "N" else "R", 10, "onbrass", 500, "middle", MONO))
    svg.add(f'<g {show(svg, [(0, REVEAL), (CLEAR, T)], ramp=0.08)}>' + button("Reveal cards", 150) + '</g>')
    svg.add(f'<g {show(svg, [(REVEAL, CLEAR)], ramp=0.08)}>' + button("Next round", 136) + '</g>')

    # Seats
    for i, name in enumerate(SEATS):
        sx, sy = seat_pos(i)
        x, y = sx - CARD_W / 2, sy - CARD_H / 2 - 12
        land = LAND[name]
        # empty spot while thinking
        svg.add(f'<g {show(svg, [(0, land), (CLEAR, T)], ramp=0.1)}>'
                f'<rect x="{x}" y="{y}" width="{CARD_W}" height="{CARD_H}" rx="7" fill="none" class="s-muted" stroke-dasharray="4 3" opacity=".55"/>'
                + "".join(f'<circle cx="{sx + d * 7}" cy="{y + CARD_H / 2}" r="2" class="f-muted"/>' for d in (-1, 0, 1)) + '</g>')
        # the card: drops in face down, flips at the reveal
        drop = svg.anim("transform", [(0, "translateY(-26px)"), (land - 0.01, "translateY(-26px)"), (land + 0.25, "translateY(0)"), (T, "translateY(0)")], "translateY(0)")
        flip_at = FLIP + i * 0.08
        back = svg.anim("transform", [(0, "scaleX(1)"), (flip_at, "scaleX(1)"), (flip_at + 0.14, "scaleX(0)"), (T, "scaleX(0)")], "scaleX(0)")
        front = svg.anim("transform", [(0, "scaleX(0)"), (flip_at + 0.14, "scaleX(0)"), (flip_at + 0.28, "scaleX(1)"), (T, "scaleX(1)")], "scaleX(1)")
        svg.add(f'<g {show(svg, [(land, CLEAR)], ramp=0.12)}><g class="a" style="{drop}">'
                f'<g class="a flip" style="{back}">{card_back(x, y, CARD_W, CARD_H, 7)}</g>'
                f'<g class="a flip" style="{front}">{card_front(x, y, CARD_W, CARD_H, VOTE[name], 30, 7)}</g>')
        if name in OUTLIERS:
            svg.add(f'<g {show(svg, [(RESULTS, CLEAR)], ramp=0.2)}><rect x="{x - 4}" y="{y - 4}" width="{CARD_W + 8}" height="{CARD_H + 8}" rx="10" fill="none" class="s-warn" stroke-width="3"/></g>')
        svg.add('</g></g>')
        # name tag
        label = f"{name} (you)" if name == "Jo" else name
        tw = 34 + len(label) * 7.2
        ty = y + CARD_H + 10
        me = name == "Jo"
        svg.add(f'<rect x="{sx - tw / 2}" y="{ty}" width="{tw}" height="24" rx="12" class="f-surface {"s-brass" if me else "s-line"}"/>'
                f'<circle cx="{sx - tw / 2 + 12}" cy="{ty + 12}" r="9" class="{"f-brass" if me else "f-surface2"}"/>'
                + text(sx - tw / 2 + 12, ty + 15.5, name[0], 10, "onbrass" if me else "ink", 600, "middle")
                + text(sx - tw / 2 + 26, ty + 16.5, label, 12, "ink", 500))

    # Hand
    hw, hh, gap = 40, 56, 8
    total = len(DECK) * hw + (len(DECK) - 1) * gap
    hx0 = TABLE_CX - total / 2
    hy = fy + fh - hh - 14
    for i, v in enumerate(DECK):
        x = hx0 + i * (hw + gap)
        if v == "5":
            lift = svg.anim("transform", [(0, "translateY(0)"), (PICK, "translateY(0)"), (PICK + 0.18, "translateY(-10px)"), (CLEAR, "translateY(-10px)"), (CLEAR + 0.2, "translateY(0)"), (T, "translateY(0)")], "translateY(-10px)")
            svg.add(f'<g class="a" style="{lift}">{card_front(x, hy, hw, hh, v, 20)}'
                    f'<g {show(svg, [(PICK, CLEAR)], ramp=0.1)}><rect x="{x - 2.5}" y="{hy - 2.5}" width="{hw + 5}" height="{hh + 5}" rx="8" fill="none" class="s-brass" stroke-width="3"/></g></g>')
        else:
            dim = svg.anim("opacity", [(0, 1), (REVEAL, 1), (REVEAL + 0.2, 0.45), (CLEAR, 0.45), (CLEAR + 0.2, 1), (T, 1)], 0.45)
            svg.add(f'<g class="a" style="{dim}">{card_front(x, hy, hw, hh, v, 18)}</g>')

    # Side panel
    sx0 = side_x + 22
    sw = SIDE_W - 44
    top = fy + BAR_H + 26
    # Votes list (before the reveal and after the next round)
    svg.add(f'<g {show(svg, [(0, REVEAL), (CLEAR, T)], ramp=0.12)}>' + text(sx0, top + 4, "VOTES", 11, "muted", 500, "start", MONO))
    for j, name in enumerate(sorted(SEATS)):
        yy = top + 32 + j * 26
        svg.add(text(sx0, yy, f"{name} (you)" if name == "Jo" else name, 14, "ink"))
        svg.add(f'<g {show(svg, [(0, LAND[name]), (CLEAR, T)], ramp=0.05)}>' + text(sx0 + sw, yy, "thinking", 12, "muted", 400, "end", MONO) + '</g>')
        svg.add(f'<g {show(svg, [(LAND[name], CLEAR)], ramp=0.05)}>' + text(sx0 + sw, yy, "voted", 12, "good", 400, "end", MONO) + '</g>')
    svg.add(text(sx0, top + 32 + 7 * 26 + 4, "Cards stay face down until someone reveals.", 12, "muted"))
    svg.add('</g>')

    # Results
    svg.add(f'<g {show(svg, [(RESULTS, CLEAR)], ramp=0.2)}>' + text(sx0, top + 4, "RESULTS", 11, "muted", 500, "start", MONO))
    gy = top + 18
    svg.add(f'<clipPath id="statclip"><rect x="{sx0}" y="{gy}" width="{sw}" height="120" rx="12"/></clipPath><g clip-path="url(#statclip)">')
    svg.add(f'<rect x="{sx0}" y="{gy}" width="{sw}" height="120" class="f-line"/>')
    stats = [("Average", "6.3"), ("Median", "5"), ("Agreement", "57%"), ("Most common", "5")]
    cw2, ch2 = (sw - 3) / 2, (120 - 3) / 2
    for k, (l, v) in enumerate(stats):
        cxx = sx0 + 1 + (k % 2) * (cw2 + 1)
        cyy = gy + 1 + (k // 2) * (ch2 + 1)
        svg.add(f'<rect x="{cxx}" y="{cyy}" width="{cw2}" height="{ch2}" class="f-surface"/>')
        svg.add(text(cxx + 12, cyy + 20, l, 11, "muted"))
        svg.add(text(cxx + 12, cyy + 47, v, 24, "ink", 700, "start", DISPLAY))
    svg.add('</g>')
    hy0 = gy + 138
    rows = [("3", "Ana", 1), ("5", "Ben, Chloe, Eli, Jo", 4), ("8", "Dev", 1), ("13", "Fatima", 1)]
    for k, (v, names, c) in enumerate(rows):
        yy = hy0 + k * 31
        top_row = v == "5"
        bw = (sw - 38) * max(0.22, c / 4)
        grow = svg.anim("transform", [(0, "scaleX(0)"), (RESULTS + 0.1 + k * 0.08, "scaleX(0)"), (RESULTS + 0.55 + k * 0.08, "scaleX(1)"), (T, "scaleX(1)")], "scaleX(1)")
        svg.add(text(sx0 + 24, yy + 17, v, 14, "ink", 700, "end", DISPLAY))
        svg.add(f'<rect x="{sx0 + 38}" y="{yy}" width="{sw - 38}" height="24" rx="6" class="f-surface2"/>')
        svg.add(f'<g class="a grow" style="{grow}"><rect x="{sx0 + 38}" y="{yy}" width="{bw}" height="24" rx="6" class="{"f-barbrass" if top_row else "f-barfelt"}"/>'
                + text(sx0 + 46, yy + 16, names, 11, "ink", 500) + '</g>')
    svg.add('</g>')
    py = hy0 + 4 * 31 + 8
    svg.add(f'<g {show(svg, [(PROMPT, CLEAR)], ramp=0.25)}>'
            f'<rect x="{sx0}" y="{py}" width="{sw}" height="58" rx="10" class="f-warnsoft s-warn" stroke-opacity=".45"/>'
            + text(sx0 + 12, py + 23, "Ana (3) and Fatima (13) see this", 13, "ink", 500)
            + text(sx0 + 12, py + 42, "differently. Hear from them first.", 13, "ink") + '</g>')

    # Round log
    ly = fy + fh - 96
    svg.add(f'<line x1="{sx0}" y1="{ly}" x2="{sx0 + sw}" y2="{ly}" class="s-line"/>')
    svg.add(text(sx0, ly + 26, "ROUND LOG", 11, "muted", 500, "start", MONO))
    svg.add(f'<g {show(svg, [(0, LOGGED)], ramp=0.1)}>' + text(sx0, ly + 54, "Each finished round lands here.", 12, "muted") + '</g>')
    svg.add(f'<g {show(svg, [(LOGGED, T)], ramp=0.2)}>'
            + text(sx0, ly + 56, "Round 1", 11, "muted", 400, "start", MONO)
            + text(sx0 + 70, ly + 56, "PLAT-212 Rate-limit the CSV…", 13, "muted")
            + f'<rect x="{sx0 + sw - 30}" y="{ly + 37}" width="30" height="28" rx="7" class="f-surface2 s-warn" stroke-width="1.5"/>'
            + text(sx0 + sw - 15, ly + 56, "5", 14, "ink", 700, "middle", DISPLAY) + '</g>')

    svg.add('</g>')  # window clip

    # Cursor and clicks
    rest = (W - 150, H - 130)
    pick = (hx0 + 5 * (hw + gap) + hw / 2, hy + hh / 2 - 6)
    btn = (BTN[0] + 18, BTN[1] + 4)
    path = [(0, rest), (0.8, rest), (1.8, pick), (2.6, pick), (4.3, btn), (5.2, btn), (6.4, (btn[0] + 250, btn[1] + 120)), (8.4, (btn[0] + 250, btn[1] + 120)), (9.0, btn), (9.7, btn), (10.8, rest), (T, rest)]
    move = svg.anim("transform", [(t, f"translate({x:.0f}px,{y:.0f}px)") for t, (x, y) in path], f"translate({rest[0]}px,{rest[1]}px)")
    for t0, (x, y) in [(PICK, pick), (REVEAL, btn), (NEXT, btn)]:
        ring = svg.anim("transform", [(0, "scale(0)"), (t0, "scale(0)"), (t0 + 0.4, "scale(1)"), (T, "scale(1)")], "scale(0)")
        fade = svg.anim("opacity", [(0, 0), (t0, 0), (t0 + 0.02, 0.7), (t0 + 0.4, 0), (T, 0)], 0)
        svg.add(f'<g transform="translate({x - 18},{y - 4})"><g class="a" style="{fade}"><circle r="20" fill="none" class="s-brass ripple a" stroke-width="2.5" style="{ring}"/></g></g>')
    svg.add(f'<g id="cursor" class="a" style="{move}"><path d="M0 0 L0 20 L5.5 15 L9 23 L12 21.6 L8.6 14 L15.5 14 Z" class="f-ink s-surface" stroke-width="1.5" stroke-linejoin="round" transform="translate(-18,-4)"/></g>')

    # Fade the whole loop's edge so it restarts smoothly
    svg.add(f'<g {show(svg, [(0, 0.15), (FADE_OUT + 0.3, T)], ramp=0.3)}><rect width="{W}" height="{H}" class="f-bg"/></g>')
    return svg


def font_face(family, file, weight):
    data = base64.b64encode((ROOT / "public/fonts" / file).read_bytes()).decode()
    return f'@font-face {{ font-family: "{family}"; src: url(data:font/woff2;base64,{data}) format("woff2"); font-weight: {weight}; }}'


def css(svg):
    light = " ".join(f"--{k}: {v[0]};" for k, v in TOKENS.items())
    dark = " ".join(f"--{k}: {v[1]};" for k, v in TOKENS.items())
    rules = []
    for k in TOKENS:
        rules.append(f".f-{k} {{ fill: var(--{k}); }} .s-{k} {{ stroke: var(--{k}); }} .t-{k} {{ fill: var(--{k}); }}")
    return "\n".join([
        font_face("Bricolage Grotesque", "bricolage.woff2", "200 800"),
        font_face("Instrument Sans", "instrument-sans.woff2", "400 700"),
        font_face("IBM Plex Mono", "plex-mono.woff2", "400"),
        f"svg {{ {light} }}",
        f"@media (prefers-color-scheme: dark) {{ svg {{ {dark} }} }}",
        *rules,
        "text { white-space: pre; }",
        ".flip, .grow { transform-box: fill-box; transform-origin: center; }",
        ".grow { transform-origin: left center; }",
        ".ripple { transform-box: fill-box; transform-origin: center; }",
        f".a {{ animation-duration: {T}s; animation-iteration-count: infinite; animation-timing-function: linear; animation-fill-mode: both; }}",
        "@media (prefers-reduced-motion: reduce) { .a { animation: none !important; } #cursor, .ripple { display: none; } }",
        *svg.keyframes,
    ])


def main():
    svg = build()
    defs = (
        '<defs>'
        '<radialGradient id="felt" cx="50%" cy="38%" r="70%"><stop offset="0" style="stop-color: var(--felt)"/><stop offset="1" style="stop-color: var(--felt2)"/></radialGradient>'
        '<radialGradient id="stage" cx="45%" cy="40%" r="75%"><stop offset="0" style="stop-color: var(--stage)"/><stop offset="1" style="stop-color: var(--bg)"/></radialGradient>'
        '<pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">'
        '<line x1="0" y1="0" x2="0" y2="6" style="stroke: var(--brass)" stroke-width="1.2" opacity=".5"/>'
        '<line x1="0" y1="0" x2="6" y2="0" style="stroke: var(--brass)" stroke-width="1.2" opacity=".5"/></pattern>'
        '<filter id="shadow" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="10" stdDeviation="14" flood-color="#000" flood-opacity=".22"/></filter>'
        '</defs>'
    )
    label = ("A Cards Down room: teammates' cards land face down on a green poker table while the side panel ticks them off, "
             "and Jo picks a 5. A click on Reveal cards flips the table to a split vote from 3 to 13 with Ana and Fatima outlined, "
             "the stats fill in (average 6.3, median 5, 57 percent agreement) and a prompt asks to hear from Ana and Fatima first. "
             "A click on Next round clears the table and Round 1 lands in the round log with a 5.")
    out = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-label="{esc(label)}">'
           f'<style>\n{css(svg)}\n</style>{defs}' + "".join(svg.parts) + '</svg>\n')
    path = ROOT / "docs/assets/hero.svg"
    path.write_text(out)
    print(f"wrote {path.relative_to(ROOT)} ({len(out) // 1024} KB)")


if __name__ == "__main__":
    main()
