# Benchmarks: how the numbers were measured, and how to repeat them

Every number in the report and in `demo.html` is read from `bench/results/*.json`. Nothing is typed in by hand:
`scripts/build-report.js` and `scripts/build-demo.js` fill the files from the result files.

## Parallel check for 0.4.0

`node bench/parallel.js ../emet-browser-0.3.0 --batches 5` runs ten independent light CLI processes per
batch, alternating the order of the two versions. Omitting the path runs just the current version.
The script starts its own local fixtures, checks every result and prints one JSON record per batch
and a summary. It measures elapsed time for a group and sums the individual peak RSS readings in MiB.
These peaks can occur at different times and may include shared memory. The original report below
uses a different PSS methodology.

## Method

* **Same machine, same scenarios.** 134 scenario files in `scenarios/dev` against the local sites in
  `fixtures/`: 75 tasks that must succeed and 59 "traps" where an honest tool must report a failure. The 75
  scenarios of 0.1.0 are unchanged (`scenarios/round1` lists them: 44 tasks, 31 traps); 59 were added in 0.2.0
  (a button that does nothing, a server error behind a success message, a control that is covered, …).
* **Cold runs** (`bench/run-bench.js`): every tool runs every scenario as a fresh process. Wall time is spawn to
  exit. Memory is the peak of the summed PSS of the tool's whole process tree, sampled every 40 ms from outside.
* **Warm runs** (`bench/warm.js`): the browser (or the emet process) is started once, every scenario gets fresh
  state (a new browser context, or a new emet engine). Time is per scenario; memory is the peak over the session.
  Run on the 75 scenarios of 0.1.0 (`--set round1`), three repeats for emet and two for each baseline; the
  report shows the median and the range.
* **The previous version on the same scenarios**: `bench/run-bench.js --emet-root <folder of 0.1.0>` runs an
  older copy of emet through the same harness. `scripts/round2.js` puts both next to each other.
* **The baseline runner follows the same rule for a hidden element in an extraction** as emet's own runner
  (reported, not a failure), so that the comparison is about the engine and the action layer only.
* **Baselines** (`bench/baselines/pw-run.js`): plain Playwright calls, one per step, the way agent tooling usually
  drives a browser. A step counts as done when the call returns without an exception. Playwright launches the
  local Chrome; it attaches to Blood Browser and to Lightpanda over their CDP servers. Data is read with emet's
  own in-page `extract()` in every tool, so only the engine and the action layer differ.
* **Token counts** in the tables are exact (`gpt-tokenizer`, `o200k_base`).
* **Isolation**: all tools run inside a network namespace with loopback only (`bench/isolation/isolated.sh`).
  Blood Browser and Lightpanda are pre-release binaries from third parties: they are started as the user
  `nobody` with an empty environment and never get a network.
* **Repeats**: emet's cold run is done three times; `bench/consistency.js` compares outcome, extracted values and
  the final page map of every scenario across the repeats.
* **Long session**: `bench/soak.js` does 600 navigations and 750 actions in one process and samples the heap.
* **Real pages**: `bench/pages.js --set real` compares what each representation contains and how many tokens it
  is. In the build environment only `pypi.org` was reachable, so the real-page set is 7 pages of one site.
* **Blood Browser without Playwright**: two extra measurements use its own command line, because Playwright's
  Node process hides how small and fast it is. `bench/read-only.js` times "give me this page as text" through
  each tool's own command (`blood-browser markdown`, `emet open`, `chrome --dump-dom`).
  `bench/baselines/blood-native.js` sends the trap scenarios through `blood-browser agent --no-llm` with its
  `/click`, `/fill`, `/select`, `/check` commands and records the answer to every command.
* **Feature probe**: `bench/api-probe.js` runs about 340 checks of web platform features in both of emet's
  engines and prints where the light engine differs from Chromium.

## What the false-OK column means

The traps are not a claim that Chrome or Blood Browser "lie". Their engines do what they are told. The false OK
comes from the layer above: `click()` returns without an error whether or not anything happened. A developer who
knows the page can add an assertion after every step; an agent that drives the browser through generic commands
gets "done". emet's action layer checks the effect of every step, in both of its engines.

## Repeat it

```sh
npm install                       # dev dependencies: playwright, gpt-tokenizer, the fixture frameworks
node fixtures/build.js            # only if you change fixtures/apps (built files are included)

# third-party engines (optional), in a folder of their own
mkdir -p ../thirdparty/blood && (cd ../thirdparty/blood && npm install --ignore-scripts @context-dot-dev/blood-browser)
#   Lightpanda: download the Linux binary from its GitHub releases to ../thirdparty/lightpanda/lightpanda
export EMET_THIRDPARTY="$(cd ../thirdparty && pwd)"     # this is also the default location
# Playwright installed somewhere else? export EMET_PLAYWRIGHT=/path/to/node_modules/playwright

for tool in emet-auto emet-chromium pw-chrome pw-blood pw-lightpanda; do
  bench/isolation/isolated.sh node bench/run-bench.js --tool "$tool" --fresh      # needs root for the namespace
done
for tool in emet-light pw-chrome pw-blood pw-lightpanda; do
  bench/isolation/isolated.sh node bench/warm.js --tool "$tool" --set round1 --repeat 3
done
bench/isolation/isolated.sh node bench/read-only.js
bench/isolation/isolated.sh node --experimental-vm-modules bench/baselines/blood-native.js
node bench/summarize.js
node bench/consistency.js emet-auto emet-auto.r2 emet-auto.r3      # after two more runs with --out …r2/r3.json
node --experimental-vm-modules --expose-gc bench/soak.js 600
node scripts/round2.js            # 0.1.0 next to 0.2.0 (needs the --emet-root run)
node scripts/build-report.js && node scripts/build-demo.js
```

Without root, drop `bench/isolation/isolated.sh`; then do not run the third-party binaries against anything
but the local fixtures.

Your own scenarios: put them in a folder with a `manifest.json` like `scenarios/dev/manifest.json` and pass
`--set <folder name under scenarios/>`.
