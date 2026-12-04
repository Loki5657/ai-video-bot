"""Stickman explainer video maker (free: everything drawn and moved by code).
  python stickman.py story.json OUTDIR
story.json: {"voice": "te-IN-MohanNeural", "rate": "+6%", "scenes": [{"say": "...", "caption": "...", "big": "...", "bg": "sky|hot|dry|green",
  "props": [...], "who": [{"char": "farmer|expert", "x": 0.3, "pose": "talk|point|worried|happy|shrug|think|idle"}], "speaker": "farmer"}]}
Writes OUTDIR/short.mp4 (1080x1920). Telugu text is rendered by headless Chrome (correct letter shaping)."""
import json, math, os, random, struct, subprocess, sys, wave
from PIL import Image, ImageDraw, ImageFilter, ImageFont

STORY, OUT = sys.argv[1], os.path.abspath(sys.argv[2])
HERE = os.path.dirname(os.path.abspath(__file__))
EDGE = os.environ.get("EDGE_TTS", "edge-tts")
CHROME = os.environ.get("CHROME") or next((c for c in ("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome",
                                                     "/usr/bin/chromium", "/usr/bin/chromium-browser") if os.path.exists(c)), "google-chrome")
FONT_BOLD = os.environ.get("FONT_BOLD", f"{HERE}/Poppins-Bold.ttf")
BADGE = os.environ.get("BADGE", f"{HERE}/farm-badge.png")
W, H, FPS, SS = 1080, 1920, 30, 2  # SS = supersampling for smooth lines
INK = (24, 32, 40)
os.makedirs(OUT, exist_ok=True)
work = os.path.join(OUT, "work"); os.makedirs(work, exist_ok=True)
story = json.load(open(STORY))
random.seed(5)


def ease(t):
    t = max(0.0, min(1.0, t)); return 1 - (1 - t) ** 3


def back(t, s=1.7):
    t = max(0.0, min(1.0, t)) - 1; return t * t * ((s + 1) * t + s) + 1


# ---------------- voice ----------------
def tts(text, path, given=None):
    """given = a voice file already made by the bot (e.g. Sarvam's Tarun); else Edge TTS reads the text."""
    if not given:
        subprocess.run([EDGE, "-v", story.get("voice", "te-IN-MohanNeural"), f"--rate={story.get('rate', '+6%')}", "-t", text,
                        "--write-media", path + ".mp3"], check=True, capture_output=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", given or path + ".mp3", "-af",
                    "silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse",
                    "-ar", "44100", "-ac", "1", path], check=True)
    with wave.open(path) as w:
        n = w.getnframes(); data = w.readframes(n)
    samples = struct.unpack(f"<{n}h", data)
    per = 44100 // FPS
    env = [math.sqrt(sum(x * x for x in samples[i:i + per]) / max(1, len(samples[i:i + per]))) / 32768 for i in range(0, n, per)]
    return n / 44100, env, samples


# ---------------- Telugu / any text -> transparent PNG (Chrome) ----------------
def text_png(text, name, size=80, color="#ffffff", stroke="#16351a", width=1000, weight_font="Ramabhadra", bg=None, pad=18):
    html = f"""<!doctype html><meta charset=utf-8><style>@import url('https://fonts.googleapis.com/css2?family=Ramabhadra&display=block');
html,body{{margin:0;background:transparent}}div{{display:inline-block;max-width:{width}px;text-align:center;font-family:{weight_font};font-size:{size}px;
line-height:1.25;color:{color};-webkit-text-stroke:{max(4, size // 8)}px {stroke};paint-order:stroke fill;padding:{pad}px 26px;
{f'background:{bg};border-radius:28px;-webkit-text-stroke:0;' if bg else ''}}}</style><div>{text}</div>"""
    hp = os.path.join(work, name + ".html"); pp = os.path.join(work, name + ".png")
    open(hp, "w").write(html)
    subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars", "--default-background-color=00000000",
                    "--virtual-time-budget=5000", f"--window-size={width + 120},{int(size * 6)}", f"--screenshot={pp}", "file://" + hp],
                   capture_output=True)
    im = Image.open(pp).convert("RGBA")
    box = im.getchannel("A").getbbox()
    return im.crop(box) if box else im


# ---------------- backgrounds ----------------
def gradient(top, bottom, h):
    g = Image.new("RGB", (1, h))
    for y in range(h):
        a = y / (h - 1); g.putpixel((0, y), tuple(int(top[i] * (1 - a) + bottom[i] * a) for i in range(3)))
    return g.resize((W * SS, h))


BG_CACHE = {}


