const { createServer } = require("node:http");
const path = require("node:path");
const { mkdirSync } = require("node:fs");
const { build } = require("esbuild");

async function main() {
  const test = process.argv.includes("--test");
  const bundle = await build({
    entryPoints: [path.join(__dirname, "index.jsx")], bundle: true, write: false,
    define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
    alias: {
      react: path.dirname(require.resolve("react/package.json")),
      "react-dom": path.dirname(require.resolve("react-dom/package.json")),
      "react-native": path.dirname(require.resolve("react-native-web/package.json")),
    },
    plugins: [{
      name: "preview-host",
      setup(b) {
        b.onResolve({ filter: /^@getpaseo\/plugin(\/|$)/ }, () => ({ path: path.join(__dirname, "host.jsx") }));
      },
    }],
  });
  const server = createServer((req, res) => {
    if (req.url === "/app.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(bundle.outputFiles[0].contents);
    } else {
      res.setHeader("Content-Type", "text/html;charset=utf-8");
      res.end(`<!doctype html><html lang="zh-CN"><meta name="viewport" content="width=device-width, initial-scale=1">
        <title>OfficeScreen · 只读预览</title><style>body{margin:0}#root{display:flex;height:100dvh}</style>
        <div id="root"></div><script src="/app.js"></script></html>`);
    }
  });
  await new Promise(resolve => server.listen(test ? 0 : Number(process.env.PORT || 4178), "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + server.address().port;
  console.log(url);
  if (test) {
    try {
      const output = path.join(__dirname, "screenshots");
      mkdirSync(output, { recursive: true });
      await require("./verify.cjs")(url, output);
    } finally {
      server.close();
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
