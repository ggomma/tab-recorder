"""Record the store promo video (1920x1080 MP4) from design/demo/stage.html.

Loads the unpacked extension in Playwright's Chromium, plays the stage timeline,
captures frames with the DevTools screencast and encodes them with ffmpeg at a
constant 30 fps.

    pip install playwright && playwright install chromium   # plus ffmpeg on PATH
    python3 scripts/demo-video.py        # writes dist/tab-recorder-demo.mp4
"""

import asyncio
import base64
import os
import shutil
import subprocess
import tempfile

from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "dist", "tab-recorder-demo.mp4")


async def main():
    work = tempfile.mkdtemp()
    frames = []
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            os.path.join(work, "profile"), headless=True, channel="chromium",
            args=[f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}", "--hide-scrollbars"],
            viewport={"width": 1280, "height": 720}, device_scale_factor=1.5,
        )
        sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
        ext = sw.url.split("/")[2]
        page = await ctx.new_page()
        await page.goto(f"chrome-extension://{ext}/design/demo/stage.html")
        await page.wait_for_timeout(1500)  # fonts, icons, first paint of the title card

        cdp = await ctx.new_cdp_session(page)

        def on_frame(ev):
            frames.append((ev["metadata"]["timestamp"], ev["data"]))
            asyncio.ensure_future(cdp.send("Page.screencastFrameAck", {"sessionId": ev["sessionId"]}))

        cdp.on("Page.screencastFrame", on_frame)
        await cdp.send("Page.startScreencast", {"format": "png", "maxWidth": 1920, "maxHeight": 1080, "everyNthFrame": 1})
        await page.evaluate("window.__start()")
        await page.wait_for_function("window.__done === true", timeout=120_000, polling=200)
        await page.wait_for_timeout(300)
        await cdp.send("Page.stopScreencast")
        await ctx.close()

    # Screencast only emits frames when something changes — hold each frame until the next.
    frames.sort()
    listing = []
    for i, (ts, data) in enumerate(frames):
        path = os.path.join(work, f"f{i:05d}.png")
        with open(path, "wb") as f:
            f.write(base64.b64decode(data))
        dur = (frames[i + 1][0] - ts) if i + 1 < len(frames) else 0.5
        listing.append(f"file '{path}'\nduration {max(dur, 0.001):.4f}")
    listing.append(f"file '{os.path.join(work, f'f{len(frames) - 1:05d}.png')}'")
    concat = os.path.join(work, "frames.txt")
    with open(concat, "w") as f:
        f.write("\n".join(listing))

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", concat,
         "-vf", "scale=1920:1080:flags=lanczos,fps=30,format=yuv420p",
         "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-movflags", "+faststart", OUT],
        check=True,
    )
    shutil.rmtree(work, ignore_errors=True)
    print(f"wrote {OUT} from {len(frames)} frames, {frames[-1][0] - frames[0][0]:.1f}s")


asyncio.run(main())
