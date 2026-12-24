import { useMemo, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { RENDERERS, RenderNode, RenderNodes } from "paseo-plugin-genui/client/render";
import { registerRenderers } from "paseo-plugin-genui/client/node-renderer";
import { ButtonGroup } from "paseo-plugin-genui/client/components/inputs";
import { LoadedImageView } from "paseo-plugin-genui/client/components/content";
import { UiRuntimeContext, useUiRuntime, type UiRuntime } from "paseo-plugin-genui/client/runtime";
import { composeReply } from "paseo-plugin-genui/shared/logic/reply";
import { asRecord, isNode, list, text, type Props } from "paseo-plugin-genui/shared/logic/values";
import type { Program } from "paseo-plugin-genui/shared/core/ast";
import type { UiState, Value } from "paseo-plugin-genui/shared/core/types";
import { compileStandard, evaluateStandard } from "./genui-standard-parser";
import { GenUiChart } from "./genui-chart";
import type { GenUiRecord } from "./genui-parser";
import {
  InlineGenUiBlock as CompatibleBlock, linkedText, webLink, OtherReply, ResponsiveTable, type InlineGenUiBlockProps,
} from "./inline-genui-block";

type Widget = { props: Props };
type ReplyRuntime = UiRuntime & {
  enabled: boolean;
  send(message: string): Promise<boolean>;
};

function Chart({ props }: Widget) {
  const { theme } = useUiRuntime();
  if (props.stacked || !["line", "bar", "area"].includes(text(props.type))) {
    return <RENDERERS.Chart props={props} />;
  }
  return <GenUiChart colors={theme.colors}
    node={{ kind: "component", name: "Chart", args: [], named: props as GenUiRecord }} />;
}

function Other({ props }: Widget) {
  const { theme, enabled, send } = useUiRuntime() as ReplyRuntime;
  return <OtherReply colors={theme.colors} enabled={enabled} send={send}
    placeholder={text(props.placeholder) || text(props.label) || "其他问题…"} />;
}

function RichText({ props }: Widget) {
  const { theme } = useUiRuntime();
  const value = text(props.text);
  if (props.placeholder) return <Note>{value}</Note>;
  if (!value.includes("](")) return <RENDERERS.Text props={props} />;
  return <Text selectable style={{ color: theme.colors.foreground }}>{linkedText(value, theme.colors)}</Text>;
}

function Table({ props }: Widget) {
  const { theme: { colors } } = useUiRuntime();
  const cols = list(props.columns);
  const columns = cols.map(c => text(asRecord(c)?.label ?? asRecord(c)?.key ?? c));
  const cells = list(props.rows).map(row => Array.isArray(row) ? row :
    cols.map((col, i) => asRecord(row)?.[text(asRecord(col)?.key ?? columns[i])] ?? null));
  if (props.comments) {
    const rows = cells.map((row, i) => row.map((cell, j) => typeof cell === "string" && cell.includes("](")
      ? { kind: "node", type: "Text", key: `link-${i}-${j}`, props: { text: cell } }
      : cell));
    return <RENDERERS.Table props={{ ...props, rows }} />;
  }
  const labels = cells.map(row => row.map(cell => {
    const label = isNode(cell) ? text(cell.props.text ?? cell.props.label) : text(cell);
    return label.replace(/\[([^\[\]]+)\]\([^)]*\)/g, "$1");
  }));
  return <ResponsiveTable colors={colors} columns={columns} rows={labels} renderCell={(_, i, row) => {
    const cell = cells[Number(row)][i];
    return isNode(cell) ? <RenderNode node={cell} /> :
      <Text selectable style={{ color: colors.foreground }}>{linkedText(text(cell), colors)}</Text>;
  }} />;
}

function Note({ children }: { children: string }) {
  const { theme: { colors } } = useUiRuntime();
  return <Text selectable style={{ color: colors.foregroundMuted, backgroundColor: colors.surface2,
    paddingHorizontal: 9, paddingVertical: 6, borderRadius: 6, fontSize: 12 }}>{children}</Text>;
}

// Do not run another plugin's RPCs or send implicit requests for model-provided URLs.
const loadImage: NonNullable<UiRuntime["loadImage"]> = async src => {
  if (/^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/]+=*$/i.test(src)) return { ok: true, url: src };
  return { ok: false, error: "未附图片数据" };
};

function Picture({ props }: Widget) {
  const { theme } = useUiRuntime();
  const src = text(props.src);
  const alt = text(props.alt) || "图片";
  const url = webLink(src);
  const [opened, setOpened] = useState("");
  if (url && opened !== url) {
    return <Pressable accessibilityRole="button" onPress={() => setOpened(url)}>
      <Text style={{ color: theme.colors.accent }}>加载{alt} · {new URL(url).host}</Text>
    </Pressable>;
  }
  if (!url && !src.startsWith("data:image/")) return <Note>{alt + " · 未附图片文件"}</Note>;
  if (!url) return <LoadedImageView src={src} alt={alt} />;
  return <ExternalPicture src={url} alt={alt} />;
}

function ExternalPicture({ src, alt }: { src: string; alt: string }) {
  const runtime = useUiRuntime();
  const value = useMemo(() => ({ ...runtime, loadImage: async (path: string) =>
    path === src ? { ok: true as const, url: src } : loadImage(path) }), [runtime, src]);
  return <UiRuntimeContext.Provider value={value}><LoadedImageView src={src} alt={alt} /></UiRuntimeContext.Provider>;
}

