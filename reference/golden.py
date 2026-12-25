"""Legt de tussenresultaten van de Python-referentie vast in tests/golden.

    git clone https://github.com/lukasronnberg/dartraknare /pad/naar/dartraknare   (commit ca1378f)
    python reference/golden.py /pad/naar/dartraknare
"""
import hashlib, json, sys
from concurrent.futures import ProcessPoolExecutor
from multiprocessing import get_context
from pathlib import Path

REF = Path(sys.argv[1]).resolve()
sys.path[:0] = [str(REF), str(REF / "tests")]
import cv2
import numpy as np
from dartraknare import darts, tip_net
from dartraknare.board import find_board, measure
from dartraknare.calibration import Calibration, calibrate
from dartraknare.tracker import Tracker
from real import hand, moved, pasted

ROOT = Path(__file__).resolve().parent.parent
KAST, TURNS, OUT = ROOT / "tests/fixtures/kast", ROOT / "tests/fixtures/beurten", ROOT / "tests/golden"
META = [json.loads(f.read_text()) for f in sorted(KAST.glob("*.json"))]


def plain(o):
    if isinstance(o, np.ndarray): return o.tolist()
    if isinstance(o, np.generic): return o.item()
    if isinstance(o, dict): return {k: plain(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)): return [plain(v) for v in o]
    return o


def noise(shape, seed):
    """Ruis van -8 tot 8 die in TypeScript precies gelijk na te maken is."""
    i = np.arange(np.prod(shape), dtype=np.uint64) + np.uint64(seed * 7919)
    h = (i * np.uint64(2654435761)) & np.uint64(0xFFFFFFFF)
    h ^= h >> np.uint64(15)
    h = (h * np.uint64(2246822519)) & np.uint64(0xFFFFFFFF)
    h ^= h >> np.uint64(13)
    return ((h & np.uint64(7)).astype(np.int16) + ((h >> np.uint64(8)) & np.uint64(7)).astype(np.int16) + ((h >> np.uint64(16)) & np.uint64(3)).astype(np.int16) - 8).reshape(shape)


