import React, { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PluginTheme } from "@getpaseo/plugin";

export const APP_SANDBOX = "allow-scripts";
const HEIGHT_EVENT = "paseo-inline-app-height";
const POLICY = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'none'; base-uri 'none'; form-action 'none';";
const PROLOGUE = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${POLICY}">
<meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off">`;

function escapeAttribute(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

// Always put the policy before any untrusted byte. HTML parsing ignores a second
// doctype and merges attributes from the document's html/body tags.
export function buildAppDocument(source: string, colors: PluginTheme["colors"], id: string) {
  const html = source.replace(/^\uFEFF/, "");
  // A fragment may start with a script that needs document.body immediately.
  const fragment = !/^\s*<(?:!doctype\s+html|html|head|body)\b/i.test(html);
  const token = JSON.stringify(id).replaceAll("<", "\\u003c");
  const content = `${PROLOGUE}
<style>
:root {
  --foreground:${colors.foreground}; --muted-foreground:${colors.foregroundMuted};
  --border:${colors.border}; --primary:${colors.accent}; --card:${colors.surface1};
  font:14px/1.5 system-ui,sans-serif; color:var(--foreground);
}
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;background:transparent}
body{display:flow-root;padding:12px}
button,input,select,textarea{font:inherit;color:inherit}
</style>
<script>
(() => {
  let pending = false, last = 0;
  function measure() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      if (!document.body) return;
      const height = Math.ceil(Math.max(document.body.getBoundingClientRect().height, document.body.scrollHeight));
      if (height > 0 && height !== last) {
        last = height;
        window.parent.postMessage({type:"${HEIGHT_EVENT}",id:${token},height}, "*");
      }
    });
  }
  addEventListener("DOMContentLoaded", () => {
    new ResizeObserver(measure).observe(document.body);
    new MutationObserver(measure).observe(document.body, {subtree:true,childList:true,attributes:true,characterData:true});
    measure();
  }, {once:true});
  addEventListener("load", measure);
})();
</script>${fragment ? "<body>" : ""}${html}`;

  // CSP on the app alone cannot stop location changes. The outer frame owns
  // frame-src 'none', so even a self-navigation of the inner srcdoc is blocked.
  return `${PROLOGUE}
<style>html,body,iframe{margin:0;border:0;width:100%;height:100%;display:block;background:transparent}</style>
<body><script>
addEventListener("message", event => {
  const data = event.data;
  if (event.source === document.querySelector("iframe")?.contentWindow &&
      data?.type === "${HEIGHT_EVENT}" && data.id === ${token} &&
      Number.isFinite(data.height) && data.height > 0) {
    parent.postMessage({type:data.type,id:data.id,height:data.height}, "*");
  }
});
</script><iframe title="交互内容" sandbox="${APP_SANDBOX}" referrerpolicy="no-referrer" srcdoc="${escapeAttribute(content)}"></iframe>`;
}

export function appHeight(data: unknown, id: string) {
  const message = data as { type?: unknown; id?: unknown; height?: unknown } | null;
  if (message?.type !== HEIGHT_EVENT || message.id !== id) return null;
  const height = message.height;
  if (typeof height !== "number" || !Number.isFinite(height) || height <= 0) return null;
  return Math.max(64, Math.min(960, Math.ceil(height)));
}

type FrameMessage = { source: unknown; origin: string; data: unknown };
const browser = globalThis as unknown as {
  addEventListener(type: "message", listener: (event: FrameMessage) => void): void;
  removeEventListener(type: "message", listener: (event: FrameMessage) => void): void;
};

export function InlineAppBlock({ source, theme, fallback }: {
  source: string; theme: PluginTheme; fallback: React.ReactNode;
}) {
  const id = useId();
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(160);
  const [showSource, setShowSource] = useState(false);
  const { colors } = theme;
  const srcDoc = useMemo(() => buildAppDocument(source, colors, id), [source, colors, id]);
  useLayoutEffect(() => {
    const receive = (event: FrameMessage) => {
      const node = frame.current as { contentWindow?: unknown } | null;
      if (!node?.contentWindow || event.source !== node.contentWindow || event.origin !== "null") return;
      const next = appHeight(event.data, id);
      if (next !== null) setHeight(next);
    };
    browser.addEventListener("message", receive);
    return () => browser.removeEventListener("message", receive);
  }, [id]);

  return (
    <div style={{ border: `1px solid ${colors.border}`, borderRadius: 10, overflow: "hidden", margin: "6px 0" }}>
      {showSource ? fallback : (
        <iframe
          ref={frame}
          title="交互卡片"
          data-testid="secretary-inline-app"
          sandbox={APP_SANDBOX}
          referrerPolicy="no-referrer"
          srcDoc={srcDoc}
          style={{ display: "block", width: "100%", height, border: 0, background: "transparent" }}
        />
      )}
      <div style={{ textAlign: "right", padding: "0 8px 5px" }}>
        <button type="button" onClick={() => setShowSource(!showSource)}
          style={{ cursor: "pointer", border: 0, background: "transparent", color: colors.foregroundMuted, fontSize: 12 }}>
          {showSource ? "预览" : "源码"}
        </button>
      </div>
    </div>
  );
}
