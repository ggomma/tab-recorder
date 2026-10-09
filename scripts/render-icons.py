"""Render icons/icon-{16,32,48,128}.png from design/icon.svg (48, 128) and
design/icon-small.svg (16, 32) with Chromium, keeping transparency.

    python3 scripts/render-icons.py
"""

import asyncio
import os

from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SOURCES = {16: "icon-small.svg", 32: "icon-small.svg", 48: "icon.svg", 128: "icon.svg"}


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        for size, src in SOURCES.items():
            svg = open(os.path.join(ROOT, "design", src)).read()
            page = await browser.new_page(viewport={"width": size, "height": size}, device_scale_factor=1)
            await page.set_content(
                f"<style>html,body{{margin:0;background:transparent}}svg{{display:block;width:{size}px;height:{size}px}}</style>{svg}"
            )
            await page.screenshot(path=os.path.join(ROOT, "icons", f"icon-{size}.png"), omit_background=True)
            await page.close()
        await browser.close()
    print("rendered", sorted(SOURCES))


asyncio.run(main())