def dim(img, percent, seed, shade=False):
    """Donkerder beeld met ruis; `shade` geeft een verloop van links donker naar rechts licht."""
    w = img.shape[1]
    x = img.astype(np.int64) * percent
    x = x * (350 + 650 * np.arange(w) // (w - 1))[None, :, None] // 100000 if shade else x // 100
    return np.clip(x + noise(img.shape, seed) // 2, 0, 255).astype(np.uint8)


def low(img, scale):
    h, w = img.shape[:2]
    small = cv2.resize(img, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
    return cv2.resize(small, (w, h), interpolation=cv2.INTER_CUBIC)


VARIANTS = {
    "origineel": lambda i, s: i, "half": lambda i, s: dim(i, 50, s), "verloop": lambda i, s: dim(i, 80, s, True),
    "derde": lambda i, s: dim(i, 30, s), "px75": lambda i, s: low(i, .75), "px60": lambda i, s: low(i, .6), "px50": lambda i, s: low(i, .5), "spiegel": None,
}


def load(t):
    return [cv2.imread(str(KAST / f"{t['id']}-{k}.jpg")) for k in ("before", "after")]


def cal_of(t):
    return Calibration(np.array(t["to_image"]), 0.0, tuple(t["size"]), tuple(t["radii"]))


def trace(before, after, cal, off):
    """Alles wat find_in_crop onderweg uitrekent."""
    sharp, axes = darts.locate_axes(before, after, cal, off)
    out = {"sharp_sum": float(sharp.sum()), "sharp_count": int((sharp > darts.SHARP).sum()), "axes": []}
    for start, d, tail in axes:
        p = tip_net.chances(before, after, start, d)
        tip, spread, sure = tip_net.find_tip(before, after, start, d)
        out["axes"].append({"start": start, "dir": d, "tail": tail, "argmax": int(p.argmax()), "tip": tip, "spread": spread, "sure": sure})
    return out


def final(before, after, cal, off):
    """find_in_crop met onafgeronde punt."""
    raw = {}
    keep = Calibration.board_points
    def spy(self, px):
        raw["px"], raw["mm"] = np.array(px)[0], keep(self, px)[0]
        return keep(self, px)
    Calibration.board_points = spy
    try:
        d = darts.find_in_crop(before, after, cal, off)
    finally:
        Calibration.board_points = keep
    if d is None:
        return None
    return {"field": d.field, "px": raw["px"], "mm": raw["mm"], "margin": d.margin, "sure": d.sure, "spread": d.spread, "length": d.length, "lean": d.lean, "tail": d.tail}


def throw(k):
    cv2.setNumThreads(1)
    t = META[k]
    b, a = load(t)
    cal, off = cal_of(t), t["box"][:2]
    row = {"id": t["id"], "guess": t["guess"], "sha": [hashlib.sha1(i.tobytes()).hexdigest() for i in (b, a)], "region": darts.region(cal),
           "trace": trace(b, a, cal, off), "swap": darts.is_removal(b, a, cal, off), "swapped": darts.is_removal(a, b, cal, off), "variants": {}}
    small = [cv2.resize(i, None, fx=1 / 3, fy=1 / 3, interpolation=cv2.INTER_AREA) for i in (b, a)]
    row["difference_sum"] = float(darts.difference(*small).sum())
    row["unexplained_sum"] = float(darts.unexplained(*small).sum())
    g = [cv2.cvtColor(i, cv2.COLOR_BGR2GRAY).astype(np.float32) for i in small]
    row["shift"] = cv2.phaseCorrelate(*g)[0]
    row["shift_moved"] = cv2.phaseCorrelate(g[0], cv2.warpAffine(g[1], np.float32([[1, 0, 1.3], [0, 1, -2.4]]), g[1].shape[::-1], borderMode=cv2.BORDER_REPLICATE))[0]
    for n, f in VARIANTS.items():
        if f:
            row["variants"][n] = final(f(b, 1), f(a, 2), cal, off)
        else:
            w = t["size"][0]
            m = np.array([[-1, 0, w - 1], [0, 1, 0], [0, 0, 1.0]]) @ cal.to_image @ np.diag([-1, 1, 1.0])
            row["variants"][n] = final(b[:, ::-1].copy(), a[:, ::-1].copy(), Calibration(m, 0.0, cal.size, cal.radii), [w - off[0] - b.shape[1], off[1]])
    return row


def canvas(crop, size, box):
    full = np.full((size[1], size[0], 3), 120, np.uint8)
    full[box[1]:box[3], box[0]:box[2]] = crop
    return full


def empty(k):
    cv2.setNumThreads(1)
    t = META[k]
    full = canvas(load(t)[0], t["size"], t["box"])
    b, c = find_board(full), calibrate(full)
    v = c.view()
    return {"id": t["id"], "board": [b.cx, b.cy, b.major, b.minor, b.angle, b.score], "measure": measure(full, b), "to_image": c.to_image, "error_mm": c.error_mm, "radii": c.radii, "camera": v and v[0],
            "dim": (lambda c: c and {"to_image": c.to_image, "error_mm": c.error_mm})(calibrate(dim(full, 50, 1)))}


def scenes():
    meta = json.loads((TURNS / "154516.json").read_text())
    x0, y0, x1, y1 = meta["box"]
    EMPTY, ONE, TWO, THREE = [canvas(cv2.imread(str(TURNS / f"154516-{i}.jpg")), meta["size"], meta["box"]) for i in range(4)]
    cal = calibrate(EMPTY)
    tip = cal.image_points([[-89.3, -62.6]])[0]
    outside = lambda img, mm: pasted(img, EMPTY, ONE, cal.image_points([mm])[0] - tip)
    ring = lambda img, deg=0.45: moved(cal, img, 178, 235, deg)
    wall = outside(EMPTY, (-260, 0))
    shadow = TWO.copy()
    shadow[:, :800] = (shadow[:, :800] * 0.7).astype(np.uint8)
    made = {"wall": wall, "wall2": outside(wall, (-235, 110)), "one_wall": outside(ONE, (-260, 0)), "two_wall": outside(TWO, (-260, 0)),
            "ring": ring(EMPTY), "ring_one": ring(ONE), "ring_two": ring(TWO), "ringb": ring(EMPTY, -.45), "ringb_one": ring(ONE, -.45),
            "hand1": hand(TWO, 500), "hand2": hand(TWO, 900), "hand3": hand(TWO, 1200), "shadow": shadow, "dark": (TWO * 0.8).astype(np.uint8),
            "ring_left": pasted(ring(EMPTY), ONE, TWO, (0, 0))}
    for n, i in made.items():
        cv2.imwrite(str(OUT / "scenes" / f"{n}.jpg"), i[y0:y1, x0:x1], [cv2.IMWRITE_JPEG_QUALITY, 92])


SCENARIOS = {
    "beurt": [["0", 15], ["1", 20], ["2", 20], ["3", 20], ["hand1", 1], ["hand2", 1], ["2", 20], ["1", 20], ["0", 20], ["1", 20]],
    "muur": [["0", 15], ["wall", 90], ["wall2", 90], ["wall", 90], ["0", 90], ["1", 20]],
    "muur_en_bord": [["0", 15], ["1", 20], ["one_wall", 90], ["wall", 90], ["0", 90]],
    "ring_scheef": [["0", 15], ["1", 20], ["2", 20], ["ring", 90], ["ring", 90], ["ring_one", 20], ["ring", 90]],
    "ring_scheef_drie": [["0", 15], ["1", 20], ["2", 20], ["3", 20], ["ring_two", 90], ["ring_one", 90], ["ring", 90]],
    "pijl_blijft": [["0", 15], ["1", 20], ["2", 20], ["ring_two", 150], ["ring_left", 150]],
    "hand_schaduw": [["0", 15], ["1", 20], ["2", 20], ["hand1", 100], ["hand2", 100], ["hand3", 100], ["shadow", 100], ["dark", 100]],
    "stuiter": [["0", 15], ["ring", 120], ["ringb", 120], ["ringb_one", 20], ["ringb", 90]],
    "start_met_pijlen": [["3", 15], ["2", 15], ["1", 15], ["0", 15], ["1", 15]],
}


def scenario(name):
    cv2.setNumThreads(1)
    meta = json.loads((TURNS / "154516.json").read_text())
    def frame(n):
        p = TURNS / f"154516-{n}.jpg" if n.isdigit() else OUT / "scenes" / f"{n}.jpg"
        return canvas(cv2.imread(str(p)), meta["size"], meta["box"])
    cal = calibrate(frame("0"))
    steps = SCENARIOS[name]
    t = Tracker(cal, frame(steps[0][0]))
    x0, y0, x1, y1 = t.box
    seed, log = 0, []
    # Vier ruispatronen om de beurt: genoeg om stilstaand beeld te laten leven.
    pats = [noise((y1 - y0, x1 - x0, 3), s) // 3 for s in range(4)]
    for n, count in steps:
        base = frame(n)
        fs = []
        for p in pats:
            f = base.copy()
            f[y0:y1, x0:x1] = np.clip(base[y0:y1, x0:x1].astype(np.int16) + p, 0, 255)
            fs.append(f)
        events = []
        for _ in range(count):
            e = t.update(fs[seed % 4])
            seed += 1
            if e:
                events.append([seed, e[0], e[1].field if e[0] == "dart" else e[1], e[1].mm if e[0] == "dart" else None])
        log.append({"scene": n, "count": count, "events": events, "status": t.status})
    return {"name": name, "box": t.box, "to_image": cal.to_image, "steps": log}


def save(name, data):
    (OUT / name).write_text(json.dumps(plain(data), indent=1) + "\n")


PARTS = {"worpen": (throw, range(len(META))), "kalibratie": (empty, range(0, len(META), 3)), "beurten": (scenario, SCENARIOS)}


if __name__ == "__main__":
    # Los te draaien: scenes eerst, daarna worpen, kalibratie en beurten naast elkaar.
    (OUT / "scenes").mkdir(parents=True, exist_ok=True)
    chosen = sys.argv[2:] or ["scenes", *PARTS]
    if "scenes" in chosen:
        scenes()
    with ProcessPoolExecutor(4, mp_context=get_context("spawn")) as pool:
        for part in chosen:
            if part in PARTS:
                work, items = PARTS[part]
                save(f"{part}.json", list(pool.map(work, items)))
    print(cv2.__version__, np.__version__, *chosen)