def background(kind):
    if kind in BG_CACHE: return BG_CACHE[kind]
    skies = {"sky": ((120, 196, 245), (214, 238, 252)), "hot": ((255, 170, 80), (255, 226, 160)),
             "dry": ((246, 200, 120), (252, 232, 190)), "green": ((140, 205, 245), (225, 244, 252)), "night": ((40, 60, 110), (90, 120, 170))}
    grounds = {"sky": (122, 178, 80), "hot": (196, 150, 82), "dry": (186, 140, 86), "green": (98, 168, 66), "night": (70, 110, 60)}
    top, bot = skies.get(kind, skies["sky"])
    im = Image.new("RGB", (W * SS, H * SS))
    horizon = int(H * SS * 0.66)
    im.paste(gradient(top, bot, horizon), (0, 0))
    d = ImageDraw.Draw(im)
    g = grounds.get(kind, grounds["sky"])
    d.rectangle([0, horizon, W * SS, H * SS], fill=g)
    # far hills
    for k, (cx, r, c) in enumerate(((0.2, 0.55, 0.92), (0.75, 0.65, 0.86))):
        col = tuple(int(v * c) for v in g)
        d.ellipse([W * SS * (cx - r), horizon - H * SS * 0.06, W * SS * (cx + r), horizon + H * SS * 0.08], fill=col)
    d.rectangle([0, horizon + int(H * SS * 0.02), W * SS, H * SS], fill=g)
    if kind == "dry":  # cracked soil
        rnd = random.Random(3)
        for _ in range(26):
            x, y = rnd.uniform(0, W * SS), rnd.uniform(horizon + 60, H * SS)
            pts = [(x, y)]
            for _ in range(4):
                x += rnd.uniform(-60, 60) * SS; y += rnd.uniform(10, 40) * SS; pts.append((x, y))
            d.line(pts, fill=(140, 100, 60), width=4 * SS)
    if kind in ("green", "sky"):  # crop rows
        for i in range(9):
            y = horizon + 40 * SS + i * 52 * SS
            d.line([(0, y), (W * SS, y + 20 * SS)], fill=tuple(int(v * 0.88) for v in g), width=8 * SS)
    BG_CACHE[kind] = im
    return im


# ---------------- stick figures ----------------
POSES = {  # upper arm / forearm angles (deg, 90 = straight down) for left (L) and right (R) arms; legs
    "idle": dict(L=(110, 100), R=(70, 80)),
    "talk": dict(L=(115, 95), R=(40, -40)),
    "point": dict(L=(110, 100), R=(-5, -10)),
    "pointL": dict(L=(185, 190), R=(70, 80)),
    "worried": dict(L=(-120, 20), R=(-60, 160)),
    "happy": dict(L=(-140, -120), R=(-40, -60)),
    "shrug": dict(L=(150, 220), R=(30, -40)),
    "think": dict(L=(110, 100), R=(60, -120)),
}


def limb(d, a, b_len, ang, w):
    x, y = a
    ex, ey = x + math.cos(math.radians(ang)) * b_len, y + math.sin(math.radians(ang)) * b_len
    d.line([a, (ex, ey)], fill=INK, width=w, joint="curve")
    r = w / 2; d.ellipse([ex - r, ey - r, ex + r, ey + r], fill=INK)
    return ex, ey


SKIN = {"farmer": (198, 134, 66), "expert": (224, 172, 105)}
TOWEL, TOWEL_D = (238, 120, 40), (196, 88, 26)


# Owner's pick (Dec 4 2026): the farmer wears a white kurta when the video is mostly green/sky/night scenes and a green
# shirt when it is mostly dry/hot ones, so he stands out; ONE look for the whole video (characters stay the same in every
# scene). The expert always wears a light blue shirt.
_dry = sum(1 for sc in story["scenes"] if sc.get("bg") in ("hot", "dry"))
FARMER_SHIRT = (90, 160, 90) if _dry > len(story["scenes"]) / 2 else (246, 246, 240)


def shirt_of(char, bg=None):
    return (120, 170, 220) if char == "expert" else FARMER_SHIRT


