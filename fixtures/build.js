"use strict";
/* Builds the framework fixtures into fixtures/public (run once; the built files are shipped). */
const esbuild = require("esbuild");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const pub = path.join(__dirname, "public");
const nm = (p) => path.join(root, "node_modules", p);

const sveltePlugin = {
  name: "svelte",
  setup(build) {
    const { compile, compileModule } = require("svelte/compiler");
    build.onLoad({ filter: /\.svelte$/ }, async (args) => {
      const source = await fs.promises.readFile(args.path, "utf8");
      const { js } = compile(source, { filename: args.path, generate: "client", css: "injected", dev: false });
      return { contents: js.code, loader: "js" };
    });
    build.onLoad({ filter: /\.svelte\.js$/ }, async (args) => {
      const source = await fs.promises.readFile(args.path, "utf8");
      const { js } = compileModule(source, { filename: args.path, generate: "client", dev: false });
      return { contents: js.code, loader: "js" };
    });
  },
};

(async () => {
  fs.mkdirSync(path.join(pub, "vendor"), { recursive: true });
  for (const [from, to] of [["vue/dist/vue.global.prod.js", "vue.global.prod.js"], ["alpinejs/dist/cdn.min.js", "alpine.min.js"], ["htmx.org/dist/htmx.min.js", "htmx.min.js"], ["jquery/dist/jquery.min.js", "jquery.min.js"]]) {
    fs.copyFileSync(nm(from), path.join(pub, "vendor", to));
  }
  fs.copyFileSync(path.join(__dirname, "apps/vue/app.js"), path.join(pub, "vue-app.js"));
  await esbuild.build({
    entryPoints: [path.join(__dirname, "apps/react/main.jsx")], outdir: path.join(pub, "react-app"), bundle: true, format: "esm", splitting: true, minify: true,
    jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, target: "es2022", logLevel: "warning", chunkNames: "chunks/[name]-[hash]",
  });
  await esbuild.build({
    entryPoints: [path.join(__dirname, "apps/svelte/main.js")], outdir: path.join(pub, "svelte-app"), bundle: true, format: "esm", minify: true,
    plugins: [sveltePlugin], conditions: ["svelte", "browser", "production"], mainFields: ["svelte", "browser", "module", "main"], target: "es2022", logLevel: "warning",
  });
  const sizes = {};
  const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else sizes[path.relative(pub, p)] = fs.statSync(p).size; } };
  walk(pub);
  console.log(JSON.stringify(sizes, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
