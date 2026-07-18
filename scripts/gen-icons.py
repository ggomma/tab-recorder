#!/usr/bin/env python3
"""앱 아이콘(16/32/48/128) 생성 — 표준 라이브러리만 사용(외부 의존성 없음).

인디고 라운드 배경 + 빨간 record 도트(흰 링) 조합. 4x 슈퍼샘플링으로 안티앨리어싱.
"""
import zlib
import struct
import os
import math

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'icons')


def write_png(path, size, rgba):
    def chunk(typ, data):
        return (struct.pack('>I', len(data)) + typ + data
                + struct.pack('>I', zlib.crc32(typ + data) & 0xffffffff))
    row = size * 4
    raw = bytearray()
    for y in range(size):
        raw.append(0)  # filter type 0
        raw += rgba[y * row:(y + 1) * row]
    png = (b'\x89PNG\r\n\x1a\n'
           + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
           + chunk(b'IDAT', zlib.compress(bytes(raw), 9))
           + chunk(b'IEND', b''))
    with open(path, 'wb') as f:
        f.write(png)


def rounded_box_sdf(px, py, half, r):
    """중심 기준 라운드 사각형의 부호 있는 거리. <=0 이면 내부."""
    qx = abs(px) - half + r
    qy = abs(py) - half + r
    return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - r


def render(size):
    S = 4
    N = size * S
    half = N / 2.0
    r_corner = N * 0.235
    cx = cy = N / 2.0
    dot_r = N * 0.24
    ring_outer = dot_r + N * 0.055
    top = (129, 140, 248)   # #818cf8
    bot = (67, 56, 202)     # #4338ca
    red = (244, 63, 94)     # #f43f5e
    white = (255, 255, 255)
    out = bytearray(size * size * 4)
    for oy in range(size):
        for ox in range(size):
            ra = ga = ba = aa = 0.0
            for sy in range(S):
                for sx in range(S):
                    x = ox * S + sx + 0.5
                    y = oy * S + sy + 0.5
                    if rounded_box_sdf(x - half, y - half, half, r_corner) <= 0.0:
                        t = y / N
                        cr = top[0] + (bot[0] - top[0]) * t
                        cg = top[1] + (bot[1] - top[1]) * t
                        cb = top[2] + (bot[2] - top[2]) * t
                        dist = math.hypot(x - cx, y - cy)
                        if dist <= dot_r:
                            cr, cg, cb = red
                        elif dist <= ring_outer:
                            cr, cg, cb = white
                        ra += cr
                        ga += cg
                        ba += cb
                        aa += 1.0
            i = (oy * size + ox) * 4
            if aa > 0:
                out[i] = int(ra / aa)
                out[i + 1] = int(ga / aa)
                out[i + 2] = int(ba / aa)
            out[i + 3] = int(round(aa / (S * S) * 255))
    return out


def main():
    os.makedirs(OUT, exist_ok=True)
    for s in (16, 32, 48, 128):
        write_png(os.path.join(OUT, f'icon-{s}.png'), s, render(s))
        print('wrote icons/icon-%d.png' % s)


if __name__ == '__main__':
    main()
