"""Zet tip_net.npz om naar public/tip-net.bin: kop (lengte + JSON) en daarna float32 little endian."""
import json, struct, sys
from pathlib import Path
import numpy as np

nets, blob, at = {}, [], 0
with np.load(Path(sys.argv[1]) / "dartraknare/tip_net.npz") as f:
    for k in f.files:
        a = f[k].astype("<f4")
        nets[k] = {"shape": list(a.shape), "at": at}
        blob.append(a.tobytes()); at += a.size
        print(k, f[k].dtype, a.shape) if k[0] == f.files[0][0] else None
head = json.dumps(nets).encode()
head += b" " * (-(len(head) + 4) % 4)
(Path(__file__).parent.parent / "public/tip-net.bin").write_bytes(struct.pack("<I", len(head)) + head + b"".join(blob))
