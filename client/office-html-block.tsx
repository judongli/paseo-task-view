import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, Platform, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { officeMediaRpc } from "../shared/office-media";
import { APP_SANDBOX, appHeight, buildAppDocument } from "./inline-app-block";
import type { Box, BoardBlock } from "./office-board-logic";
import type { Colors } from "./office-board";

const RECT_REQUEST = "office-rect";
const RECT_RESULT = "office-rect-result";
// Answers "where is this element" without giving the page any other channel.
const RECT_SCRIPT = `<script>addEventListener("message",e=>{const m=e.data;if(!m||m.type!=="${RECT_REQUEST}")return;let r=null;try{const n=document.querySelector(m.selector);if(n){const b=n.getBoundingClientRect();r={x:b.left,y:b.top,width:b.width,height:b.height}}}catch(_){}parent.postMessage({type:"${RECT_RESULT}",id:m.id,selector:m.selector,rect:r},"*")})</script>`;

const sources = new Map<string, Promise<string>>();
function useSource(block: BoardBlock) {
  const read = useRpc(officeMediaRpc);
  const { source, src } = block.html!;
  const [text, setText] = useState<string | undefined>(src ? undefined : source);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!src) return setText(source);
    const ref = src.slice(6);
    if (ref === "missing") return setFailed(true);
    let live = true;
    let pending = sources.get(ref);
    if (!pending) {
      pending = read({ id: ref }).then((r) => {
        const bytes = Uint8Array.from(atob(r.dataUrl.split(",")[1]), (ch) => ch.charCodeAt(0));
        return new TextDecoder().decode(bytes);
      });
      sources.set(ref, pending);
    }
    pending.then((t) => live && setText(t), () => { sources.delete(ref); live && setFailed(true); });
    return () => { live = false; };
  }, [src, source]);
  return { text, failed };
}

type Frame = { contentWindow?: { postMessage(m: unknown, target: string): void } | null };
type Msg = { source: unknown; origin: string; data: unknown };
const host = globalThis as unknown as {
  addEventListener(type: "message", fn: (e: Msg) => void): void;
  removeEventListener(type: "message", fn: (e: Msg) => void): void;
};

// Dim everything except the element the Leader named, then breathe a ring around it.
function RectSpot({ rect }: { rect: Box }) {
  const [t] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const run = Animated.loop(Animated.timing(t, { toValue: 1, duration: 1500, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== "web", isInteraction: false }));
    run.start();
    return () => run.stop();
  }, [t, rect.x, rect.y]);
  const pad = 4;
  return (
    <View testID="office-html-spot" pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, overflow: "hidden" }}>
      <View style={{ position: "absolute", left: rect.x - pad, top: rect.y - pad, width: rect.width + pad * 2, height: rect.height + pad * 2, borderRadius: 8, borderWidth: 2, borderColor: "#ffd166", boxShadow: "0 0 0 9999px rgba(8,10,16,.5)" } as object} />
      <Animated.View style={{
        position: "absolute", left: rect.x - pad, top: rect.y - pad, width: rect.width + pad * 2, height: rect.height + pad * 2, borderRadius: 8, borderWidth: 2, borderColor: "#ffd166",
        opacity: t.interpolate({ inputRange: [0, 1], outputRange: [0.9, 0] }),
        transform: [{ scale: t.interpolate({ inputRange: [0, 1], outputRange: [1, 1.18] }) }],
      }} />
    </View>
  );
}

export function HtmlBlock({ block, c, theme, selector, onRect, frameRef, report }: {
  block: BoardBlock; c: Colors; theme?: PluginTheme; selector?: string;
  onRect: (rect?: Box) => void; frameRef?: React.RefObject<View | null>; report?: (box: Box) => void;
}) {
  const { text, failed } = useSource(block);
  const [nonce] = useState(() => Math.random().toString(36).slice(2));
  const id = `${block.text}-${nonce}`;
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(160);
  const [ready, setReady] = useState(false);
  const [rect, setRect] = useState<Box>();
  const doc = useMemo(
    () => (text === undefined ? undefined : buildAppDocument(text + RECT_SCRIPT, (theme?.colors ?? c) as PluginTheme["colors"], id)),
    [text, theme, c, id]
  );
  useLayoutEffect(() => {
    setReady(false);
    const receive = (event: Msg) => {
      const node = frame.current as unknown as { contentWindow?: unknown } | null;
      if (!node?.contentWindow || event.source !== node.contentWindow || event.origin !== "null") return;
      const next = appHeight(event.data, id);
      if (next !== null) { setHeight(next); setReady(true); return; }
      const m = event.data as { type?: string; id?: string; selector?: string; rect?: Box | null };
      if (m?.type === RECT_RESULT && m.id === id) {
        const found = m.rect && m.rect.width > 0 ? m.rect : undefined;
        setRect(found);
        onRect(found);
      }
    };
    host.addEventListener("message", receive);
    return () => host.removeEventListener("message", receive);
  }, [id, doc]);
  useEffect(() => {
    if (!selector) { setRect(undefined); onRect(undefined); return; }
    if (!ready) return;
    (frame.current as unknown as Frame | null)?.contentWindow?.postMessage({ type: RECT_REQUEST, id, selector }, "*");
  }, [selector, ready, height, id]);

  if (Platform.OS !== "web") return <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>HTML 演示仅在网页端显示</Text>;
  return (
    <View testID="office-html-block" style={{ borderRadius: 12, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface0, overflow: "hidden", boxShadow: "0 10px 28px -14px rgba(8,10,16,.45)" } as object}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: c.surface2 }}>
        {["#ff6058", "#ffbd2e", "#28c941"].map((dot) => <View key={dot} style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: dot }} />)}
        <View style={{ marginLeft: 8, paddingHorizontal: 9, paddingVertical: 1, borderRadius: 999, backgroundColor: c.surface0 }}>
          <Text style={{ fontSize: 11, color: c.foregroundMuted, fontWeight: "600" }}>{block.text}</Text>
        </View>
        <Text style={{ marginLeft: "auto", fontSize: 11, color: c.foregroundMuted }}>可交互 Demo</Text>
      </View>
      <View
        ref={frameRef}
        onLayout={(e) => report?.(e.nativeEvent.layout)}
        style={{ minHeight: 64 }}
      >
        {failed ? (
          <View testID="office-media-failed" style={{ padding: 18 }}>
            <Text style={{ fontSize: 12, color: c.foregroundMuted }}>「{block.text}」的 HTML 没能取到</Text>
          </View>
        ) : doc === undefined ? (
          <View style={{ height: 120, backgroundColor: c.surface1 }} />
        ) : (
          <iframe
            ref={frame}
            title={block.text}
            data-testid="office-html-frame"
            sandbox={APP_SANDBOX}
            referrerPolicy="no-referrer"
            srcDoc={doc}
            style={{ display: "block", width: "100%", height, border: 0, background: "transparent" }}
          />
        )}
        {rect && <RectSpot rect={rect} />}
      </View>
    </View>
  );
}