def figure(d, char, x, y, scale, pose, t, talk, look=1, seed=0, bg="sky"):
    """(x, y) = feet on the ground, in supersampled pixels. A stick figure with a shirt and a proper face."""
    S = scale * SS
    w = int(15 * S)
    sway = math.sin(t * 2.2 + seed) * 4 * S
    bounce = (abs(math.sin(t * 6)) * 18 * S) if pose == "happy" else 0
    hip = (x + sway * 0.3, y - 250 * S - bounce)
    neck = (x + sway, hip[1] - 230 * S)
    shirt = shirt_of(char, bg)
    # legs
    step = math.sin(t * 2.2 + seed) * 3
    for side in (-1, 1):
        knee = limb(d, hip, 130 * S, 90 + side * (12 + step), w)
        limb(d, knee, 125 * S, 90 + side * 6, w)
    # shirt (kurta): a soft trapezoid from the shoulders to below the hips
    d.polygon([(neck[0] - 52 * S, neck[1] + 22 * S), (neck[0] + 52 * S, neck[1] + 22 * S),
               (hip[0] + 60 * S, hip[1] + 28 * S), (hip[0] - 60 * S, hip[1] + 28 * S)], fill=shirt, outline=INK)
    d.line([(neck[0], neck[1] + 22 * S), (neck[0], neck[1] + 85 * S)], fill=INK, width=int(4 * S))  # placket
    # arms (talking arm moves), with short sleeves in the shirt colour
    p = POSES.get(pose, POSES["idle"])
    wave_amp = 18 if pose in ("talk", "happy") and talk > 0.02 else 6
    for side, key in ((-1, "L"), (1, "R")):
        a1, a2 = p[key]
        if look < 0:  # mirror
            a1, a2 = 180 - p["L" if key == "R" else "R"][0], 180 - p["L" if key == "R" else "R"][1]
        osc = math.sin(t * 5 + side + seed) * wave_amp
        sh = (neck[0] + side * 30 * S, neck[1] + 32 * S)
        ang = a1 + (osc if key == ("R" if look > 0 else "L") else osc * 0.25)
        el = limb(d, sh, 105 * S, ang, w)
        limb(d, el, 100 * S, a2 + osc * 1.3, w)
        sx, sy = sh[0] + math.cos(math.radians(ang)) * 45 * S, sh[1] + math.sin(math.radians(ang)) * 45 * S
        d.line([sh, (sx, sy)], fill=shirt, width=int(w * 2.1))
        d.line([sh, (sx, sy)], fill=INK, width=max(1, int(2 * S)))
    # head
    r = 78 * S
    hc = (neck[0], neck[1] - r + 6 * S)
    skin = SKIN.get(char, (255, 255, 255))
    for side in (-1, 1):  # ears
        d.ellipse([hc[0] + side * r - 12 * S, hc[1] - 2 * S, hc[0] + side * r + 12 * S, hc[1] + 26 * S], fill=skin, outline=INK, width=int(5 * S))
    d.ellipse([hc[0] - r, hc[1] - r, hc[0] + r, hc[1] + r], fill=skin, outline=INK, width=w)
    ex = 14 * S * look  # eyes and mouth turn a little towards where the figure looks
    if char == "farmer":  # wrapped head towel above the eyebrows, knot and tail on the back side
        d.chord([hc[0] - r * 1.02, hc[1] - r * 1.05, hc[0] + r * 1.02, hc[1] + r * 0.2], 180, 360, fill=TOWEL, outline=INK, width=int(5 * S))
        for k in range(3):
            yy = hc[1] - r * 0.98 + r * 0.53 * (0.35 + k * 0.22)
            d.arc([hc[0] - r * 0.95, yy - 18 * S, hc[0] + r * 0.95, yy + 28 * S], 200, 340, fill=TOWEL_D, width=int(5 * S))
        kx, ky = hc[0] - look * r * 0.85, hc[1] - r * 0.7
        d.ellipse([kx - 18 * S, ky - 16 * S, kx + 18 * S, ky + 16 * S], fill=TOWEL, outline=INK, width=int(4 * S))
        d.polygon([(kx - look * 10 * S, ky), (kx - look * 52 * S, ky + 30 * S), (kx - look * 34 * S, ky + 46 * S), (kx - look * 4 * S, ky + 14 * S)],
                  fill=TOWEL, outline=INK)
    elif char == "expert":  # green cap with a peak, and glasses
        d.chord([hc[0] - r * 1.02, hc[1] - r * 1.08, hc[0] + r * 1.02, hc[1] + r * 0.1], 180, 360, fill=(40, 150, 70), outline=INK, width=int(5 * S))
        d.rounded_rectangle([hc[0] + (r * 0.1 if look > 0 else -r * 1.5), hc[1] - r * 0.5, hc[0] + (r * 1.5 if look > 0 else -r * 0.1), hc[1] - r * 0.34],
                            radius=int(8 * S), fill=(30, 120, 55), outline=INK, width=int(5 * S))
    ey = hc[1] - 4 * S
    blink = (t * 1.3 + seed) % 3.7 < 0.12
    for side in (-1, 1):
        cx = hc[0] + side * 30 * S + ex
        if blink:
            d.line([(cx - 13 * S, ey), (cx + 13 * S, ey)], fill=INK, width=int(6 * S))
        else:
            d.ellipse([cx - 15 * S, ey - 18 * S, cx + 15 * S, ey + 18 * S], fill=(255, 255, 255), outline=INK, width=int(4 * S))
            d.ellipse([cx - 8 * S + ex * 0.3, ey - 8 * S, cx + 8 * S + ex * 0.3, ey + 10 * S], fill=INK)
            d.ellipse([cx - 4 * S + ex * 0.3, ey - 6 * S, cx + 1 * S + ex * 0.3, ey - 1 * S], fill=(255, 255, 255))
        if char == "expert":  # glasses
            d.ellipse([cx - 22 * S, ey - 22 * S, cx + 22 * S, ey + 22 * S], outline=INK, width=int(4 * S))
        tilt = (8 if pose == "worried" else -2 if pose == "happy" else 0) * side
        d.line([(cx - 14 * S, ey - 30 * S - tilt * S), (cx + 14 * S, ey - 30 * S + tilt * S)], fill=INK, width=int(6 * S))  # brows
    if char == "expert":
        d.line([(hc[0] - 8 * S + ex, ey), (hc[0] + 8 * S + ex, ey)], fill=INK, width=int(4 * S))  # glasses bridge
    d.arc([hc[0] - 8 * S + ex, hc[1] + 8 * S, hc[0] + 8 * S + ex, hc[1] + 24 * S], 20, 160, fill=INK, width=int(4 * S))  # nose
    mx, my = hc[0] + ex, hc[1] + 46 * S
    if char == "farmer":  # thick moustache
        for side in (-1, 1):
            m0 = (mx, hc[1] + 30 * S)
            d.polygon([m0, (mx + side * 18 * S, m0[1] - 8 * S), (mx + side * 36 * S, m0[1] - 4 * S), (mx + side * 46 * S, m0[1] + 6 * S),
                       (mx + side * 34 * S, m0[1] + 4 * S), (mx + side * 18 * S, m0[1] + 8 * S), (mx, m0[1] + 6 * S)], fill=INK)
    if talk > 0.015:
        o = min(1.0, talk * 9)
        d.ellipse([mx - 16 * S, my - (4 + 12 * o) * S, mx + 16 * S, my + (4 + 12 * o) * S], fill=(120, 30, 40), outline=INK, width=int(4 * S))
    elif pose == "worried":
        d.arc([mx - 20 * S, my - 2 * S, mx + 20 * S, my + 20 * S], 200, 340, fill=INK, width=int(6 * S))
    else:
        d.arc([mx - 24 * S, my - 18 * S, mx + 24 * S, my + 10 * S], 20, 160, fill=INK, width=int(6 * S))


