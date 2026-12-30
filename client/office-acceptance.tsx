import React, { useEffect, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import {
  officeAcceptanceCommitRpc,
  officeAcceptancePreviewRpc,
  officeAcceptanceActionSchema,
  type OfficeAcceptanceItem as Item,
  type OfficeAcceptanceAction as Action,
  type OfficeAcceptancePreview as Preview,
  type OfficeAcceptanceReceipt as Receipt,
} from "../shared/office-acceptance";
import { PROJECTED_GOAL_ID } from "../shared/route-projection";
import { ReportLightbox, type LightboxItem, type OpenLightbox } from "./acceptance-report";
import {
  actionLabel,
  approvalBlocks,
  currentAction,
  groupFor,
  itemKey,
  reportMatter,
  versionKey,
} from "./office-acceptance-logic";
import {
  Button,
  Card,
  Line,
  MeetingContext,
  OfficeReport,
  Pictures,
  Replacement,
  VersionDetails,
  useMeeting,
  s,
  type Feedback,
} from "./office-acceptance-report";
import type { PendingMatter } from "./office-work-panel-logic";

type Props = {
  theme: PluginTheme;
  initial: string | null;
  items: Item[];
  warnings: string[];
  leaderId?: string;
  ask: (matter: PendingMatter) => void;
  close: () => void;
  refresh: () => Promise<unknown>;
};

function ApprovalSummary({ thing }: { thing: Item["thing"] }) {
  const {
    theme: { colors },
  } = useMeeting();
  const [expanded, setExpanded] = useState(false);
  const report = thing.report;
  const summary =
    report?.summary.trim() || thing.verificationSummary?.trim() || thing.summary.trim() || "未提供交付摘要";
  const checks = [...thing.acceptanceCriteria, ...thing.steps.flatMap((step) => step.acceptanceCriteria)];
  const manual = checks.filter((c) => c.kind === "manual" && c.passed && c.verifiedBy === "user").length;
  const auto = checks.filter((c) => c.kind === "auto" && c.passed).length;
  const shots = new Set(report?.screenshots.map((shot) => shot.path));
  const risks = new Set(report?.leftovers ?? []);
  const issues = [...risks];
  for (const step of thing.steps) {
    step.verification?.screenshots.forEach((shot) => shots.add(shot.path));
    for (const issue of step.verification?.leftovers ?? []) {
      if (!risks.has(issue)) issues.push(step.title + " · " + issue);
    }
  }
  const evidence =
    checks.find((c) => c.evidence?.trim())?.evidence?.trim() ||
    thing.steps.find((step) => step.verification?.evidence?.trim())?.verification?.evidence?.trim();
  return (
    <>
      <Line>{!expanded && summary.length > 180 ? summary.slice(0, 180) + "…" : summary}</Line>
      {summary.length > 180 && (
        <View style={s.row}>
          <Button label={expanded ? "收起摘要" : "展开完整摘要"} press={() => setExpanded(!expanded)} />
        </View>
      )}
      {issues.length > 0 ? (
        <View
          style={{
            borderLeftWidth: 3,
            borderColor: colors.statusDanger,
            backgroundColor: colors.surface0,
            padding: 9,
            gap: 4,
          }}
        >
          {issues.map((issue, i) => (
            <Line key={i} tone="danger">
              遗留 · {issue}
            </Line>
          ))}
        </View>
      ) : (
        <Line tone={report?.leftovers ? "accent" : "danger"}>
          {report?.leftovers ? "报告无遗留" : "报告未说明遗留，请核对摘要"}
        </Line>
      )}
      <Line tone="muted">
        证据 · 自动通过 {auto} 项 · 人工核实 {manual} 项 · 截图 {shots.size} 张
        {evidence && "　" + (evidence.length > 90 ? evidence.slice(0, 90) + "…" : evidence)}
      </Line>
    </>
  );
}

function Decision({ item, action, open }: { item: Item; action: Action; open: OpenLightbox }) {
  const { thing } = item;
  const node =
    action.action === "manual" && action.nodeId !== PROJECTED_GOAL_ID
      ? thing.steps.find((s) => s.id === action.nodeId)
      : thing;
  const target =
    action.action === "supersede"
      ? item.replacements.find((r) => versionKey(r.ref) === versionKey(action.replacement))
      : null;
  return (
    <Card>
      <Line tone="accent">
        {action.action === "approve" ? "通过" : target ? "按替代收起" : actionLabel([action])} ·{" "}
        {item.workspaceName}
      </Line>
      <Line tone="title">{thing.title}</Line>
      {action.action === "approve" && <ApprovalSummary thing={thing} />}
      <VersionDetails value={action.ref} />
      {action.action === "manual" && (
        <Line>
          {node?.title} · {node?.acceptanceCriteria.find((c) => c.id === action.criterionId)?.text}
        </Line>
      )}
      {action.action === "reject" && (
        <>
          <Line>{action.comment}</Line>
          <Pictures images={action.images ?? []} open={open} />
        </>
      )}
      {action.action === "supersede" && (
        <>
          <Line>替代为「{target?.title}」</Line>
          <VersionDetails value={action.replacement} label="替代版本" />
          <Line>依据 · {action.reason}</Line>
        </>
      )}
    </Card>
  );
}

function Candidate({
  item,
  selected,
  select,
  read,
  held,
  hold,
}: {
  held: boolean;
  hold: () => void;
  item: Item;
  selected?: Action;
  select: (a?: Action) => void;
  read: () => void;
}) {
  const [replace, setReplace] = useState(false);
  const { thing, ref } = item;
  const target =
    selected?.action === "supersede" &&
    item.replacements.find((r) => versionKey(r.ref) === versionKey(selected.replacement));
  return (
    <Card>
      <Line tone="muted">
        {item.workspaceName} · {item.leaderName || "负责人未匹配"} · {ref.thingId}
      </Line>
      <Line tone="title">{thing.title}</Line>
      {held && !selected && <Line tone="muted">已暂留 · 全选时跳过，可手动选入</Line>}
      <Line>{thing.report?.summary?.split("\n")[0].slice(0, 140) || thing.summary}</Line>
      {!!thing.report?.leftovers?.length && <Line tone="danger">遗留 · {thing.report.leftovers.join("、")}</Line>}
      {target && selected.action === "supersede" ? (
        <Line>
          由「{target.title}」取代 · {selected.reason}
        </Line>
      ) : (
        !!approvalBlocks(item).length && <Line tone="danger">{approvalBlocks(item).join(" · ")}</Line>
      )}
      <View style={s.row}>
        {selected ? (
          <Button label="排除" checked press={() => select()} />
        ) : (
          groupFor(item) === "可验收" &&
          !replace && <Button label="选入通过" checked={false} press={() => select({ action: "approve", ref })} />
        )}
        <Button label="查看报告" press={read} />
        {!selected && thing.reviewStatus === "pending" && !!ref.reviewId && !!item.replacements.length && (
          <Button
            label={replace ? "取消替代" : "指定替代"}
            press={() => {
              if (!replace) hold();
              setReplace(!replace);
            }}
          />
        )}
      </View>
      {replace && !selected && (
        <Replacement
          item={item}
          select={(a) => {
            setReplace(false);
            select(a);
          }}
        />
      )}
    </Card>
  );
}

type Result = { item: Item; receipt?: Receipt; error?: string };
export function OfficeAcceptance({ theme, initial, items, warnings, leaderId, ask, close, refresh }: Props) {
  const previewRpc = useRpc(officeAcceptancePreviewRpc);
  const commitRpc = useRpc(officeAcceptanceCommitRpc);
  const [stale, setStale] = useState(false);
  const [rejecting, setRejecting] = useState<string>();
  const scroll = useRef<ScrollView>(null);
  const [detail, setDetail] = useState(initial);
  const [held, setHeld] = useState<string[]>([]);
  const [choices, setChoices] = useState<Action[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [drafts, setDrafts] = useState<Record<string, Feedback>>({});
  const [light, setLight] = useState<{ items: LightboxItem[]; index: number }>();
  const open: OpenLightbox = (items, index) => setLight({ items, index });
  const active = items.find((i) => itemKey(i.ref) === detail);
  const activeVersion = active && versionKey(active.ref);
  // Report images use a path-only key. Isolate the cache so an overwritten file
  // cannot show evidence from a different host or an earlier review.
  const imageClient = React.useMemo(() => new QueryClient(), [activeVersion]);
  const show = !!activeVersion && rejecting === activeVersion;
  const selected = choices.filter((a) => currentAction(a, items));
  const valid = !stale && preview?.actions.every((a) => currentAction(a, items));
  const reserved = new Set(selected.flatMap((a) => (a.action === "supersede" ? [itemKey(a.replacement)] : [])));
  const groups = ["可验收", "已被取代", "需单看"] as const;

  useEffect(() => {
    if (!preview) return;
    const left = Date.parse(preview.expiresAt) - Date.now();
    const expire = () => {
      setPreview(undefined);
      setError("清单已过期或版本已变更，请刷新后重新预览。");
    };
    if (!valid || !(left > 0)) return expire();
    const timer = setTimeout(expire, left);
    return () => clearTimeout(timer);
  }, [preview, valid]);

  function choose(next: Action[]) {
    setPreview(undefined);
    setChoices(next);
    setError("");
  }
  function hold(item: Item) {
    setHeld((prev) => Array.from(new Set([...prev, versionKey(item.ref)])));
    toggle(item);
  }
  function toggle(item: Item, action?: Action) {
    if (action) setHeld((prev) => prev.filter((k) => k !== versionKey(item.ref)));
    const rest = selected.filter((a) => itemKey(a.ref) !== itemKey(item.ref));
    choose(action ? [...rest, action] : rest);
  }
  async function reload() {
    try {
      await refresh();
      setStale(false);
    } catch {
      setStale(true);
      setError("读取最新版失败，请刷新核对后再操作。");
    }
  }
  async function prepare(actions: Action[]) {
    if (stale) {
      setError("请先刷新版本再预览。");
      return;
    }
    if (
      actions.some(
        (a) => a.action === "supersede" && actions.some((b) => itemKey(b.ref) === itemKey(a.replacement)),
      )
    ) {
      setError("替代对象不可在同一清单内修改，请先排除替代对象。");
      return;
    }
    if (lock.current || !actions.length || !actions.every((a) => currentAction(a, items))) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const request = actions.map((a) => officeAcceptanceActionSchema.parse(a));
      const response = await previewRpc({ actions: request });
      // Accept ordering changes only. Never confirm a different version, target, or attachment.
      const signature = (a: Action) => JSON.stringify(officeAcceptanceActionSchema.parse(a));
      if (JSON.stringify(request.map(signature).sort()) !== JSON.stringify(response.actions.map(signature).sort()))
        throw new Error("预览与选择不一致，请刷新核对。");
      setPreview(response);
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法生成预览，请重新核对。");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function confirm() {
    if (lock.current || !preview || !valid || !(Date.parse(preview.expiresAt) > Date.now())) return;
    lock.current = true;
    setBusy(true);
    setPreview(undefined);
    setError("");
    const targets = preview.actions.map((a) => items.find((i) => versionKey(i.ref) === versionKey(a.ref))!);
    const remaining = selected.filter((a) => !targets.some((i) => itemKey(i.ref) === itemKey(a.ref)));
    setChoices(remaining);
    try {
      const { receipts } = await commitRpc({ previewId: preview.previewId, confirmed: true });
      setResults(
        targets.map((item) => ({
          item,
          receipt: receipts.find((r) => versionKey(r.ref) === versionKey(item.ref)),
        })),
      );
      if (preview.actions[0].action !== "manual" && receipts.some((r) => r.status === "applied")) setDetail(null);
    } catch (e) {
      setResults(targets.map((item) => ({ item, error: e instanceof Error ? e.message : "网络异常" })));
    } finally {
      await reload();
      lock.current = false;
      setBusy(false);
    }
  }

  const padding = {
    padding: 12,
    gap: 10,
    paddingBottom: 32,
    width: "100%" as const,
    maxWidth: 900,
    alignSelf: "center" as const,
  };
  const back = () => {
    setError("");
    if (detail) setDetail(null);
    else close();
  };
  const controls = { padding: 10, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 };
  return (
    <QueryClientProvider client={imageClient}>
      <MeetingContext.Provider value={{ theme, busy }}>
        <View testID="office-acceptance" style={{ flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 }}>
          <View style={[s.row, controls, { borderBottomWidth: 1 }]}>
            <Button
              label={preview ? "返回改选" : detail ? "返回清单" : "返回待处理"}
              press={preview ? () => setPreview(undefined) : back}
            />
            <Line tone="title">{preview ? "最终确认" : "验收会"}</Line>
            {busy && <Line tone="muted">处理中…</Line>}
            {!preview && (
              <Button
                label="刷新版本"
                press={async () => {
                  if (lock.current) return;
                  lock.current = true;
                  setBusy(true);
                  choose([]);
                  await reload();
                  lock.current = false;
                  setBusy(false);
                }}
              />
            )}
          </View>
          {!!error && (
            <ScrollView style={{ maxHeight: 90, flexGrow: 0 }} contentContainerStyle={{ padding: 8 }}>
              <Line tone="danger">{error}</Line>
            </ScrollView>
          )}
          {!preview && !!results.length && (
            <ScrollView
              testID="office-receipts"
              style={{ maxHeight: "30%", flexGrow: 0 }}
              contentContainerStyle={{ padding: 10, gap: 5 }}
            >
              <View style={s.row}>
                <Line tone="accent">逐项回执 · {results.length}</Line>
                <Button label="收起回执" press={() => setResults([])} />
              </View>
              {results.map(({ item, receipt, error }) => (
                <Line key={versionKey(item.ref)} tone={receipt?.status === "applied" ? "accent" : "danger"}>
                  {item.workspaceName} / {item.thing.title} · {item.ref.thingId} ·{" "}
                  {receipt
                    ? { applied: "已写入", skipped: "已跳过", error: "失败" }[receipt.status] +
                      " · " +
                      receipt.message
                    : "结果未知，请刷新核对 · " + (error || "缺少回执")}
                  {receipt?.warning && " · " + receipt.warning}
                </Line>
              ))}
            </ScrollView>
          )}
          <ScrollView
            style={{ flex: 1, display: detail || preview ? "none" : "flex" }}
            contentContainerStyle={padding}
          >
            {warnings.map((w, i) => (
              <Line key={i} tone="danger">
                {w}
              </Line>
            ))}
            <Line tone="muted">
              共 {items.length} 项 · 仅处理明确选入的事项。指定替代后，旧项归入「已被取代」。
            </Line>
            <View style={s.row}>
              <Button
                label="选中全部可验项"
                press={() =>
                  choose([
                    ...selected.filter((a) => a.action === "supersede"),
                    ...items
                      .filter(
                        (i) =>
                          !held.includes(versionKey(i.ref)) &&
                          !reserved.has(itemKey(i.ref)) &&
                          groupFor(
                            i,
                            selected.find((a) => itemKey(a.ref) === itemKey(i.ref)),
                          ) === "可验收",
                      )
                      .map((i) => ({ action: "approve" as const, ref: i.ref })),
                  ])
                }
              />
              <Button label="清空选择" disabled={!choices.length} press={() => choose([])} />
            </View>
            {groups.map((group) => {
              const rows = items.filter(
                (i) =>
                  groupFor(
                    i,
                    selected.find((a) => itemKey(a.ref) === itemKey(i.ref)),
                  ) === group,
              );
              return (
                <React.Fragment key={group}>
                  <Line tone="accent">
                    {group}　{rows.length}
                  </Line>
                  {rows.map((i) => (
                    <Candidate
                      key={versionKey(i.ref)}
                      item={i}
                      held={held.includes(versionKey(i.ref))}
                      hold={() => hold(i)}
                      selected={selected.find((a) => itemKey(a.ref) === itemKey(i.ref))}
                      select={(a) => toggle(i, a)}
                      read={() => {
                        setError("");
                        setDetail(itemKey(i.ref));
                      }}
                    />
                  ))}
                </React.Fragment>
              );
            })}
          </ScrollView>
          {detail && (
            <ScrollView
              ref={scroll}
              key={detail}
              style={{ flex: 1, display: preview ? "none" : "flex" }}
              contentContainerStyle={padding}
            >
              {active ? (
                <OfficeReport
                  key={versionKey(active.ref)}
                  item={active}
                  show={show}
                  setShow={(v) => setRejecting(v ? activeVersion : undefined)}
                  open={open}
                  preview={(a) => void prepare([a])}
                  ask={() => ask(reportMatter(active))}
                  here={!!leaderId && leaderId === active.leaderId}
                  feedback={drafts[versionKey(active.ref)] ?? { comment: "", images: [] }}
                  edit={(draft) => setDrafts((prev) => ({ ...prev, [versionKey(active.ref)]: draft }))}
                />
              ) : (
                <Line>该项已不在当前清单，请返回核对。</Line>
              )}
            </ScrollView>
          )}
          {preview && valid && (
            <ScrollView testID="office-final-list" contentContainerStyle={padding} style={{ flex: 1 }}>
              <Line tone="danger">
                确认后立即写入以下事项 · 有效至 {new Date(preview.expiresAt).toLocaleTimeString()}
              </Line>
              {preview.actions.map((a) => (
                <Decision
                  key={versionKey(a.ref)}
                  action={a}
                  open={open}
                  item={items.find((i) => versionKey(i.ref) === versionKey(a.ref))!}
                />
              ))}
              <Button primary label={"确认" + actionLabel(preview.actions)} press={() => void confirm()} />
            </ScrollView>
          )}
          {!preview && (
            <View style={[s.row, controls, { borderTopWidth: 1 }]}>
              {detail ? (
                <>
                  <Button
                    label="暂留"
                    press={() => {
                      if (active) hold(active);
                      back();
                    }}
                  />
                  {active && active.thing.reviewStatus === "pending" && (
                    <>
                      <Button
                        label="打回修改"
                        disabled={!active.leaderId}
                        press={() => {
                          hold(active);
                          setRejecting(activeVersion);
                          requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }));
                        }}
                      />
                      <Button
                        label="预览通过"
                        primary
                        disabled={
                          stale ||
                          groupFor(
                            active,
                            selected.find((a) => itemKey(a.ref) === detail),
                          ) !== "可验收" ||
                          show
                        }
                        press={() => void prepare([{ action: "approve", ref: active.ref }])}
                      />
                    </>
                  )}
                </>
              ) : (
                <>
                  <Line>{actionLabel(selected)}</Line>
                  <Button
                    primary
                    label="预览清单"
                    disabled={stale || !selected.length}
                    press={() => void prepare(selected)}
                  />
                </>
              )}
            </View>
          )}
          {light && (
            <ReportLightbox
              {...light}
              onIndex={(index) => setLight({ ...light, index })}
              onClose={() => setLight(undefined)}
            />
          )}
        </View>
      </MeetingContext.Provider>
    </QueryClientProvider>
  );
}
