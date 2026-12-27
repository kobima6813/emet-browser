"use strict";
/*
 * Real ES modules for the light engine, built on node:vm SourceTextModule (needs --experimental-vm-modules).
 * One loader per window. Graph loads are serialized so two entry scripts never link the same module concurrently.
 */
const vm = require("node:vm");

const JS_TYPES = /^(text|application)\/(x-)?(javascript|ecmascript|jscript|livescript)\b/i;

class ModuleLoader {
  /**
   * @param {object} o
   * @param {object} o.window            jsdom window (page realm)
   * @param {object} o.context           contextified global (document._globalObject)
   * @param {(url:string, referrer:string)=>Promise<{status:number, body:Uint8Array, url:string, contentType:string}>} o.fetch
   * @param {(err:any, where:string)=>void} o.onError
   * @param {(n:number)=>void} o.onPending  called with +1/-1 while graphs load/evaluate (for quiescence tracking)
   */
  constructor({ window, context, fetch, onError, onPending }) {
    this.window = window;
    this.context = context;
    this.fetch = fetch;
    this.onError = onError;
    this.onPending = onPending || (() => {});
    this.cache = new Map(); // key -> Promise<vm.Module>
    this.importMap = { imports: {}, scopes: {} };
    this.queue = Promise.resolve();
    this.inlineSeq = 0;
    this.baseOf = new WeakMap(); // module -> URL used for import.meta.url and relative resolution
    this.stats = { modules: 0, failed: 0 };
  }

  addImportMap(text, baseURL) {
    try {
      const map = this.window.JSON.parse(text);
      const norm = (obj) => {
        const out = {};
        for (const [k, v] of Object.entries(obj || {})) {
          if (typeof v !== "string") continue;
          try {
            out[k] = new URL(v, baseURL).href;
          } catch {
            /* ignore invalid address */
          }
        }
        return out;
      };
      Object.assign(this.importMap.imports, norm(map.imports));
      for (const [scope, entries] of Object.entries(map.scopes || {})) {
        let key;
        try {
          key = new URL(scope, baseURL).href;
        } catch {
          continue;
        }
        this.importMap.scopes[key] = Object.assign(this.importMap.scopes[key] || {}, norm(entries));
      }
    } catch (e) {
      this.report(e, "importmap");
    }
  }

  resolve(specifier, referrerURL) {
    const tryMap = (table) => {
      if (!table) return null;
      if (Object.prototype.hasOwnProperty.call(table, specifier)) return table[specifier];
      let best = null;
      for (const key of Object.keys(table)) {
        if (key.endsWith("/") && specifier.startsWith(key) && (best === null || key.length > best.length)) best = key;
      }
      return best === null ? null : table[best] + specifier.slice(best.length);
    };
    const isURLLike = /^(\.{0,2}\/|[a-zA-Z][a-zA-Z0-9+.-]*:)/.test(specifier);
    let asURL = null;
    if (isURLLike) {
      try {
        asURL = new URL(specifier, referrerURL).href;
      } catch {
        asURL = null;
      }
    }
    for (const scopeKey of Object.keys(this.importMap.scopes).sort((a, b) => b.length - a.length)) {
      if (referrerURL && referrerURL.startsWith(scopeKey)) {
        const hit = tryMap(this.importMap.scopes[scopeKey]);
        if (hit) return hit;
      }
    }
    const mapped = tryMap(this.importMap.imports) || (asURL && this.importMap.imports[asURL]);
    if (mapped) return mapped;
    if (asURL) return asURL;
    throw new this.window.TypeError(
      `Failed to resolve module specifier "${specifier}". Relative references must start with "/", "./" or "../".`,
    );
  }

  _create(source, identifier, kind, base = identifier) {
    // callbacks hold the loader weakly: Node keeps them in a registry that can outlive the page
    const weakSelf = this._weakSelf || (this._weakSelf = new WeakRef(this));
    let mod;
    if (kind === "json") {
      const value = this.window.JSON.parse(source);
      mod = new vm.SyntheticModule(
        ["default"],
        function () {
          this.setExport("default", value);
        },
        { context: this.context, identifier },
      );
    } else {
      mod = new vm.SourceTextModule(source, {
        context: this.context,
        identifier,
        initializeImportMeta: importMetaVia(weakSelf, base),
        importModuleDynamically: dynamicImportVia(weakSelf, base),
      });
    }
    this.baseOf.set(mod, base);
    return mod;
  }

