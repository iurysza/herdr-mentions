#!/usr/bin/env python3
"""Time card pictures end to end (process start to exit): one --shot per page, as before, against one --shots batch.

  python3 bench/browser-shots.py [--cards 12] [--rounds 5] [--home DIR] [--keep DIR] <folder of .html files>

--home DIR runs with another HOME, only for builds that start Chrome with the mock keychain: others pop up a macOS dialog."""
import argparse, os, pathlib, statistics, subprocess, tempfile, time
a = argparse.ArgumentParser(); a.add_argument("folder"); a.add_argument("--cards", type=int, default=12)
a.add_argument("--rounds", type=int, default=5); a.add_argument("--home"); a.add_argument("--keep"); a.add_argument("--daemon")
a.add_argument("--only", choices=["shot", "shots"]); o = a.parse_args()
js = o.daemon or str(pathlib.Path(__file__).parent.parent / "mod/mentions/browserd.mjs")
if o.home and not all(f in open(js).read() for f in ("--use-mock-keychain", "--password-store=basic")):
    raise SystemExit("refusing --home: this build starts Chrome without the mock keychain, so macOS would show a keychain dialog")
node = subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip()
env = dict(os.environ, **({"HOME": os.path.abspath(o.home)} if o.home else {}))
pages = sorted(pathlib.Path(o.folder).expanduser().resolve().rglob("*.html"))[-o.cards:]
size = ["--width", "640", "--height", "400"]
def shot(d):
    return sum(subprocess.run([node, js, "--shot", "--url", p.as_uri(), "--out", f"{d}/a{i}.png", *size], env=env, capture_output=True).returncode == 0 for i, p in enumerate(pages))
def shots(d):
    r = subprocess.run([node, js, "--shots", *size, *[x for i, p in enumerate(pages) for x in (p.as_uri(), f"{d}/b{i}.png")]], env=env, capture_output=True, text=True)
    return r.stdout.count("ok ")
for name, f in (("shot", shot), ("shots", shots)):
    if o.only and o.only != name: continue
    t = []
    with tempfile.TemporaryDirectory() as d:
        for r in range(o.rounds + 1):  # the first is a warm-up
            s = time.time(); n = f(o.keep or d); t.append(time.time() - s)
    t = t[1:]
    print(f"{name:6} {n}/{len(pages)} pages  median {statistics.median(t):.2f}s  min {min(t):.2f}  max {max(t):.2f}", flush=True)
