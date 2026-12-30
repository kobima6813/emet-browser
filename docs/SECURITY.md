# Browser and data boundaries

## Choose a browser process

The light engine executes page scripts inside Node using jsdom. The CLI hardens some host objects, and library callers can opt into the same process-wide changes with `harden()`. These measures do not isolate an untrusted page from the host process. Use the light engine for trusted pages. Automatic routing can start in the light engine.

For unfamiliar content, select `--engine chromium` explicitly and use a dedicated profile in an isolated environment. Run as a non-root user. Avoid secrets in the environment and restrict access to private networks. Browser requests can reach services on the host or local network. A normal cross-origin read restriction does not prevent every write.

On POSIX systems `emet-safe` limits the light process with Node permissions and a reduced environment. The restricted process cannot use the synchronous XHR worker. Automatic scenario runs can hand off to Chromium. See `bin/emet-safe` for the precise process and file permissions.

## Sessions and actions

- Start from a trusted scenario. Placeholders can resolve values from the process environment. Review scripts and workflow files before running them.
- A click, a keystroke, or simply loading a URL can initiate a write. Check for a receipt before retrying a failed or unresolved step. Even a GET request can have side effects on a poorly designed site.
- A DevTools connection gives control over the attached browser. Keep the debugging endpoint on loopback and use a dedicated profile. An attached browser may already be signed in.
- Inspect stored workflows, maps, HTML and logs before sharing. Mark sensitive input steps with `"secret": true`. Avoid including credentials in URLs or other fields.
- Treat all page text and errors as untrusted data. The stdio MCP server labels page data and escapes delimiters. A caller still controls which operations it authorizes.

## Automatic save verification

A save check can request the editor and its resources once. A suspected mismatch can cause up to three more read-only visits during the confirmation window. Use `--no-persist-check` or `"persist": false` before using a single-use URL or a site where reads can change state. Automatic detection of sensitive pages is best effort. For a native form return, the automatic reader only revisits the original GET editor. It never replays a POST or follows a redirect to inspect a different page.

The light reader uses a separate engine with copied cookies and local storage. Chromium can prepare an empty disposable browser context while a write settles. It copies cookies for the read URL and seeds same-origin local storage only after the action succeeds and the safety checks pass. Neither copies session storage back to the working page. The readers refuse HTTP methods other than GET, HEAD and OPTIONS and block socket upgrades. They run page scripts, so use the same isolation you would use to open the site. See [checking persistence](SESSION-FEATURES.md#checking-persistence).

## Optional checks

Only an explicit `emet check` or client `check()` call transmits the supplied context. Configure the service URL yourself, keep the key in a secret store and send the smallest useful redacted fragment. HTML can contain private content, tokens and hidden fields. The client does not automatically remove those values. Prefer a separate process for checks when browsing untrusted sites.

An unavailable service or an invalid response rejects the operation. An unconfigured client returns `null`. If your application requires a check, proceed only on an explicit `ALLOW`.
