"""Chrome Web Store screenshots (1280x800) from the real extension UI.

Loads the unpacked extension in Playwright's Chromium, seeds the library with
sample meetings (synthetic meeting-grid thumbnails, no media), captures the
popup and library pages, and composes them into store images.

    pip install playwright && playwright install chromium
    python3 scripts/store-shots.py            # writes dist/store-assets/*.png
"""

import asyncio
import base64
import os
import shutil
import tempfile

from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "dist", "store-assets")

SEED = r"""
async () => {
  const db = await import('/src/lib/db.js');
  const grid = (seed) => {
    const c = document.createElement('canvas'); c.width = 480; c.height = 270;
    const g = c.getContext('2d');
    const tiles = ['#2b2a33', '#33302a', '#29332d', '#30293a'];
    const faces = ['#9b7653', '#4f8a6d', '#6c5a9e', '#4f6f93', '#8f5a6a', '#7b8a4f'];
    const names = ['J', 'M', 'A', 'S'];
    for (let i = 0; i < 4; i++) {
      const x = (i % 2) * 241, y = Math.floor(i / 2) * 136;
      g.fillStyle = tiles[(i + seed) % 4]; g.fillRect(x, y, 239, 134);
      g.fillStyle = faces[(i * 2 + seed) % faces.length];
      g.beginPath(); g.arc(x + 120, y + 67, 26, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#f2ede2'; g.font = '600 22px -apple-system, sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(names[i], x + 120, y + 68);
    }
    return c.toDataURL('image/jpeg', 0.85);
  };
  const now = new Date(); now.setHours(15, 40, 0, 0);
  const t = now.getTime(), H = 3600e3, D = 86400e3;
  const specs = [
    ['Weekly product sync', t - 0.6 * H, 'video', 2843, true],
    ['Design review: onboarding v2', t - 3 * H, 'audio', 1263, true],
    ['Customer interview with Dana', t - 5 * H, 'video', 1992, true],
    ['Sprint retro', t - D - 2 * H, 'video', 1544, true],
    ['Company all-hands', t - D - 5 * H, 'audio', 3612, false],
    ['Hiring interview: frontend', t - D - 7 * H, 'audio', 2711, true],
  ];
  let i = 0;
  for (const [title, createdAt, kind, duration, hasMic] of specs) {
    await db.createRecording({
      id: 'rec_demo_' + i, title, createdAt, duration, durationMs: duration * 1000,
      size: Math.round(duration * (kind === 'video' ? 1064000 : 64000) / 8),
      mimeType: kind === 'video' ? 'video/webm;codecs=vp9,opus' : 'audio/webm;codecs=opus',
      kind, status: 'complete', hasMic, thumb: kind === 'video' ? grid(i) : undefined,
    });
    i++;
  }
}
"""

COMPOSE = """<!doctype html><html><head><style>
  html,body{margin:0;width:1280px;height:800px;overflow:hidden}
  body{background:radial-gradient(1200px 700px at 75%% 40%%,#f3f2ee,#e4e2dc);
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#211e19;
    display:grid;grid-template-columns:500px 1fr;align-items:center;padding:0 0 0 84px;box-sizing:border-box}
  .brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:16px;color:#6e675c;margin-bottom:22px}
  .brand img{width:32px;height:32px}
  h1{font-size:46px;line-height:1.12;letter-spacing:-0.9px;margin:0 0 18px;font-weight:800;max-width:420px;text-wrap:balance}
  p{font-size:18px;line-height:1.6;color:#6e675c;margin:0;max-width:400px}
  .shot{justify-self:center;border-radius:20px;overflow:hidden;border:1px solid #d6d2c8;
    box-shadow:0 40px 90px rgba(33,30,25,.22),0 6px 18px rgba(33,30,25,.08);line-height:0}
  .shot img{width:%(w)spx}
</style></head><body>
  <div><div class="brand"><img src="data:image/png;base64,%(icon)s"/>Tab Recorder</div><h1>%(title)s</h1><p>%(body)s</p></div>
  <div class="shot"><img src="data:image/png;base64,%(img)s"/></div>
</body></html>"""


PROMO_SMALL = """<!doctype html><html><head><style>
  html,body{margin:0;width:440px;height:280px;overflow:hidden}
  body{background:radial-gradient(420px 260px at 50%% 35%%,#f5f4f0,#e2e0d9);
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#211e19;
    display:flex;flex-direction:column;align-items:center;justify-content:center}
  img{width:92px;height:92px;margin-bottom:12px}
  b{font-size:30px;letter-spacing:-.8px}
  span{font-size:14px;color:#6e675c;margin-top:4px}
</style></head><body><img src="data:image/png;base64,%(icon)s"/><b>Tab Recorder</b>
  <span>Record any tab. Keep it on your computer.</span></body></html>"""

PROMO_MARQUEE = """<!doctype html><html><head><style>
  html,body{margin:0;width:1400px;height:560px;overflow:hidden}
  body{background:radial-gradient(1100px 560px at 70%% 40%%,#f5f4f0,#e2e0d9);
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#211e19;
    display:grid;grid-template-columns:1fr 1fr;align-items:center;padding:0 110px;box-sizing:border-box}
  .name{display:flex;align-items:center;gap:18px;font-size:22px;font-weight:700;color:#6e675c;margin-bottom:26px}
  .name img{width:64px;height:64px}
  h1{font-size:54px;line-height:1.1;letter-spacing:-1.1px;margin:0 0 18px;font-weight:800;text-wrap:balance}
  p{font-size:20px;line-height:1.55;color:#6e675c;margin:0;max-width:440px}
  .shot{justify-self:end;border-radius:18px;overflow:hidden;border:1px solid #d6d2c8;line-height:0;
    box-shadow:0 36px 80px rgba(33,30,25,.22),0 6px 18px rgba(33,30,25,.08);transform:translateY(70px)}
  .shot img{width:360px}
</style></head><body>
  <div><div class="name"><img src="data:image/png;base64,%(icon)s"/>Tab Recorder</div>
  <h1>Every meeting, kept on your computer</h1>
  <p>Record any tab with one click. Keep the video, or just the audio. Nothing is uploaded.</p></div>
  <div class="shot"><img src="data:image/png;base64,%(img)s"/></div>
</body></html>"""


