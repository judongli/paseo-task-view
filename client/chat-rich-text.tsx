import React, { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import * as PluginUi from "@getpaseo/plugin/client/ui";
import { propsKey } from "paseo-plugin-genui/client/runtime";
import { neutralizeUnfinishedBlocks, splitMarkdownAndUiBlocks } from "./genui-parser";
import { InlineGenUiBlock } from "./genui-standard";
import { InlineAppBlock } from "./inline-app-block";

const appFence = /^ {0,3}(?:`{3,}|~{3,})[^\S\r\n]*app\b/im;

export function ChatRichText({
  text,
  agentId,
  theme,
  onSend,
  scopePrefix = "secretary",
}: {
  text: string;
  agentId?: string | null;
  theme: PluginTheme;
  onSend?: (message: string) => Promise<void>;
  scopePrefix?: string;
}) {
  const scrollRef = useRef<View | null>(null);
  const syncHorizontalContainment = useCallback(() => {
    if (Platform.OS !== "web") return;
    const node = scrollRef.current as unknown as {
      scrollWidth: number;
      clientWidth: number;
      style: { overscrollBehaviorX: string };
    } | null;
    // Only trap gestures on actual horizontal overflow. Plain text must still
    // allow the user to initiate a page swipe from inside the message.
    if (node) {
      node.style.overscrollBehaviorX = node.scrollWidth > node.clientWidth ? "contain" : "auto";
    }
  }, []);
  useLayoutEffect(syncHorizontalContainment, [syncHorizontalContainment, text]);

  const RichMessageComp = (
    PluginUi as unknown as {
      RichMessage?: React.ComponentType<{ children: string; agentId?: string }>;
    }
  ).RichMessage;
  const MarkdownComp = (
    PluginUi as unknown as {
      Markdown?: React.ComponentType<{ children: string }>;
    }
  ).Markdown;

  const segments = useMemo(
    () => splitMarkdownAndUiBlocks(neutralizeUnfinishedBlocks(text)),
    [text],
  );
  const renderMarkdown = (value: string, key?: number) =>
    MarkdownComp ? (
      <MarkdownComp key={key}>{value}</MarkdownComp>
    ) : (
      <Text key={key} style={[styles.fallbackText, { color: theme.colors.foreground }]}>
        {value}
      </Text>
    );
  const content =
    RichMessageComp && !segments.length ? (
      <RichMessageComp agentId={agentId ?? undefined}>
        {neutralizeUnfinishedBlocks(text)}
      </RichMessageComp>
    ) : (
      segments.map((segment, index) => {
        if (segment.kind === "app") {
          if (Platform.OS !== "web") return renderMarkdown(segment.raw, index);
          return (
            <InlineAppBlock
              key={`app-${index}`}
              source={segment.source}
              theme={theme}
              fallback={renderMarkdown(segment.raw)}
            />
          );
        }
        // Empty, unfinished and quoted app fences must stay literal even on hosts with timeline transforms.
        if (RichMessageComp && segment.kind === "markdown" && !appFence.test(segment.text)) {
          return (
            <RichMessageComp key={index} agentId={agentId ?? undefined}>
              {segment.text}
            </RichMessageComp>
          );
        }
        if (segment.kind === "ui") {
          return (
            <InlineGenUiBlock
              key={`ui-${index}`}
              scope={`${scopePrefix}:${agentId ?? "self"}:${index}:${propsKey(segment.source)}`}
              source={segment.source}
              theme={theme}
              onSend={onSend}
              fallback={renderMarkdown(segment.raw)}
            />
          );
        }
        return renderMarkdown(segment.text, index);
      })
    );

  return (
    <View
      ref={scrollRef}
      onLayout={Platform.OS === "web" ? syncHorizontalContainment : undefined}
      style={[
        styles.richScrollWrap,
        {
          overflowX: "auto",
          overflowY: "visible",
          WebkitOverflowScrolling: "touch",
          touchAction: "pan-x pan-y",
        } as never,
      ]}
    >
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  richScrollWrap: {
    width: "100%",
    minWidth: 0,
  },
  fallbackText: {
    fontSize: 13.5,
    lineHeight: 20,
  },
});