function Gallery({ props }: Widget) {
  return <View style={{ gap: 8 }}>{list(props.images).map((entry, i) => {
    const image = asRecord(entry);
    return <Picture key={i} props={{ src: image?.src ?? entry, alt: image?.caption ?? image?.query ?? null }} />;
  })}</View>;
}

function Locations({ props }: Widget) {
  return <Note>{list(props.places).map((entry, i) => {
    const place = asRecord(entry);
    const coords = place?.lat != null && place.lng != null ? ` (${place.lat}, ${place.lng})` : "";
    return `${i + 1}. ${text(place?.name ?? entry)}${coords} ${text(place?.note)}`;
  }).join(props.route ? " → " : "\n")}</Note>;
}

function unavailable(name: string) {
  return ({ props }: Widget) => {
    const targets = list(props.paths ?? props.ids).map(text).join("、");
    return <Note>{[name, text(props.target ?? props.query), targets, "未附数据"].filter(Boolean).join(" · ")}</Note>;
  };
}

registerRenderers({
  ...RENDERERS, Chart, Other, Text: RichText, Table, Image: Picture, Gallery, Map: Locations,
  ImageSearch: unavailable("图片检索"), Changes: unavailable("变更"), Commits: unavailable("提交"),
  PullRequest: unavailable("拉取请求"), Threads: unavailable("关联对话"), Environments: unavailable("工作环境"),
  Snippet: ({ props }) => {
    if (props.code != null) return <RENDERERS.Snippet props={props} />;
    const range = props.from ? ":" + text(props.from) + (props.to ? "–" + text(props.to) : "") : "";
    return <Note>{text(props.path) + range + " · 未附文件内容"}</Note>;
  },
}, ButtonGroup);

function StandardCard({ program, theme, onSend, scope }: InlineGenUiBlockProps & { program: Program; scope: string }) {
  const [state, setState] = useState<UiState>({});
  const [queue, setQueue] = useState<UiRuntime["queue"]>([]);
  const current = useRef(queue);
  const [answer, setAnswer] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const roots = useMemo(() => {
    try { return evaluateStandard(program, state); } catch { return null; }
  }, [program, state]);
  if (!roots) return <Text style={{ color: theme.colors.foregroundMuted }}>卡片内容过大，无法安全展示。</Text>;

  const setQueued: UiRuntime["setQueued"] = (id, value) => {
    const next = current.current.filter(item => item.id !== id);
    current.current = value === null ? next : [...next, { id, text: value }];
    setQueue(current.current);
  };
  const send = async (message: string) => {
    if (!onSend || sending.current) return false;
    const pending = current.current;
    const reply = composeReply(pending.map(item => item.text), message);
    if (!reply) return false;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      await onSend(reply);
      current.current = current.current.filter(item => !pending.includes(item));
      setQueue(current.current);
      setAnswer(message);
      return true;
    } catch {
      setError("未能发送，请重试。");
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const setValue = (name: string, value: Value) => setState(previous => ({ ...previous, [name]: value }));
  const runtime: ReplyRuntime = {
    theme, platform: Platform.OS === "web" ? "web" : Platform.OS === "ios" ? "ios" : "android",
    compact: false, superseded: false, agentId: null, blockKey: scope,
    loadImage, openFile: null, readText: null, loadAudio: null, playAudio: null,
    enabled: !!onSend && !busy, setValue, answer, queue, setQueued, send,
    queued: id => current.current.find(item => item.id === id)?.text ?? null,
    async run(actions) {
      try {
        for (const action of actions) {
          switch (action.type) {
            case "set": setValue(action.name, action.value); break;
            case "copy": await copyText(action.text); break;
            case "openUrl": if (webLink(action.url)) await openExternalUrl(action.url); break;
            case "send": if (!await send(action.text)) return; break;
            case "queue": {
              const id = "queue:" + action.text;
              setQueued(id, runtime.queued(id) === null ? action.text : null);
              break;
            }
          }
        }
      } catch { setError("操作未完成，请重试。"); }
    },
  };
  return (
    <UiRuntimeContext.Provider value={runtime}>
      <View testID="genui-block" style={{ gap: 10, minWidth: 0 }}>
        <RenderNodes nodes={roots} isolate />
        {queue.length > 0 && <View style={{ gap: 4 }}>
          {queue.map(item => <Pressable key={item.id} onPress={() => setQueued(item.id, null)}>
            <Text style={{ color: theme.colors.foregroundMuted }}>×　{item.text}</Text>
          </Pressable>)}
          <Pressable disabled={!runtime.enabled} onPress={() => void send("")}>
            <Text style={{ color: theme.colors.accent }}>发送所选回复</Text>
          </Pressable>
        </View>}
        {error ? <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{error}</Text> : null}
      </View>
    </UiRuntimeContext.Provider>
  );
}

export function InlineGenUiBlock(props: InlineGenUiBlockProps & { scope: string }) {
  const program = useMemo(() => compileStandard(props.source), [props.source]);
  return program ? <StandardCard key={props.scope} {...props} program={program} /> : <CompatibleBlock {...props} />;
}
