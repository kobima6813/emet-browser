#!/usr/bin/env python3
"""Playwright + Chrome/Chromium baseline for the emet public benchmark.
Reads one scenario (emet scenario format, already resolved) as JSON on stdin and prints one JSON object.
Contract: the usual automation contract. success = every step ran without an error or timeout.
No check is made of what the server or the page said afterwards."""
import sys, json, time, os, shutil
from playwright.sync_api import sync_playwright

T = 6000
sc = json.load(sys.stdin)

def chrome_path():
    for c in [os.environ.get("EMET_CHROME"), "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable",
              "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"]:
        if c and os.path.exists(c):
            return c
    for n in ["google-chrome", "chromium", "chromium-browser"]:
        w = shutil.which(n)
        if w:
            return w
    return None

def target(s):
    t = s.get("target", s)
    if isinstance(t, dict) and "target" in t:
        t = t["target"]
    return t

def loc(page, t):
    if isinstance(t, str):
        return page.locator(t)
    if "css" in t: return page.locator(t["css"])
    if "role" in t: return page.get_by_role(t["role"], name=t.get("name"), exact=True) if t.get("name") else page.get_by_role(t["role"])
    if "label" in t: return page.get_by_label(t["label"])
    if "text" in t: return page.get_by_text(t["text"])
    raise ValueError("bad target %r" % t)

def norm(s):
    if "action" in s: return s
    k = [k for k in s.keys() if k not in ("optional",)][0]
    v = s[k]
    d = {"action": k}
    if isinstance(v, dict): d.update(v)
    elif k == "goto": d["url"] = v
    else: d["value"] = v
    return d

def extract(page, q):
    if isinstance(q, str): q = {"css": q}
    try:
        if "css" in q:
            l = page.locator(q["css"])
            return l.first.inner_text().strip() if l.count() else None
        if q.get("page_text"): return page.inner_text("body")
        if q.get("url"): return page.url
    except Exception:
        return None
    return None

res = {"tool": "playwright-chrome", "success": False, "steps": [], "result": {}}
t0 = time.time()
exe = chrome_path()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=exe, headless=True) if exe else p.chromium.launch(headless=True)
    res["browser_version"] = b.version
    ctx = b.new_context()
    page = ctx.new_page()
    page.set_default_timeout(T)
    ok, fail = True, None
    steps = ([{"action": "goto", "url": sc["url"]}] if sc.get("url") else []) + [norm(s) for s in sc.get("steps", [])]
    for i, s in enumerate(steps):
        a = s["action"]
        rec = {"index": i, "action": a, "status": "ok"}
        try:
            if a == "goto":
                page.goto(s["url"], timeout=30000)
                page.wait_for_load_state("load")
            elif a == "click":
                loc(page, target(s)).click(timeout=T)
            elif a in ("fill", "type"):
                loc(page, target(s)).fill(s["value"], timeout=T)
            elif a == "press":
                page.keyboard.press(s.get("key") or s.get("value"))
            else:
                raise RuntimeError("unsupported action " + a)
            page.wait_for_timeout(150)
        except Exception as e:
            rec["status"] = "error"; rec["error"] = str(e).splitlines()[0][:200]
            ok = False; fail = rec
        res["steps"].append(rec)
        if not ok: break
    try: page.wait_for_load_state("networkidle", timeout=3000)
    except Exception: pass
    for k, q in (sc.get("extract") or {}).items():
        res["result"][k] = extract(page, q)
    try:
        res["final_url"] = page.url
        res["body_text"] = page.inner_text("body")[:3000]
    except Exception: pass
    res["success"] = ok
    res["failure"] = fail
    b.close()
res["wall_ms"] = round((time.time() - t0) * 1000, 1)
print(json.dumps(res))