async def main():
    os.makedirs(OUT, exist_ok=True)
    profile = tempfile.mkdtemp()
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            profile, headless=True, channel="chromium",
            args=[f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}"],
            viewport={"width": 1280, "height": 800}, device_scale_factor=2,
        )
        sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
        ext = sw.url.split("/")[2]
        base = f"chrome-extension://{ext}/src"

        lib = await ctx.new_page()
        await lib.goto(f"{base}/library/library.html")
        await lib.evaluate(SEED)

        # ── popup: setup ──
        pop = await ctx.new_page()
        await pop.set_viewport_size({"width": 340, "height": 900})
        await pop.goto(f"{base}/popup/popup.html")
        await pop.wait_for_timeout(600)
        await pop.evaluate("""() => {
          const t = document.getElementById('tabInfo'); t.className = 'target ok';
          document.getElementById('targetMark').textContent = '✓';
          document.getElementById('targetText').textContent = 'Weekly product sync';
          document.getElementById('startBtn').disabled = false;
          document.getElementById('micNote').hidden = true;
        }""")
        setup_png = await pop.locator("main.deck").screenshot(scale="device")

        # ── popup: recording ──
        await sw.evaluate("""() => chrome.storage.session.set({ session: {
          recordingId: 'rec_live', tabId: 999999, title: 'Weekly product sync', mode: 'video',
          includeMic: true, quality: 'medium', kind: 'video', startedAt: Date.now() - 754000,
          paused: false, pausedAt: null, pausedAccum: 0 } })""")
        await pop.reload()
        await pop.wait_for_timeout(600)
        await pop.evaluate("""() => {
          [...document.querySelectorAll('#meter i')].forEach((s, i) => s.classList.toggle('on', i < 10));
          document.getElementById('recSize').textContent = '98.4 MB';
          document.getElementById('timer').textContent = '12:34';
        }""")
        rec_png = await pop.locator("main.deck").screenshot(scale="device")
        await sw.evaluate("() => chrome.storage.session.remove('session')")

        async def compose(name, img, title, body, width=380):
            page = await ctx.new_page()
            await page.set_viewport_size({"width": 1280, "height": 800})
            icon = base64.b64encode(open(os.path.join(ROOT, "icons", "icon-128.png"), "rb").read()).decode()
            html = COMPOSE % {"img": base64.b64encode(img).decode(), "title": title, "body": body, "w": width, "icon": icon}
            await page.set_content(html)
            await page.wait_for_timeout(200)
            await page.screenshot(path=os.path.join(OUT, name), scale="css")
            await page.close()

        await compose(
            "screenshot-1-start.png", setup_png,
            "Record any tab in one click",
            "Screen and audio, or audio only. Each quality shows how much space an hour of recording takes.",
        )
        await compose(
            "screenshot-2-recording.png", rec_png,
            "See the sound being captured",
            "A live level meter, timecode and file size. Saved even if the tab closes, or discard it if you change your mind.",
        )

        # ── library ──
        await lib.evaluate("() => { try { localStorage.setItem('tr.view', 'grid') } catch {} }")
        await lib.reload()
        await lib.wait_for_timeout(1200)
        hide_usage = "() => document.getElementById('usage').style.visibility = 'hidden'"  # real usage ≠ demo sizes
        await lib.evaluate(hide_usage)
        await lib.screenshot(path=os.path.join(OUT, "screenshot-3-library.png"), scale="css")

        await lib.evaluate("() => { try { localStorage.setItem('tr.view', 'list') } catch {} }")
        await lib.reload()
        await lib.wait_for_timeout(1000)
        await lib.evaluate(hide_usage)
        await lib.locator(".card").nth(0).locator("[data-download-menu]").click()
        await lib.wait_for_timeout(250)
        await lib.screenshot(path=os.path.join(OUT, "screenshot-4-audio.png"), scale="css")

        # ── promo tiles (icon + name; the marquee adds the recording popup) ──
        icon = base64.b64encode(open(os.path.join(ROOT, "icons", "icon-128.png"), "rb").read()).decode()
        rec = base64.b64encode(rec_png).decode()
        tile = await ctx.new_page()
        for name, (w, h), html in [
            ("promo-tile-440x280.png", (440, 280), PROMO_SMALL % {"icon": icon}),
            ("promo-marquee-1400x560.png", (1400, 560), PROMO_MARQUEE % {"icon": icon, "img": rec}),
        ]:
            await tile.set_viewport_size({"width": w, "height": h})
            await tile.set_content(html)
            await tile.wait_for_timeout(200)
            await tile.screenshot(path=os.path.join(OUT, name), scale="css")

        await ctx.close()
    shutil.rmtree(profile, ignore_errors=True)
    print("wrote", sorted(f for f in os.listdir(OUT) if f.endswith(".png")))


asyncio.run(main())
