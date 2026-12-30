// bun prototype/office-unified-doc/run.mjs — renders the real OfficeBoard with real files
// registered through server/office-media.ts, then screenshots light/dark cases.
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { officeMedia } from "../../server/office-media.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const preview = createRequire(path.join(process.env.PREVIEW_MODULES ?? root, "prototype/office-preview/package.json"));
const { build } = preview("esbuild");
const { chromium } = preview("playwright");
const out = path.join(root, "prototype/screenshots/office-unified-doc");
mkdirSync(out, { recursive: true });

const tmp = mkdtempSync(path.join(tmpdir(), "office-ud-"));
const before = path.join(root, "assets/screenshot.png");
const after = path.join(tmp, "after.png");
execFileSync("python3", ["-c", `from PIL import Image,ImageEnhance;ImageEnhance.Color(Image.open("${before}").convert("RGB")).enhance(0).save("${after}")`]);
const media = officeMedia(path.join(tmp, "store"));

const bundle = await build({
  entryPoints: [path.join(here, "index.jsx")], bundle: true, write: false,
  define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
  alias: {
    react: path.dirname(preview.resolve("react/package.json")),
    "react-dom": path.dirname(preview.resolve("react-dom/package.json")),
    "react-native": path.dirname(preview.resolve("react-native-web/package.json")),
  },
  nodePaths: [path.join(root, "node_modules")],
  loader: { ".ts": "ts", ".tsx": "tsx" },
  plugins: [{ name: "host", setup(b) {
    b.onResolve({ filter: /^@getpaseo\/plugin(\/|$)/ }, () => ({ path: path.join(here, "host.jsx") }));
    b.onResolve({ filter: /^zod$/ }, () => ({ path: path.join(root, "node_modules/zod/index.js") }));
  } }],
});

const server = createServer(async (req, res) => {
  if (req.url === "/app.js") { res.setHeader("Content-Type", "text/javascript"); return res.end(bundle.outputFiles[0].contents); }
  if (req.url.startsWith("/rpc/office.media")) {
    let body = ""; for await (const c of req) body += c;
    try { res.end(JSON.stringify(await media.read(JSON.parse(body).id))); } catch { res.statusCode = 404; res.end("{}"); }
    return;
  }
  res.setHeader("Content-Type", "text/html;charset=utf-8");
  res.end(`<!doctype html><meta name="viewport" content="width=device-width"><style>html,body{margin:0;height:100%}#root{display:flex;height:100vh;padding:14px;box-sizing:border-box}
  @media(prefers-color-scheme:dark){body{background:#171b1e}}</style><div id="root"></div><script src="/app.js"></script>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;

const DOC = (extra) => `# 登录页改版

先看改版前后的整体对比，再聚焦右上角的变化。

![改版前](${before})

下面把前后两张放在一起：

![前](${before}) ![后](${after})

收尾说明：对比块是文档里的一个块，不是新的 Tab。${extra ?? ""}`;
const cases = [
  ["large-image-point", { kind: "show", title: "改版", markdown: DOC(), anchor: "改版前", x: 0.82, y: 0.12, label: "导航栏换成了胶囊", mark: "circle" }],
  ["compare-point", { kind: "show", title: "改版", markdown: DOC(), anchor: "后", x: 0.3, y: 0.4, label: "这里的间距收紧了", mark: "point" }],
  ["compare-free", { kind: "show", title: "改版", markdown: DOC(), anchor: "下面把前后两张" }],
  ["missing", { kind: "show", title: "缺图", markdown: "# 缺图\n\n![丢了的截图](/no/such/file.png)\n\n后面的文字照常。", anchor: "丢了的截图" }],
];

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
try {
  for (const scheme of ["light", "dark"]) {
    for (const [name, a] of cases) {
      const action = { ...a, markdown: await media.rewrite(a.markdown) };
      const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, colorScheme: scheme });
      const errors = []; page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(url + "?action=" + encodeURIComponent(JSON.stringify(action)));
      if (name === "missing") await page.getByTestId("office-media-failed").waitFor();
      else await page.waitForFunction(() => document.querySelectorAll("img").length >= 1 || document.querySelector('[style*="background-image"]'));
      await page.waitForTimeout(1500);
      if (name === "compare-point") {
        if (await page.getByTestId("office-spotlight").count() === 0) throw new Error("no spotlight");
      }
      await page.screenshot({ path: path.join(out, `${name}-${scheme}.png`) });
      if (name === "compare-free") {
        await page.getByTestId("office-compare-slide").count();
        await page.getByTestId("office-compare-slide").waitFor({ state: "detached", timeout: 100 }).catch(() => {});
        await page.getByTestId("office-compare-slide").count() || await page.getByTestId("office-compare-slide").first().count();
        await page.getByText("滑块").click();
        await page.waitForTimeout(400);
        const h0 = await page.getByTestId("office-compare-handle").boundingBox(); const h = { ...h0, y: Math.max(h0.y, 480), height: 0 };
        await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
        await page.mouse.down(); await page.mouse.move(h.x - 160, h.y + h.height / 2, { steps: 8 }); await page.mouse.up();
        await page.waitForTimeout(300);
        await page.screenshot({ path: path.join(out, `compare-slider-${scheme}.png`) });
      }
      if (errors.length) console.log(name, scheme, "pageerrors:", errors);
      await page.close();
      console.log("ok", name, scheme);
    }
  }
} finally { await browser.close(); server.close(); }