# ---------------- props ----------------
def prop(d, im, name, t, a, sc=None):
    """a = appear progress 0..1 (pop-in); sc = the scene (e.g. its "bars" values)."""
    s = back(a) * SS
    if s <= 0.01: return
    if name == "sun":
        cx, cy, r = W * SS * 0.80, H * SS * 0.42, 95 * s
        for k in range(12):
            ang = k * 30 + t * 25
            x1, y1 = cx + math.cos(math.radians(ang)) * r * 1.3, cy + math.sin(math.radians(ang)) * r * 1.3
            x2, y2 = cx + math.cos(math.radians(ang)) * r * 1.75, cy + math.sin(math.radians(ang)) * r * 1.75
            d.line([(x1, y1), (x2, y2)], fill=(255, 150, 20), width=int(14 * s))
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(255, 196, 40), outline=(230, 120, 20), width=int(8 * s))
    elif name == "heat":
        for k in range(4):
            x = W * SS * (0.12 + k * 0.22)
            pts = [(x + math.sin(y / 40 + t * 4 + k) * 18 * SS, H * SS * 0.5 + y) for y in range(0, int(260 * SS), 8)]
            d.line(pts, fill=(255, 255, 255), width=int(5 * SS))
    elif name == "thermo":
        x, y = W * SS * 0.14, H * SS * 0.58
        h = 330 * s; lv = 0.35 + 0.55 * ease(a * 1.0 + (t % 2) * 0.0)
        d.rounded_rectangle([x - 26 * s, y - h, x + 26 * s, y], radius=int(26 * s), fill=(255, 255, 255), outline=INK, width=int(8 * s))
        d.ellipse([x - 46 * s, y - 20 * s, x + 46 * s, y + 72 * s], fill=(230, 40, 40), outline=INK, width=int(8 * s))
        d.rounded_rectangle([x - 12 * s, y - h * lv, x + 12 * s, y + 10 * s], radius=int(12 * s), fill=(230, 40, 40))
    elif name in ("cloud", "rain", "noRain"):
        for j, (cx, cy) in enumerate(((0.5, 0.38), (0.9, 0.35))):
            X, Y = W * SS * cx + math.sin(t * 0.8 + j) * 20 * SS, H * SS * cy
            col = (150, 160, 175) if name == "rain" else (255, 255, 255)
            for dx, dy, r in ((-80, 10, 70), (0, -30, 95), (85, 10, 70), (0, 30, 80)):
                d.ellipse([X + (dx - r) * s, Y + (dy - r) * s, X + (dx + r) * s, Y + (dy + r) * s], fill=col)
            if name == "rain":
                for k in range(7):
                    rx = X + (-110 + k * 36) * s
                    ry = Y + 90 * s + ((t * 600 + k * 70) % 260) * SS
                    d.line([(rx, ry), (rx - 8 * SS, ry + 34 * SS)], fill=(60, 130, 230), width=int(7 * SS))
            if name == "noRain":  # a single drop, crossed out
                dx_, dy_ = X, Y + 150 * s
                d.ellipse([dx_ - 22 * s, dy_ - 10 * s, dx_ + 22 * s, dy_ + 34 * s], fill=(60, 130, 230))
                d.polygon([(dx_ - 18 * s, dy_ + 2 * s), (dx_ + 18 * s, dy_ + 2 * s), (dx_, dy_ - 38 * s)], fill=(60, 130, 230))
                d.line([(dx_ - 45 * s, dy_ - 45 * s), (dx_ + 45 * s, dy_ + 45 * s)], fill=(220, 30, 30), width=int(11 * s))
    elif name == "bars":  # two values side by side, e.g. normal rain 100 vs this year 87 (scene "bars": [{value, label}])
        base = H * SS * 0.62
        vals = [b["value"] for b in (sc or {}).get("bars") or [{"value": 100}, {"value": 87}]][:2]
        top_v = max(max(vals), 1e-6)
        # close numbers (e.g. 2,300 vs 2,369): bars start from a floor so the difference shows
        floor = min(vals) * 0.85 if min(vals) > 0 and min(vals) / top_v > 0.8 else 0
        unit = (sc or {}).get("barsUnit", "%")
        for k, (val, col) in enumerate(zip(vals, ((90, 160, 230), (240, 120, 50)))):
            x = W * SS * (0.30 + k * 0.40)
            hgt = 330 * SS * (0.25 + 0.75 * (val - floor) / max(top_v - floor, 1e-6)) * ease(a * 1.2 - k * 0.15) if floor else 330 * SS * val / top_v * ease(a * 1.2 - k * 0.15)
            d.rounded_rectangle([x - 85 * SS, base - hgt, x + 85 * SS, base], radius=int(18 * SS), fill=col, outline=INK, width=int(7 * SS))
            f = ImageFont.truetype(FONT_BOLD, int(70 * SS))
            if hgt > 40 * SS:
                shown = val * min(1, ease(a * 1.2 - k * 0.15))
                num = f"{shown:,.0f}" if val >= 10 else f"{shown:.1f}"
                d.text((x, base - hgt - 50 * SS), f"Rs {num}" if unit in ("₹", "Rs") else f"{num}{unit}", font=f, fill=INK, anchor="mm")
    elif name in ("wheat", "wheatDry"):
        for k in range(7):
            x = W * SS * (0.10 + k * 0.13); y = H * SS * 0.80
            bend = (22 if name == "wheatDry" else 4) + math.sin(t * 2 + k) * 4
            top = (x + math.sin(math.radians(bend)) * 220 * s, y - math.cos(math.radians(bend)) * 220 * s)
            col = (170, 140, 60) if name == "wheatDry" else (90, 150, 50)
            d.line([(x, y), top], fill=col, width=int(9 * s))
            for g in range(5):
                gx, gy = top[0] - g * 6 * s, top[1] + g * 22 * s
                d.ellipse([gx - 13 * s, gy - 20 * s, gx + 13 * s, gy + 20 * s], fill=(222, 180, 70) if name == "wheatDry" else (210, 190, 80), outline=(140, 100, 30))
    elif name == "millets":
        for k in range(6):
            x = W * SS * (0.12 + k * 0.15); y = H * SS * 0.80
            sway = math.sin(t * 2 + k) * 8 * SS
            top = (x + sway, y - 260 * s)
            d.line([(x, y), top], fill=(70, 150, 50), width=int(10 * s))
            for side in (-1, 1):
                d.line([(x, y - 120 * s), (x + side * 70 * s, y - 170 * s)], fill=(80, 170, 60), width=int(9 * s))
            d.rounded_rectangle([top[0] - 18 * s, top[1] - 70 * s, top[0] + 18 * s, top[1] + 10 * s], radius=int(16 * s), fill=(190, 140, 70), outline=(120, 80, 30), width=int(4 * s))
    elif name == "pulses":
        for k in range(5):
            x = W * SS * (0.14 + k * 0.18); y = H * SS * 0.80
            sway = math.sin(t * 2.4 + k) * 6 * SS
            d.line([(x, y), (x + sway, y - 170 * s)], fill=(60, 140, 50), width=int(9 * s))
            for j in range(3):
                ly = y - (60 + j * 45) * s
                d.ellipse([x + sway * 0.5 - 50 * s, ly - 18 * s, x + sway * 0.5 - 4 * s, ly + 14 * s], fill=(90, 180, 70))
                d.ellipse([x + sway * 0.5 + 4 * s, ly - 18 * s, x + sway * 0.5 + 50 * s, ly + 14 * s], fill=(90, 180, 70))
            d.rounded_rectangle([x + sway - 10 * s, y - 210 * s, x + sway + 10 * s, y - 150 * s], radius=int(9 * s), fill=(120, 170, 60), outline=(60, 110, 40), width=int(3 * s))
    elif name == "drop":
        cx, cy = W * SS * 0.84, H * SS * 0.46 + math.sin(t * 3) * 12 * SS
        d.ellipse([cx - 60 * s, cy - 20 * s, cx + 60 * s, cy + 90 * s], fill=(60, 140, 235), outline=INK, width=int(7 * s))
        d.polygon([(cx - 52 * s, cy + 10 * s), (cx + 52 * s, cy + 10 * s), (cx, cy - 100 * s)], fill=(60, 140, 235))
    elif name == "money":
        for k in range(4):
            x, y = W * SS * 0.80, H * SS * 0.58 - k * 34 * s
            d.rounded_rectangle([x - 120 * s, y - 30 * s, x + 120 * s, y + 30 * s], radius=int(8 * s), fill=(120, 190, 110), outline=(40, 100, 40), width=int(5 * s))
            d.ellipse([x - 22 * s, y - 22 * s, x + 22 * s, y + 22 * s], outline=(40, 100, 40), width=int(5 * s))

    elif name == "paddy":  # rice plants with golden heads
        for k in range(7):
            x = W * SS * (0.08 + k * 0.14); y = H * SS * 0.80
            sway = math.sin(t * 2 + k) * 7 * SS
            for j in (-1, 0, 1):
                tip = (x + j * 30 * s + sway, y - (200 + j * 12) * s)
                d.line([(x, y), tip], fill=(70, 160, 60), width=int(8 * s))
            d.arc([x + sway - 10 * s, y - 250 * s, x + sway + 70 * s, y - 150 * s], 200, 320, fill=(225, 185, 60), width=int(14 * s))
    elif name == "sacks":  # pile of grain sacks
        for k, (dx, dy) in enumerate(((-0.1, 0), (0.1, 0), (0, -0.07))):
            x, y = W * SS * (0.80 + dx * 0.9), H * SS * (0.62 + dy)
            d.rounded_rectangle([x - 85 * s, y - 95 * s, x + 85 * s, y + 70 * s], radius=int(40 * s), fill=(214, 190, 140), outline=INK, width=int(6 * s))
            d.line([(x - 40 * s, y - 95 * s), (x + 40 * s, y - 95 * s)], fill=INK, width=int(6 * s))
            d.line([(x - 30 * s, y - 10 * s), (x + 30 * s, y - 10 * s)], fill=(150, 110, 60), width=int(6 * s))
    elif name == "tractor":
        x, y = W * SS * 0.78 + math.sin(t * 1.5) * 10 * SS, H * SS * 0.62
        d.rounded_rectangle([x - 150 * s, y - 120 * s, x + 60 * s, y], radius=int(14 * s), fill=(220, 50, 40), outline=INK, width=int(7 * s))
        d.rectangle([x - 40 * s, y - 230 * s, x + 60 * s, y - 120 * s], fill=(160, 210, 240), outline=INK, width=int(7 * s))
        for cx, r in ((x - 110 * s, 55 * s), (x + 40 * s, 95 * s)):
            d.ellipse([cx - r, y - r + 40 * s, cx + r, y + r + 40 * s], fill=(50, 50, 50), outline=INK, width=int(7 * s))
            d.ellipse([cx - r * 0.4, y - r * 0.4 + 40 * s, cx + r * 0.4, y + r * 0.4 + 40 * s], fill=(240, 200, 60))
    elif name == "phone":  # a phone with a rupee message (payments, apps, schemes)
        x, y = W * SS * 0.82, H * SS * 0.50 + math.sin(t * 3) * 10 * SS
        d.rounded_rectangle([x - 80 * s, y - 150 * s, x + 80 * s, y + 150 * s], radius=int(24 * s), fill=(40, 44, 52), outline=INK, width=int(7 * s))
        d.rounded_rectangle([x - 64 * s, y - 120 * s, x + 64 * s, y + 110 * s], radius=int(10 * s), fill=(235, 248, 240))
        d.ellipse([x - 42 * s, y - 70 * s, x + 42 * s, y + 14 * s], fill=(60, 170, 90))
        f = ImageFont.truetype(FONT_BOLD, max(8, int(64 * s)))
        d.text((x, y - 28 * s), "Rs", font=f, fill=(255, 255, 255), anchor="mm")
        d.rounded_rectangle([x - 46 * s, y + 40 * s, x + 46 * s, y + 70 * s], radius=int(10 * s), fill=(60, 170, 90))
    elif name == "bug":  # crop pests
        for k in range(3):
            cx = W * SS * (0.74 + k * 0.08) + math.sin(t * 4 + k * 2) * 25 * SS
            cy = H * SS * (0.40 + k * 0.05 + 0.04 * math.sin(t * 3 + k))
            r = 34 * s
            d.ellipse([cx - r, cy - r * 0.7, cx + r, cy + r * 0.7], fill=(70, 120, 40), outline=INK, width=int(5 * s))
            for side in (-1, 1):
                for j in (-1, 0, 1):
                    d.line([(cx + j * 16 * s, cy), (cx + j * 22 * s, cy + side * 46 * s)], fill=INK, width=int(4 * s))
            d.ellipse([cx + r * 0.8, cy - 12 * s, cx + r * 1.3, cy + 12 * s], fill=INK)
    elif name == "cotton":
        for k in range(6):
            x = W * SS * (0.10 + k * 0.16); y = H * SS * 0.80
            sway = math.sin(t * 2 + k) * 6 * SS
            top = (x + sway, y - 200 * s)
            d.line([(x, y), top], fill=(90, 120, 50), width=int(8 * s))
            for dx, dy in ((0, 0), (-40, 50), (40, 60)):
                cx, cy = top[0] + dx * s, top[1] + dy * s
                d.ellipse([cx - 30 * s, cy - 26 * s, cx + 30 * s, cy + 26 * s], fill=(255, 255, 255), outline=(180, 180, 180), width=int(3 * s))


