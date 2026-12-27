# Security: what is protected and what is not

Short version: the **network stack** is the proven one (Node's OpenSSL through undici, or Chromium's own).
The **light engine is not a sandbox**. For pages you do not trust, use `--engine chromium`, or `emet-safe`, or
run emet inside a container.

## Network and TLS

* Light engine: HTTP and TLS are done by Node (undici + OpenSSL) with normal certificate verification. No custom
  TLS code. Certificate checks are never turned off.
* Chromium engine: Chromium's own network stack.
* An honest user agent: both engines add an `Emet/<major.minor>` token (`Emet/0.4`). There is no fingerprint spoofing and no attempt
  to get around bot protection. A block page or a CAPTCHA is detected and reported as `blocked_page`.
* The Chromium engine starts with a fresh profile in which the browser's own background services are off. Without
  that, Chrome downloads a spell-check dictionary from a Google host when a field is typed into, and sends a
  password leak check when a login form is submitted (both seen in Chrome's network log during development).
  With the profile emet writes, the network log shows only requests the page itself makes.

## What a web page cannot do (both engines)

Checked by `test/security.test.js`, which loads an attacking page and looks at what it got:

* read local files: `file:` URLs are refused for `fetch`, XHR, `import`, `<script>`, `<iframe>`, `<link>` unless
  the document itself is a local file opened with `allow_file`
* read another site's data: `fetch` and XHR follow the browser's CORS rules, including requests with cookies and
  preflight for requests that are not "simple" (so nothing state-changing is sent to another site unasked)
* read another site through a frame: the light engine does not load frames from another origin at all (jsdom
  has no wall between a page and its frames); the fidelity report lists them and the Chromium engine can be used
* reach Node's module loader: `import()` in page code compiled by the host (inline handlers, `javascript:` URLs,
  string timers) is refused; `import("node:fs")` and `import("file:…")` never load
* move the tab to a `data:` URL or to a local file

### Synchronous requests (0.2.0)

In 0.1.0 a synchronous `XMLHttpRequest` of the light engine ran in a helper thread that knew none of the rules
above: a page could read local files with it, and the request went out without the page's cookies, user agent,
proxy and block list. Since 0.2.0 synchronous requests run in emet's own helper thread under the same rules as
every other request: only `http:`, `https:` and `data:` are answered (also after a redirect), the block list
and the proxy apply, the request is written to the request log, and the wait is bounded. A cross-site request
with a JSON body gets the preflight a browser would send, in both the synchronous and the asynchronous form.
`test/security.test.js` runs every attack in both forms.

### The layout check (0.2.0)

In `auto` mode the light engine may ask the installed browser whether an element is covered. The browser gets a
copy of the page as it is at that moment, without scripts, event handlers and frame sources, under a content
security policy that forbids scripts. It may fetch style sheets, fonts and images with `GET`; every other
request is refused. The page's own scripts never run a second time and nothing is submitted.

## What the light engine does not protect against

Page scripts run inside the Node process, in a V8 context created by jsdom. jsdom states that this is not a
security boundary, and that is true here as well:

* jsdom's DOM functions are ordinary Node functions. Before hardening, a page could write
  `document.createElement.constructor("return process")()` and get Node's `process` object.
  The command line closes this route at startup (`src/light/harden.js` replaces `.constructor` on the host's
  function prototypes). That removes the known one-line escapes; it does not make the context a sandbox.
  A page that finds another way into the host realm can do whatever the emet process can do.
* There is no private-network protection: a page may send requests to `localhost` or to addresses inside your
  network, as in an ordinary browser. CORS stops it from reading most answers; it does not stop the request.

So the honest rule: **the light engine is for pages you would be willing to open with any scraping library.**

## `emet-safe`: the light engine with seat belts

`bin/emet-safe` takes the same commands as `emet`. The process that runs page scripts gets:

1. Node's permission model: file reads only from emet's folder and the scenario file, writes only to a private
   work folder, no child processes, no worker threads, no native add-ons;
2. an emptied environment (no keys or tokens from your shell);
3. when started as root: the unprivileged user `nobody`.

A page that needs the full browser is handed to a second, ordinary process that only drives Chromium.

Measured in this configuration (code already inside the host realm, simulated): reading `/etc/passwd`,
`/etc/shadow` and `~/.ssh` is denied, writing into emet's folder is denied, starting a process or a worker is
denied, only `PATH` and `HOME` are visible in the environment.

Node's documentation says the permission model "does not provide security guarantees in the presence of
malicious code". Treat `emet-safe` as much harder to abuse, not as proof.

In `emet-safe` the light stage cannot start helper threads. A page that makes a synchronous request there gets a
network error, the run is marked as not fit for the light engine, and the browser stage takes over.

## Stronger isolation

* `--engine chromium` as a normal (non-root) user: page scripts run in Chromium's sandboxed renderer.
  As root, Chromium refuses to start with its sandbox and emet passes `--no-sandbox`; avoid running as root.
* A container or VM around emet, with no secrets mounted, is the right answer for hostile content.

## Replays never submit twice

In `auto` mode a scenario may be run a second time in Chromium. That happens only when the first run sent no
request other than GET / HEAD / OPTIONS. The second run starts with a fresh profile (no cookies of the first).
