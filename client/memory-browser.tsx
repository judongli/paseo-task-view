import React, { useId, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { browseMemoryRpc, type MemoryBrowseInput, type MemoryContext, type MemoryProject } from "../shared/project-memory";

type Frame = { request: MemoryBrowseInput; project?: MemoryProject };
const kinds: Record<string, string> = {
  workspace: "工作区", route: "进展图", decision: "方案", decided: "决定",
  submitted: "提审", review: "验收", close: "收尾",
};

type Props = {
  theme: PluginTheme;
  context?: MemoryContext;
  hidden: boolean;
  onManage: () => void;
  onClose: () => void;
};

export function MemoryBrowser({ theme: { colors: c }, context, hidden, onManage, onClose }: Props) {
  // Freeze the explicit selection on entry. Background roster/scroll changes must
  // not switch projects underneath an open source or original-file editor.
  const [initial] = useState(context);
  const [search, setSearch] = useState("");
  const [stack, setStack] = useState<Frame[]>(() => [{ request: { view: "index", context } }]);
  const frame = stack[stack.length - 1];
  const { request, project } = frame;
  const browse = useRpc(browseMemoryRpc);
  const instance = useId();
  const result = useQuery({
    queryKey: ["paseo-task-view", "memory-browser", instance, request],
    queryFn: () => browse(request), enabled: !hidden, retry: false, gcTime: 0, refetchOnWindowFocus: true,
    refetchInterval: hidden || (request.view === "source" && !request.section) ? false : 15000,
  });
  const data = result.data;
  const push = (next: Frame) => setStack(previous => [...previous, next]);
  const back = () => {
    const previous = stack[stack.length - 2]?.request;
    setSearch(previous?.view === "overview" ? previous.keyword ?? "" : "");
    setStack(frames => frames.slice(0, -1));
  };
  const find = (value: string) => {
    if (!project) return;
    const keyword = value.trim();
    setSearch(keyword);
    const firstResult = stack.findIndex(f => f.request.view === "overview" && f.request.keyword);
    const origin = firstResult === -1 ? stack : stack.slice(0, firstResult);
    setStack(keyword ? [...origin, { project, request: { view: "overview", projectKey: project.projectKey, keyword } }] : origin);
  };
  const atIndex = request.view === "index";
  const scoped = atIndex && !!request.context;
  const current = data?.view === "index" && scoped && data.items.some(item => item.current);
  const muted = { color: c.foregroundMuted };
  const ink = { color: c.foreground };
  const action = (id: string, label: string, onPress: () => void, active = false) => (
    <Pressable testID={id} accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => [s.action, { backgroundColor: active || pressed ? c.surface2 : "transparent" }]}>
      <Text style={[s.actionLabel, active ? ink : muted]}>{label}</Text>
    </Pressable>
  );
  const card = (id: string, title: string, metadata: string, onPress: () => void, tag?: string, snippet?: string) => (
    <Pressable testID={id} key={id} onPress={onPress} accessibilityRole="button"
      style={({ pressed }) => [s.card, { borderColor: c.border, backgroundColor: pressed ? c.surface2 : c.surface1 }]}>
      <View style={s.flex}>
        {tag && <Text style={[s.small, { color: c.accent, fontWeight: "600" }]}>{tag}</Text>}
        <Text numberOfLines={2} style={[s.title, ink]}>{title}</Text>
        {snippet && <Text numberOfLines={3} style={[s.small, ink]}>{snippet}</Text>}
        {!!metadata && <Text numberOfLines={2} style={[s.small, muted]}>{metadata}</Text>}
      </View>
      <Icon name="ChevronRight" size={16} color={c.foregroundMuted} />
    </Pressable>
  );
  const searching = request.view === "overview" && !!request.keyword;
  const history = request.view === "overview" && request.section === "history";
  const knowledge = request.view === "overview" && request.section === "knowledge";
  const groups = data?.view !== "overview" ? [] : searching ? [
    { name: "搜索结果", items: data.items },
  ] : [
    { name: "项目概述", items: data.items.filter(row => row.stage === "项目档案") },
    { name: "专题", items: data.items.filter(row => row.stage === "专题") },
    { name: "其他资料", items: data.items.filter(row => row.workspaceId === "待核" && !["项目档案", "专题"].includes(row.stage)) },
    { name: "任务与决定", items: data.items.filter(row => row.workspaceId !== "待核") },
  ];
  return (
    <View testID="memory-browser" style={[s.body, hidden && { display: "none" }]}>
      <View style={[s.bar, { borderColor: c.border }]}>
        {stack.length > 1 && action("memory-back", "‹ 返回", back)}
        <Text accessibilityRole="header" numberOfLines={1} style={[s.heading, ink]}>
          {atIndex ? "记忆索引" : history ? "任务历史" : request.view === "overview" ? "项目概览" : "脱敏出处"}
        </Text>
        {action("memory-manage", "管理原文件", onManage)}
        <Pressable testID="memory-close" accessibilityRole="button" accessibilityLabel="关闭记忆" onPress={onClose} style={s.action}>
          <Icon name="X" size={18} color={c.foreground} />
        </Pressable>
      </View>
      {request.view === "overview" && <View style={[s.search, { borderColor: c.border }]}>
        <TextInput testID="memory-search" accessibilityLabel="搜索项目记忆" value={search}
          maxLength={100} onChangeText={setSearch} onSubmitEditing={() => find(search)}
          placeholder="搜标题、正文或来源标识" placeholderTextColor={c.foregroundMuted}
          returnKeyType="search" style={[s.input, ink, { backgroundColor: c.surface1, borderColor: c.border }]} />
        {(search || request.keyword) ? action("memory-clear", "清空", () => find("")) : null}
        {action("memory-find", "搜索", () => find(search), true)}
      </View>}
      <ScrollView key={JSON.stringify(request)} style={s.body} contentContainerStyle={s.content}>
        {atIndex && initial && <View style={s.line}>
          {action("memory-current", "当前项目", () => setStack([{ request: { view: "index", context: initial } }]), scoped)}
          {action("memory-global", "全局", () => setStack([{ request: { view: "index" } }]), !scoped)}
        </View>}
        {project && <Text style={[s.project, ink]}>{project.name} <Text style={[s.small, muted]}> · {project.projectKey.slice(0, 6)}</Text></Text>}
        {result.isPending ? <ActivityIndicator color={c.accent} /> : result.isError ? (
          <View style={s.line}>
            <Text style={[s.small, muted]}>记忆暂不可用或出处已更新</Text>
            {action("memory-retry", "重试", () => void result.refetch(), true)}
          </View>
        ) : data?.view === "index" ? <>
          <Text style={[s.small, muted]}>{current ? "当前工作区所属项目" : scoped ? "未找到当前项目，已列出全局索引" : "全局索引 · " + data.projectCount + " 个项目"}</Text>
          {data.items.filter(item => !current || item.current).map(item =>
            card("memory-project-" + item.projectKey, item.name,
              (item.global ? "" : item.topics + " 个专题  ·  ") + item.tasks + " 个工作区  ·  " + item.projectKey.slice(0, 6),
              () => push({ request: { view: "overview", section: "knowledge", projectKey: item.projectKey }, project: item })))}
          {!data.items.length && <Text style={[s.title, muted]}>暂无记忆</Text>}
        </> : data?.view === "overview" ? <>
          {groups.map(group => group.items.length ? <View key={group.name} style={s.group}>
            <Text style={[s.label, muted]}>{group.name}</Text>
            {group.items.map(row => card("memory-row-" + row.sourceId, row.title,
              knowledge ? "" : [kinds[row.kind] ?? row.kind, row.at === "待核" ? "" : row.at.slice(0, 10), row.supersededBy ? "已被取代" : ""].filter(Boolean).join("  ·  "),
              () => push({ request: { view: "source", projectKey: project!.projectKey, sourceId: row.sourceId, section: row.workspaceId === "待核" ? "knowledge" : undefined, offset: row.matchOffset }, project }), knowledge ? undefined : row.stage, row.snippet))}
          </View> : null)}
          {!data.items.length && <Text style={[s.title, muted]}>{request.view === "overview" && request.keyword ? "本项目没有匹配的记忆" : history ? "暂无任务记录" : "暂无项目档案或专题"}</Text>}
          {knowledge && project && action("memory-history", "追溯任务历史 →", () =>
            push({ project, request: { view: "overview", section: "history", projectKey: project.projectKey } }), true)}
        </> : data?.view === "source" ? (
          <View testID="memory-evidence" style={s.group}>
            <Text style={[s.label, { color: c.accent }]}>{data.item.stage}  ·  {kinds[data.item.kind] ?? data.item.kind}</Text>
            <Text selectable style={[s.title, ink]}>{data.item.title}</Text>
            <View style={[s.evidence, { backgroundColor: c.surface1, borderColor: c.border }]}>
              <Text selectable style={[s.text, ink]}>{data.content || "待核"}</Text>
            </View>
            {[
              ["来源标识", data.item.sourceId], ["工作区", data.item.workspaceId], ["事项", data.item.thingId], ["Leader", data.item.leaderId],
              ["时间", data.item.at], ["验收单", data.item.reviewId], ["取代", data.item.supersedes], ["已被取代", data.item.supersededBy],
              ["邻近消息", data.location],
            ].map(([name, value]) => value && value !== "待核" ? <View key={name} style={s.meta}>
              <Text style={[s.small, s.metaLabel, muted]}>{name}</Text>
              <Text selectable style={[s.small, s.flex, ink]}>{value}</Text>
            </View> : null)}
          </View>
        ) : null}
        {request.view === "source" && !!request.offset && action("memory-start", "从头查看", () =>
          push({ request: { ...request, offset: 0 }, project }))}
        {data?.nextOffset != null && !current && action("memory-next", "下一页 →",
          () => push({ request: { ...request, offset: data.nextOffset! }, project }), true)}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  search: { flexDirection: "row", alignItems: "center", padding: 12, gap: 4, borderBottomWidth: 1 },
  input: { flex: 1, minWidth: 0, minHeight: 38, borderWidth: 1, borderRadius: 9, paddingHorizontal: 9, fontSize: 13 },
  body: { flex: 1, minHeight: 0, minWidth: 0 },
  flex: { flex: 1, minWidth: 0, gap: 4 },
  bar: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8, minHeight: 54, borderBottomWidth: 1 },
  heading: { flex: 1, fontWeight: "700", fontSize: 16, paddingHorizontal: 4 },
  project: { fontWeight: "700", fontSize: 20, lineHeight: 28 },
  content: { padding: 16, gap: 14, paddingBottom: 36 },
  action: { minHeight: 36, paddingHorizontal: 9, alignItems: "center", justifyContent: "center", borderRadius: 9 },
  actionLabel: { fontWeight: "600", fontSize: 13 },
  line: { flexDirection: "row", gap: 5, flexWrap: "wrap", alignItems: "center" },
  group: { gap: 9 },
  label: { fontWeight: "600", fontSize: 13, marginTop: 6 },
  card: { borderRadius: 12, padding: 13, borderWidth: 1, gap: 8, flexDirection: "row", alignItems: "center" },
  title: { fontSize: 15, fontWeight: "600", lineHeight: 21 },
  small: { fontSize: 12, lineHeight: 18 },
  text: { fontSize: 14, lineHeight: 23 },
  evidence: { padding: 14, borderRadius: 12, borderWidth: 1, marginVertical: 5 },
  meta: { flexDirection: "row", gap: 10 },
  metaLabel: { width: 64 },
});