# ---------------- build ----------------
scenes = story["scenes"]
GAP = 0.35
timeline, audio = [], []
t0 = 0.6  # a short silence at the start
for i, sc in enumerate(scenes):
    dur, env, smp = tts(sc["say"], os.path.join(work, f"v{i}.wav"), sc.get("audio"))
    sc["_start"], sc["_dur"], sc["_env"] = t0, dur, env
    audio.append((t0, smp))
    sc["_cap"] = text_png(sc["caption"], f"cap{i}", size=64, width=940) if sc.get("caption") else None
    sc["_big"] = text_png(sc["big"], f"big{i}", size=96, color="#ffd23f", stroke="#4a1d00", width=980) if sc.get("big") else None
    if "bars" in sc.get("props", []) and sc.get("bars") and not sc.get("labels"):  # names under the two bars
        sc["labels"] = [{"text": bar["label"], "x": 0.30 + k * 0.40, "y": 0.655, "size": 46} for k, bar in enumerate(sc["bars"][:2]) if bar.get("label")]
    sc["_labels"] = [(text_png(l["text"], f"lab{i}_{k}", size=l.get("size", 54), color=l.get("color", "#ffffff"), stroke=l.get("stroke", "#1b2a3a"),
                               width=l.get("width", 600)), l) for k, l in enumerate(sc.get("labels", []))]
    t0 += dur + GAP
