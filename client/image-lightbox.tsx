import React, { useCallback, useEffect, useRef, useState } from "react";
import { Image, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import * as PluginUi from "@getpaseo/plugin/client/ui";
import {
  clampZoom, createLightboxGesture, lightboxKeyAction, stepIndex, zoomFromWheel, ZOOM_STEP,
  type LightboxState,
} from "./image-lightbox-logic";

type Props = {
  state: LightboxState;
  onChange: (next: LightboxState) => void;
  onClose: () => void;
};

const OVERLAY_Z = 10_000;
const IMAGE_CLICK_DELAY_MS = 280;
type WebTarget = {
  closest(selector: string): unknown;
  setPointerCapture(id: number): void;
};

// Portal ships with newer hosts; older ones fall back to the fixed overlay in place.
const Portal = (PluginUi as unknown as { Portal?: React.ComponentType<{ children: React.ReactNode }> }).Portal
  ?? (({ children }: { children: React.ReactNode }) => <>{children}</>);
const doc = globalThis as unknown as {
  document?: {
    addEventListener(type: "keydown", fn: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => void, capture?: boolean): void;
    removeEventListener(type: "keydown", fn: (e: never) => void, capture?: boolean): void;
  };
};

function WebLightbox({ state, onChange, onClose }: Props) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [gesture] = useState(createLightboxGesture);
  const panOrigin = useRef<typeof pan | null>(null);
  const pendingClose = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelClose = useCallback(() => {
    clearTimeout(pendingClose.current);
    pendingClose.current = undefined;
  }, []);
  const image = state.images[state.index];
  const count = state.images.length;

  const resetView = useCallback(() => { setZoom(1); setPan({ x: 0, y: 0 }); }, []);
  const go = useCallback((delta: number) => {
    if (count < 2) return;
    onChange({ ...state, index: stepIndex(state.index, count, delta) });
  }, [count, onChange, state]);
  useEffect(resetView, [state.index, resetView]);
  useEffect(() => cancelClose, [image?.dataUrl, state.index, cancelClose]);

  useEffect(() => {
    const onKey = (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
      const action = lightboxKeyAction(e.key);
      if (!action) return;
      // Capture phase: the Secretary feed has its own arrow-key shortcuts.
      e.preventDefault();
      e.stopPropagation();
      cancelClose();
      gesture.interrupt();
      if (action === "close") onClose();
      else if (action === "prev") go(-1);
      else if (action === "next") go(1);
      else if (action === "zoomIn") setZoom((z) => clampZoom(z * ZOOM_STEP));
      else if (action === "zoomOut") setZoom((z) => clampZoom(z / ZOOM_STEP));
      else resetView();
    };
    doc.document?.addEventListener("keydown", onKey, true);
    return () => doc.document?.removeEventListener("keydown", onKey as never, true);
  }, [go, onClose, resetView, cancelClose, gesture]);

  if (!image) return null;
  const button = {
    border: "1px solid rgba(255,255,255,.28)", background: "rgba(255,255,255,.12)", color: "#fff",
    borderRadius: 8, minWidth: 36, height: 36, fontSize: 18, cursor: "pointer", padding: "0 10px",
  } as const;
  return (
    <Portal>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="图片预览"
        data-testid="image-lightbox"
        style={{
          position: "fixed", inset: 0, zIndex: OVERLAY_Z, background: "rgba(8,8,10,.92)",
          display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden",
          touchAction: "none", userSelect: "none",
        }}
        onPointerDown={(e) => {
          e.stopPropagation();
          cancelClose();
          const target = e.target as unknown as WebTarget;
          if (e.button !== 0 || !e.isPrimary || target.closest("button")) {
            gesture.interrupt();
            return;
          }
          target.setPointerCapture(e.pointerId);
          gesture.down(e);
          panOrigin.current = target.closest("img") ? pan : null;
        }}
        onPointerMove={(e) => {
          e.stopPropagation();
          const delta = gesture.move(e);
          const origin = panOrigin.current;
          if (origin && delta) setPan({ x: origin.x + delta.x, y: origin.y + delta.y });
        }}
        onPointerUp={(e) => {
          e.stopPropagation();
          gesture.up(e);
        }}
        onPointerCancel={(e) => gesture.cancel(e.pointerId)}
        onLostPointerCapture={(e) => gesture.cancel(e.pointerId)}
        onClick={(e) => {
          e.stopPropagation();
          cancelClose();
          const target = e.target as unknown as WebTarget;
          if (target.closest("button") || !gesture.canClick()) return;
          // Wait only on the image so a second press can still reset the view.
          if (target.closest("img")) pendingClose.current = setTimeout(onClose, IMAGE_CLICK_DELAY_MS);
          else onClose();
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          cancelClose();
          if (gesture.canClick() && (e.target as unknown as WebTarget).closest("img")) resetView();
        }}
        onWheel={(e) => {
          e.stopPropagation();
          cancelClose();
          gesture.interrupt();
          setZoom((z) => zoomFromWheel(z, e.deltaY));
        }}
      >
        <img
          src={image.dataUrl}
          alt={image.caption}
          draggable={false}
          style={{
            maxWidth: "96vw", maxHeight: "92vh", objectFit: "contain",
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            cursor: zoom > 1 ? "grab" : "zoom-out", willChange: "transform",
          }}
        />
        <div style={{ position: "absolute", top: 14, right: 14, display: "flex", gap: 8, alignItems: "center" }}>
          <span style={{ color: "#fff", fontSize: 13, minWidth: 48, textAlign: "right" }}>{Math.round(zoom * 100)}%</span>
          <button type="button" aria-label="缩小" style={button} onClick={() => setZoom((z) => clampZoom(z / ZOOM_STEP))}>−</button>
          <button type="button" aria-label="放大" style={button} onClick={() => setZoom((z) => clampZoom(z * ZOOM_STEP))}>+</button>
          <button type="button" aria-label="还原" style={{ ...button, fontSize: 13 }} onClick={resetView}>1:1</button>
          <button type="button" aria-label="关闭" style={button} onClick={onClose}>✕</button>
        </div>
        {count > 1 ? (
          <>
            <button type="button" aria-label="上一张" style={{ ...button, position: "absolute", left: 16, top: "50%", height: 48 }} onClick={() => go(-1)}>‹</button>
            <button type="button" aria-label="下一张" style={{ ...button, position: "absolute", right: 16, top: "50%", height: 48 }} onClick={() => go(1)}>›</button>
          </>
        ) : null}
        <div style={{ position: "absolute", bottom: 14, left: 0, right: 0, textAlign: "center", color: "#fff", fontSize: 13, pointerEvents: "none" }}>
          {image.caption ? <div style={{ marginBottom: 4 }}>{image.caption}</div> : null}
          <div style={{ opacity: 0.6 }}>
            {count > 1 ? `${state.index + 1} / ${count} · ` : ""}单击或 Esc 关闭 · 滚轮缩放{count > 1 ? " · ←/→ 切换" : ""}
          </div>
        </div>
      </div>
    </Portal>
  );
}

function NativeLightbox({ state, onClose }: Props) {
  const image = state.images[state.index];
  if (!image) return null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityRole="button" accessibilityLabel="关闭图片预览" onPress={onClose} style={styles.native}>
        <Image source={{ uri: image.dataUrl }} resizeMode="contain" style={styles.nativeImage} />
        {image.caption ? <Text style={styles.nativeCaption}>{image.caption}</Text> : null}
      </Pressable>
    </Modal>
  );
}

export function ImageLightbox(props: Props) {
  return Platform.OS === "web" ? <WebLightbox {...props} /> : <NativeLightbox {...props} />;
}

const styles = StyleSheet.create({
  native: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(8,8,10,.92)", padding: 12 },
  nativeImage: { width: "100%", height: "85%" },
  nativeCaption: { color: "#fff", fontSize: 13, marginTop: 8 },
});
