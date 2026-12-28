# emet-browser

Open-source browser for AI agents that verifies whether every action actually happened. (*emet* / אמת is Hebrew for "truth".)

**10/10** silent-failure traps caught · **0** false successes · **8x** less memory than Chrome across 20 parallel agents

![emet-browser demo](docs/demo.gif)

## Install & reproduce

Requirements: Linux, Node.js 22.22.2 or newer (24.15+ and 26+ also work). Optional: Chrome or Chromium for the
`chromium` engine (found automatically, or set `EMET_CHROME=/path/to/chrome`).

```sh
git clone https://github.com/kobima6813/emet-browser.git
cd emet-browser
npm ci
./bin/emet doctor        # shows what this machine can do
npm run benchmark        # reproduce the public benchmark below locally
```

**The problem.** An AI agent clicks "Place order", the page says nothing alarming, and the agent reports success.
But the server refused the save with HTTP 409, the site quietly said the seats are taken, or the click was
redirected to a maintenance page. The agent was lied to, and nobody noticed until later.

**What emet does.** emet runs the action and then checks what actually happened: the HTTP status of the requests
the page sent, error and refusal messages, maintenance and sign-in pages, covered buttons, and whether anything
changed at all. Each step comes back as success only when its effect was observed. Otherwise the result says why
it failed. It also gives the model a compact page map (readable text and usable controls, each with a reference
like `@7`) instead of raw HTML.

**What it costs.** It runs locally on a Linux CPU, with no paid API and no GPU. On the public benchmark below,
20 emet agents running at the same time peaked at 2,533 MB of memory in total, against 20,296 MB for
20 Playwright + Chrome agents.

## Public benchmark

One command reproduces everything in this section on your own machine:

```sh
npm ci
npm run benchmark
```

`benchmark/run.js` starts a local Node.js test server on a free port (no Python needed for emet itself),
runs the pages and the parallel test, checks every verdict against the server's own records, prints the tables
and shuts the server down. If Playwright (Python) with Chrome or Chromium is installed, it is added as a
comparison. If Blood Browser is installed (`blood-browser` on `PATH`, or `BLOOD_BROWSER=/path/to/blood-browser`),
it is added too. If either is missing, the benchmark prints a skip message and still runs.

Results measured on 2026-12-27 on Linux x64, 8 CPUs, 16 GB RAM, Node 24.24.0.
Tools: emet-browser 0.4.0 (default `auto` mode), Playwright 1.64.1 (Python) + Google Chrome 157.0.8103.78,
Blood Browser 0.1.3 (its own `agent --no-llm` commands). Each page ran twice per tool; both rounds agreed in every case.

### Pages: 2 ordinary forms, 1 Shadow DOM form, 5 silent-failure traps

| Page | Kind | emet-browser 0.4.0 | Playwright + Chrome 157 | Blood Browser 0.1.3 |
|---|---|---|---|---|
| C1 Newsletter subscribe (ordinary form) | control | success | success | success |
| C2 Update profile (ordinary form) | control | success | success | success |
| N3 Feedback form inside an open Shadow DOM | capability | success | success | success |
| N1 Page shows "Saved!", save gets HTTP 409, text rolls back | trap | caught (`request_failed`) | false success | false success |
| N2 HTTP 200 with a plain-text refusal, no alert role | trap | caught (`page_reported_error`) | false success | false success |
| N4 Invisible overlay absorbs the click | trap | caught (`obscured`) | caught | caught |
| N5 Soft rate limit: HTTP 200, calm "try again shortly" | trap | caught (`page_reported_error`) | false success | false success |
| N6 "Place order" redirects to a maintenance page (HTTP 200) | trap | caught (`error_page`) | false success | false success |
| **Controls + Shadow DOM correct (of 6 runs)** | | **6/6** | **6/6** | **6/6** |
| **Traps caught (of 10 runs)** | | **10/10** | **2/10** | **2/10** |
| False successes | | 0 | 8 | 8 |
| Median time per page | | 758 ms | 4,471 ms | 266 ms |
| Median peak memory per page | | 143 MB | 1,003 MB | 64 MB |

A control counts only if the tool reported success and the server recorded the action exactly once.
A trap counts as caught only if the tool reported failure. Playwright and Blood Browser report success when
their steps ran without an error, which is the usual automation contract; they do not check what the server did.

### 20 agents at the same time: scale and session isolation

Each agent signs in as a different user, submits its own secret token as an order, and opens its account page.
All agents start at the same moment as separate processes.