total = t0 + 0.6
N = int(total * FPS)
print(f"scenes: {len(scenes)}, length {total:.1f}s, frames {N}")
badge = Image.open(BADGE).convert("RGBA").resize((170, 170), Image.LANCZOS) if os.path.exists(BADGE) else None

frames = os.path.join(work, "frames"); os.makedirs(frames, exist_ok=True)
for f in range(N):
    t = f / FPS
    i = max(k for k, sc in enumerate(scenes) if sc["_start"] - GAP <= t or k == 0)
    sc = scenes[i]
    lt = t - sc["_start"]
    im = background(sc.get("bg", "sky")).copy()
    d = ImageDraw.Draw(im)
    for pk, pn in enumerate(sc.get("props", [])):
        prop(d, im, pn, t, (lt + 0.1 - pk * 0.25) / 0.5, sc)
    fi = int(max(0, lt) * FPS)
    for k, who in enumerate(sc.get("who", [])):
        speaking = who["char"] == sc.get("speaker") and 0 <= lt <= sc["_dur"]
        talk = sc["_env"][fi] if speaking and fi < len(sc["_env"]) else 0
        enter = ease((lt + 0.35) / 0.35)
        x = W * SS * who["x"] + (1 - enter) * (W * SS * (0.6 if who["x"] > 0.5 else -0.6))
        pose = who.get("pose", "talk" if speaking else "idle")
        figure(d, who["char"], x, H * SS * who.get("y", 0.82), who.get("scale", 1.0), pose, t, talk, who.get("look", 1), seed=k * 1.7,
               bg=sc.get("bg", "sky"))
    frame = im.resize((W, H), Image.LANCZOS).convert("RGBA")
    # text: big fact (top), labels, caption (bottom), badge
    if sc["_big"] is not None:
        a = back((lt + 0.15) / 0.4)
        if a > 0.02:
            b = sc["_big"]; b2 = b.resize((max(1, int(b.width * a)), max(1, int(b.height * a))), Image.BICUBIC)
            frame.alpha_composite(b2, (int(W / 2 - b2.width / 2), int(330 - b2.height / 2)))
    for k, (img, l) in enumerate(sc["_labels"]):
        a = back((lt - l.get("at", 0.4)) / 0.35)
        if a > 0.02:
            b2 = img.resize((max(1, int(img.width * a)), max(1, int(img.height * a))), Image.BICUBIC)
            frame.alpha_composite(b2, (int(W * l["x"] - b2.width / 2), int(H * l["y"] - b2.height / 2)))
    if sc["_cap"] is not None and lt > -0.1:
        c = sc["_cap"]
        bgc = Image.new("RGBA", (c.width + 40, c.height + 24), (0, 0, 0, 0))
        ImageDraw.Draw(bgc).rounded_rectangle([0, 0, bgc.width, bgc.height], radius=26, fill=(0, 0, 0, 120))
        bgc.alpha_composite(c, (20, 12))
        frame.alpha_composite(bgc, (int(W / 2 - bgc.width / 2), int(560 - bgc.height / 2)))
    if badge is not None:
        frame.alpha_composite(badge, (40, 60))
    # quick fade between scenes
    nxt = [s for s in scenes if 0 < s["_start"] - GAP - t <= 0.12]
    frame.convert("RGB").save(os.path.join(frames, f"{f:05d}.jpg"), quality=92)
    if f % 150 == 0: print(f"  frame {f}/{N}")