  _get(url, attributes, referrer) {
    const kind = attributes && attributes.type === "json" ? "json" : attributes && attributes.type ? attributes.type : "js";
    const key = kind + "|" + url;
    let p = this.cache.get(key);
    if (!p) {
      p = (async () => {
        if (kind !== "js" && kind !== "json") {
          throw new this.window.TypeError(`Unsupported module type "${kind}" for ${url}`);
        }
        const res = await this.fetch(url, referrer || url);
        if (!(res.status >= 200 && res.status < 300)) {
          throw new this.window.TypeError(`Failed to fetch module ${url} (HTTP ${res.status})`);
        }
        const ct = res.contentType || "";
        if (kind === "js" && ct && !JS_TYPES.test(ct)) {
          throw new this.window.TypeError(
            `Failed to load module script: expected a JavaScript MIME type but the server responded with "${ct}" for ${url}`,
          );
        }
        const text = Buffer.from(res.body).toString("utf8").replace(/^\uFEFF/, "");
        this.stats.modules++;
        // Redirected modules are identified by their final URL, like in browsers.
        return this._create(text, res.url || url, kind);
      })();
      this.cache.set(key, p);
      p.catch(() => {
        this.stats.failed++;
      });
    }
    return p;
  }

  _linker() {
    return async (specifier, referencing, extra) => {
      const referrer = this.baseOf.get(referencing) || referencing.identifier;
      const url = this.resolve(specifier, referrer);
      const attributes = (extra && (extra.attributes || extra.assert)) || {};
      return this._get(url, attributes, referrer);
    };
  }

  _enqueue(fn) {
    this.onPending(1);
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => {},
      () => {},
    );
    return run.finally(() => this.onPending(-1));
  }

  /** Fetch + link a graph. Resolves with a linked module; rejects on any fetch/syntax/link error. */
  loadEntry({ url, source, inline }) {
    return this._enqueue(async () => {
      let mod;
      if (inline) {
        // import.meta.url and relative resolution stay anchored to the document URL
        mod = this._create(source, url + "#inline-module-" + ++this.inlineSeq, "js", url);
        await mod.link(this._linker());
        return mod;
      }
      mod = await this._get(url, {}, url);
      if (mod.status === "unlinked") await mod.link(this._linker());
      return mod;
    });
  }

  /** Evaluate a linked module. Never rejects: errors are reported like uncaught script errors. */
  async evaluate(mod) {
    this.onPending(1);
    try {
      if (mod.status === "errored") throw mod.error;
      await mod.evaluate();
      return true;
    } catch (e) {
      this.report(e, mod.identifier);
      return false;
    } finally {
      this.onPending(-1);
    }
  }

  async dynamicImport(specifier, referrer, attributes) {
    const base = referrer && /^(https?|file|data|blob):/i.test(referrer) ? referrer : this.window.document.baseURI;
    const url = this.resolve(String(specifier), base);
    const mod = await this._enqueue(async () => {
      const m = await this._get(url, attributes || {}, base);
      if (m.status === "unlinked") await m.link(this._linker());
      return m;
    });
    this.onPending(1);
    try {
      if (mod.status === "errored") throw mod.error;
      if (mod.status !== "evaluated") await mod.evaluate();
    } finally {
      this.onPending(-1);
    }
    return mod.namespace;
  }

  report(err, where) {
    try {
      this.onError(err, where);
    } catch {
      /* never let reporting break loading */
    }
  }
}

function importMetaVia(weakSelf, base) {
  return (meta) => {
    meta.url = base;
    meta.resolve = (spec) => {
      const live = weakSelf.deref();
      if (!live) throw new Error("import.meta.resolve called after its page was closed");
      return live.resolve(String(spec), base);
    };
  };
}
function dynamicImportVia(weakSelf, base) {
  return (specifier, _mod, attributes) => {
    const live = weakSelf.deref();
    if (!live) return Promise.reject(new Error("import() called after its page was closed"));
    return live.dynamicImport(specifier, base, attributes);
  };
}

module.exports = { ModuleLoader, supported: typeof vm.SourceTextModule === "function" };