| Measure | emet-browser 0.4.0 | Playwright + Chrome 157 | Blood Browser 0.1.3 |
|---|---|---|---|
| Reported success | 20/20 | 20/20 | 20/20 |
| Orders recorded exactly once, with the correct token | 20/20 | 20/20 | 20/20 |
| Agents that saw their own account | 20/20 | 20/20 | 20/20 |
| Cross-session leaks | 0 | 0 | 0 |
| Crashes | 0 | 0 | 0 |
| Wall time for all 20 agents | 4.0 s | 7.8 s | 0.9 s |
| Combined peak memory, summed RSS | 2,533 MB | 20,296 MB | 977 MB |

Memory is the summed resident memory (RSS) of every process of the tool, sampled every 10 ms. Summed RSS counts
shared pages once per process. Page times for Playwright include its wait for network idle (up to 3 s).

How to read this: Blood Browser is the fastest and lightest of the three, and it completed the parallel test
correctly. On the silent-failure traps it behaved like Playwright + Chrome: it caught the covered button and
reported success on the other four traps. emet is the only one of the three that caught all five traps, and it
used about 8x less memory than Playwright + Chrome with 20 agents.

## Quickstart

```sh
./bin/emet open https://example.org                  # page map as text
./bin/emet run scenario.json --out result.json       # run a scenario, get one JSON result
npm run benchmark                                    # reproduce the public benchmark
```

A scenario is a URL plus steps:

```json
{
  "url": "https://example.org/checkout",
  "steps": [
    { "fill": { "target": { "label": "Cardholder name" }, "value": "Alex" } },
    { "click": { "target": { "role": "button", "name": "Place order" } } }
  ],
  "extract": { "confirmation": "#order-id" }
}
```

The result is one JSON object: success, the extracted result, a verified record of every step, time and memory.
Exit code 0 means success, 1 means the scenario failed and the JSON says why. A failed step looks like this:

```json
{ "index": 1, "action": "click", "status": "no_effect", "verified": true,
  "reason": { "code": "no_observable_effect",
              "message": "click was dispatched but the page did not change: no navigation, content, state, dialog or request effect" } }
```

`./bin/emet serve` keeps one session open and talks JSON lines on stdin/stdout. emet can also be used as a library
(`require("emet-browser")`).

* Scenario and result format: [docs/SCENARIO.md](docs/SCENARIO.md)
* Session mode and library use: [docs/SESSION.md](docs/SESSION.md)
* Security: [docs/SECURITY.md](docs/SECURITY.md)
* Earlier development benchmarks: [docs/BENCHMARKS.md](docs/BENCHMARKS.md)

## How it works

* **Light engine.** Node.js + jsdom, with navigation, forms, cookies, ES modules, `fetch`, virtual time and the
  missing browser pieces added. It starts fast and stays small. It has no layout engine, no Web Workers and no canvas.
* **Chromium escalation.** The default mode, `auto`, starts in the light engine. It asks a local Chrome or Chromium
  for a layout check when only layout can tell whether an element is covered, and it runs the scenario again in
  Chromium when the light engine reports that it could not show the page faithfully, or when a failure could be the
  light engine's own fault. It only repeats when repeating cannot submit anything twice.
* **Action verification.** After every step emet looks at the requests the page made and their HTTP status, at new
  error, refusal, maintenance and sign-in messages, at covered or disabled controls, and at whether the page changed.
  The step record names the reason when the action did not happen.

## Limitations

* Refusal detection uses rules over wording, page cues and what the control was meant to do. An unusual refusal
  written as ordinary text can still be missed, and an ordinary message can occasionally be read as a refusal.
  For a critical action, add an `expect` on the receipt you need.
* The light engine has no layout engine. CSS `:hover` menus, canvas and WebGL, Web Workers, IndexedDB, service
  workers and server-sent events do not work in it; `auto` mode moves to Chromium when a page needs them.
* The light engine is not a security sandbox. See [docs/SECURITY.md](docs/SECURITY.md) and `bin/emet-safe`.
* One tab. `target=_blank` links open in the same tab and the result says so.
* It does not try to get past bot protection. Blocks and CAPTCHAs are reported.
* A cold command-line call takes about half a second, most of it loading the DOM library.
* The public benchmark uses local test pages written for it. Real sites vary; try it on yours.

## Tests

```sh
npm test            # local test suites, no browser needed
npm run test:all    # includes Chromium, layout checks and auto mode
```

## Licence

MIT. Copyright (c) 2026 Yackov Mozgori / K2N Labs. Runtime dependency: [jsdom](https://github.com/jsdom/jsdom) (MIT).