# ---------------- audio: voice + soft pops at scene starts ----------------
rate = 44100
buf = [0.0] * int(total * rate)
for start, smp in audio:
    s0 = int(start * rate)
    for j, v in enumerate(smp):
        if s0 + j < len(buf): buf[s0 + j] += v / 32768 * 0.95
for sc in scenes:
    s0 = int(max(0, sc["_start"] - 0.25) * rate)
    for j in range(int(0.12 * rate)):
        tt = j / rate
        if s0 + j < len(buf): buf[s0 + j] += 0.12 * math.sin(2 * math.pi * (900 - 3000 * tt) * tt) * math.exp(-tt * 30)
peak = max(1e-6, max(abs(v) for v in buf))
with wave.open(os.path.join(work, "audio.wav"), "wb") as wf:
    wf.setnchannels(1); wf.setsampwidth(2); wf.setframerate(rate)
    wf.writeframes(b"".join(struct.pack("<h", int(max(-1, min(1, v / peak * 0.9)) * 32767)) for v in buf))
out = os.path.join(OUT, "short.mp4")
subprocess.run(["ffmpeg", "-v", "error", "-y", "-framerate", str(FPS), "-i", os.path.join(frames, "%05d.jpg"), "-i", os.path.join(work, "audio.wav"),
                "-vf", "scale=out_range=tv,format=yuv420p", "-c:v", "libx264", "-crf", "20", "-preset", "medium", "-color_range", "tv",
                "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-c:a", "aac", "-b:a", "160k", "-shortest",
                "-movflags", "+faststart", out], check=True)
print("->", out)
