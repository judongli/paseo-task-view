import React, { type ReactNode } from "react";
import { ActivityIndicator, Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { SecretaryInboxItem } from "../shared/secretary-contracts";
import { useReportImage } from "./acceptance-report";
import { turnParts, type TurnPart } from "./leader-turn-parts";

type ViewProps = {
  item: Pick<SecretaryInboxItem, "leaderTurn" | "lastLeaderMessage">;
  theme: PluginTheme;
  renderText: (text: string) => ReactNode;
  onPreviewImage: (dataUrl: string, caption: string) => void;
  /** Return true when the link was handled (a file opened); the host default is then suppressed. */
  onLinkPress?: (href: string) => boolean;
};

type ClickEvent = {
  target: { closest?: (selector: string) => { getAttribute(name: string): string | null } | null } | null;
  preventDefault(): void;
  stopPropagation(): void;
};

function LocalImage({ part, theme, onPreview }: {
  part: Extract<TurnPart, { kind: "image" }>; theme: PluginTheme; onPreview: ViewProps["onPreviewImage"];
}) {
  const query = useReportImage(part.path);
  const { colors } = theme;
  if (query.isPending) return <ActivityIndicator style={styles.imageBox} />;
  if (!query.data) {
    return <Text style={[styles.imageError, { color: colors.foregroundMuted }]}>🖼 图片无法读取：{part.path}</Text>;
  }
  const { dataUrl } = query.data;
  return (
    <Pressable onPress={() => onPreview(dataUrl, part.alt || part.path)} style={[styles.imageBox, { borderColor: colors.border }]}>
      <Image source={{ uri: dataUrl }} style={styles.image} resizeMode="contain" accessibilityLabel={part.alt} />
    </Pressable>
  );
}

export function LeaderTurnView({ item, theme, renderText, onPreviewImage, onLinkPress }: ViewProps) {
  const interceptLink = (event: ClickEvent) => {
    const href = event.target?.closest?.("a[href]")?.getAttribute("href");
    if (href && onLinkPress?.(href)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const body = (
    <View style={styles.stack}>
      {turnParts(item).map((part, index) => {
        if (part.kind === "image") return <LocalImage key={index} part={part} theme={theme} onPreview={onPreviewImage} />;
        return <React.Fragment key={index}>{renderText(part.text)}</React.Fragment>;
      })}
    </View>
  );
  // Capture before the host Markdown sees the click: it has no workspace for file links here.
  return Platform.OS === "web" && onLinkPress
    ? <div onClickCapture={interceptLink as never}>{body}</div>
    : body;
}

const styles = StyleSheet.create({
  stack: { gap: 6 },
  imageError: { fontSize: 12, lineHeight: 18 },
  imageBox: { height: 180, borderWidth: 1, borderRadius: 8, overflow: "hidden", alignSelf: "flex-start", minWidth: 120 },
  image: { height: 180, width: 280 },
});
