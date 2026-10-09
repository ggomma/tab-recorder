"""Record the store promo video (1920x1080 MP4) from design/demo/stage.html.

Loads the unpacked extension in Playwright's Chromium and plays the stage timeline
while the DevTools screencast captures frames. The stage logs the cursor instead of
painting it; this script resamples the capture to a constant 30 fps and draws the
cursor (same easing, click ripple) onto every output frame, so it stays smooth even
when a capture frame is dropped.

    pip install playwright pillow && playwright install chromium   # plus ffmpeg on PATH
    python3 scripts/demo-video.py        # writes dist/tab-recorder-demo.mp4
"""

import asyncio
import base64
import io
import os
import subprocess
import tempfile

from PIL import Image, ImageDraw
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "dist", "tab-recorder-demo.mp4")
W, H, SCALE, FPS = 1920, 1080, 1.5, 30

CURSOR_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="26" height="26"
  style="filter:drop-shadow(0 2px 2px rgba(0,0,0,.25));margin:8px;display:block">
  <path d="M5 3l14 8.2-6.2 1.3L9.6 19z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>"""
CURSOR_PAD = 8  # css px of margin around the sprite (room for the shadow)


def bezier(x1, y1, x2, y2):
    """CSS cubic-bezier timing function: progress x in [0,1] -> eased y."""

    def sample(a, b, t):
        return 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3

    def ease(x):
        lo, hi = 0.0, 1.0
        for _ in range(40):
            mid = (lo + hi) / 2
            if sample(x1, x2, mid) < x:
                lo = mid
            else:
                hi = mid
        return sample(y1, y2, (lo + hi) / 2)

    return ease


async def capture():
    frames = []
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            tempfile.mkdtemp(), headless=True, channel="chromium",
            args=[f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}", "--hide-scrollbars"],
            viewport={"width": 1280, "height": 720}, device_scale_factor=SCALE,
        )
        sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
        ext = sw.url.split("/")[2]

        # cursor sprite, rendered by the same engine at output scale
        sprite_page = await ctx.new_page()
        await sprite_page.set_content(f"<body style='margin:0;background:transparent'>{CURSOR_SVG}</body>")
        size = round((26 + 2 * CURSOR_PAD) * SCALE)
        sprite = Image.open(io.BytesIO(await sprite_page.screenshot(
            omit_background=True, clip={"x": 0, "y": 0, "width": 26 + 2 * CURSOR_PAD, "height": 26 + 2 * CURSOR_PAD},
        ))).convert("RGBA").resize((size, size))
        await sprite_page.close()

        page = await ctx.new_page()
        await page.goto(f"chrome-extension://{ext}/design/demo/stage.html?record")
        await page.wait_for_timeout(1500)  # fonts, icons, first paint of the title card

        cdp = await ctx.new_cdp_session(page)

        def on_frame(ev):
            frames.append((ev["metadata"]["timestamp"], ev["data"]))
            asyncio.ensure_future(cdp.send("Page.screencastFrameAck", {"sessionId": ev["sessionId"]}))

        cdp.on("Page.screencastFrame", on_frame)
        await cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 95, "maxWidth": W, "maxHeight": H, "everyNthFrame": 1})
        await page.evaluate("() => { window.__start(); }")
        for _ in range(600):  # extension CSP forbids wait_for_function's eval, so poll
            if await page.evaluate("() => window.__done === true"):
                break
            await page.wait_for_timeout(200)
        await page.wait_for_timeout(300)
        await cdp.send("Page.stopScreencast")
        log = await page.evaluate("window.__cursorLog")
        await ctx.close()
    frames.sort(key=lambda f: f[0])
    return frames, log, sprite


def cursor_at(ms, log, ease):
    pos = log["start"]
    for m in log["moves"]:
        if ms < m["t"]:
            break
        if ms < m["t"] + m["dur"]:
            k = ease((ms - m["t"]) / m["dur"])
            return [m["from"][i] + (m["to"][i] - m["from"][i]) * k for i in (0, 1)]
        pos = m["to"]
    return pos


def compose(frames, log, sprite):
    ease = bezier(*log["ease"])
    ripple_ease = bezier(0, 0, 0.58, 1)
    t0 = frames[0][0]
    t1 = frames[-1][0] + 0.5
    n = int((t1 - t0) * FPS)
    enc = subprocess.Popen(
        ["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS),
         "-i", "-", "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-pix_fmt", "yuv420p",
         "-movflags", "+faststart", OUT],
        stdin=subprocess.PIPE,
    )
    fi = -1
    base = None
    for k in range(n):
        t = t0 + k / FPS
        while fi + 1 < len(frames) and frames[fi + 1][0] <= t:
            fi += 1
            base = None
        if base is None:
            base = Image.open(io.BytesIO(base64.b64decode(frames[max(fi, 0)][1]))).convert("RGB").resize((W, H))
        img = base.copy()
        ms = t * 1000
        for c in log["clicks"]:  # ripple: grows and fades over 420ms
            dt = ms - c["t"]
            if 0 <= dt < 420:
                p = ripple_ease(dt / 420)
                r = 17 * (0.4 + 0.9 * p) * SCALE
                cx, cy = (c["at"][0] + 5) * SCALE, (c["at"][1] + 3) * SCALE
                layer = Image.new("RGBA", (W, H))
                ImageDraw.Draw(layer).ellipse([cx - r, cy - r, cx + r, cy + r], fill=(33, 30, 25, int(0.18 * 0.9 * (1 - p) * 255)))
                img = Image.alpha_composite(img.convert("RGBA"), layer).convert("RGB")
        x, y = cursor_at(ms, log, ease)
        spr = sprite
        for c in log["clicks"]:  # press: 1 → 0.86 → 1 over 180ms
            dt = ms - c["t"]
            if 0 <= dt < 180:
                s = 1 - 0.14 * (1 - abs(dt - 90) / 90)
                sz = round(sprite.width * s)
                spr = sprite.resize((sz, sz))
        off = (sprite.width - spr.width) / 2
        img.paste(spr, (round(x * SCALE - CURSOR_PAD * SCALE + off), round(y * SCALE - CURSOR_PAD * SCALE + off)), spr)
        enc.stdin.write(img.tobytes())
    enc.stdin.close()
    enc.wait()
    return n


async def main():
    frames, log, sprite = await capture()
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    gaps = [b[0] - a[0] for a, b in zip(frames, frames[1:])]
    n = compose(frames, log, sprite)
    print(f"wrote {OUT}: {n} frames at {FPS} fps from {len(frames)} captured "
          f"(longest capture gap {max(gaps) * 1000:.0f} ms)")


asyncio.run(main())
