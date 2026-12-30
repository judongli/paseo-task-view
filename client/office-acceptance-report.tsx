import React, { useContext, useRef, useState } from "react";
import { Image, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { OfficeAcceptanceAction as Action, OfficeAcceptanceItem as Item } from "../shared/office-acceptance";
import { reviewImagesSchema, type AcceptanceCriterion, type ReportScreenshot } from "../shared/plan-contracts";
import { PROJECTED_GOAL_ID } from "../shared/route-projection";
import { Leftovers, ReportMarkdown, ShotCarousel, type OpenLightbox } from "./acceptance-report";
import { OfficeImageInput } from "./office-image-input";
import { approvalBlocks, versionKey } from "./office-acceptance-logic";
import type { OfficeImage } from "./office-logic";

export const MeetingContext = React.createContext<{ theme: PluginTheme; busy: boolean } | null>(null);
export const useMeeting = () => useContext(MeetingContext)!;

export function Button({
  label,
  press,
  primary,
  disabled,
  checked,
}: {
  label: string;
  press: () => void;
  primary?: boolean;
  disabled?: boolean;
  checked?: boolean;
}) {
  const {
    theme: { colors: c },
    busy,
  } = useMeeting();
  const off = busy || disabled;
  return (
    <Pressable
      accessibilityRole={checked === undefined ? "button" : "checkbox"}
      accessibilityLabel={label}
      accessibilityState={{ disabled: off, checked }}
      disabled={off}
      onPress={press}
      style={({ pressed }) => [
        s.button,
        {
          borderColor: primary ? c.accent : c.border,
          backgroundColor: primary ? c.accent : c.surface1,
          opacity: off ? 0.48 : pressed ? 0.72 : 1,
        },
      ]}
    >
      <Text style={{ fontSize: 13, fontWeight: "600", color: primary ? c.accentForeground : c.accent }}>
        {checked === undefined ? "" : checked ? "☑  " : "☐  "}
        {label}
      </Text>
    </Pressable>
  );
}

export function Line({
  children,
  tone,
}: {
  children: React.ReactNode;
  tone?: "title" | "muted" | "danger" | "accent";
}) {
  const {
    theme: { colors: c },
  } = useMeeting();
  return (
    <Text
      selectable
      style={{
        fontSize: tone === "title" ? 16 : tone === "muted" ? 12 : 13,
        lineHeight: tone === "title" ? 23 : 20,
        fontWeight: tone === "title" || tone === "accent" ? "700" : "400",
        color:
          tone === "danger"
            ? c.statusDanger
            : tone === "muted"
              ? c.foregroundMuted
              : tone === "accent"
                ? c.accent
                : c.foreground,
      }}
    >
      {children}
    </Text>
  );
}

export function Card({ children }: { children: React.ReactNode }) {
  const {
    theme: { colors: c },
  } = useMeeting();
  return <View style={[s.card, { borderColor: c.border, backgroundColor: c.surface1 }]}>{children}</View>;
}

function shortVersion(version: string) {
  return version.length > 12 ? version.slice(0, 10) + "…" : version;
}

export function VersionDetails({ value, label = "当前版本" }: { value: Item["ref"]; label?: string }) {
  const [expanded, setExpanded] = useState(false);
  const {
    theme: { colors },
  } = useMeeting();
  return (
    <View style={{ gap: 4 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((v) => !v)}
        style={[s.row, { paddingVertical: 3 }]}
      >
        <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
          {label} {shortVersion(value.version)}
        </Text>
        <Text style={{ fontSize: 12, color: colors.accent }}>{expanded ? "收起详情 ▴" : "完整版本与 ID ▾"}</Text>
      </Pressable>
      {expanded && (
        <Line tone="muted">
          完整版本 {value.version}
          {"\n"}
          工作区 ID {value.workspaceId}
          {"\n"}
          事项 ID {value.thingId}
          {"\n"}
          提审 ID {value.reviewId ?? "未提审"}
        </Line>
      )}
    </View>
  );
}

export function Pictures({
  images,
  remove,
  open,
}: {
  images: OfficeImage[];
  remove?: (index: number) => void;
  open: OpenLightbox;
}) {
  const items = images.map((im, i) => ({
    dataUrl: `data:${im.mimeType};base64,${im.data}`,
    caption: `附件 ${i + 1}`,
  }));
  return (
    <View style={s.row}>
      {items.map((im, i) => (
        <View key={i}>
          <Pressable accessibilityRole="button" accessibilityLabel={im.caption} onPress={() => open(items, i)}>
            <Image source={{ uri: im.dataUrl }} style={{ width: 82, height: 72 }} resizeMode="contain" />
          </Pressable>
          {remove && <Button label="移除" press={() => remove(i)} />}
        </View>
      ))}
    </View>
  );
}

export type Feedback = { comment: string; images: OfficeImage[] };
type ReportProps = {
  item: Item;
  preview: (action: Action) => void;
  open: OpenLightbox;
  ask: () => void;
  feedback: Feedback;
  edit: (draft: Feedback) => void;
  here: boolean;
  show: boolean;
  setShow: (v: boolean) => void;
};

function Checks({
  nodeId,
  criteria,
  shots,
  item,
  preview,
}: Pick<ReportProps, "item" | "preview"> & {
  nodeId: string;
  criteria: AcceptanceCriterion[];
  shots: ReportScreenshot[];
}) {
  const { theme } = useMeeting();
  return (
    <>
      {criteria.map((c, i) => {
        const manual = c.kind === "manual";
        const passed = c.passed && (!manual || c.verifiedBy === "user");
        const figures = shots.flatMap((shot, j) => (shot.criterionIds.includes(c.id) ? [j + 1] : []));
        return (
          <View key={c.id} style={[s.check, { borderColor: theme.colors.border }]}>
            <Line tone={passed ? "accent" : "danger"}>
              {manual ? "人工" : "自动"} · {passed ? "已通过" : "待核实"}
              {figures.length ? "  /  图 " + figures.join("、") : ""}
            </Line>
            <Line>
              {i + 1}. {c.text}
            </Line>
            {!!c.description && <ReportMarkdown text={c.description} theme={theme} />}
            <Line tone="muted">证据 · {c.evidence || "未提供"}</Line>
            {c.howToVerify.map((step, j) => (
              <Line key={j}>
                核对 {j + 1}　{step}
              </Line>
            ))}
            {manual && (nodeId !== PROJECTED_GOAL_ID || item.thing.reviewStatus === "pending") && (
              <View style={s.row}>
                <Button
                  label={passed ? "撤销确认" : "我已核实"}
                  press={() =>
                    preview({ action: "manual", ref: item.ref, nodeId, criterionId: c.id, passed: !passed })
                  }
                />
              </View>
            )}
          </View>
        );
      })}
    </>
  );
}

export function OfficeReport({ item, preview, open, ask, feedback, edit, here, show, setShow }: ReportProps) {
  const { theme, busy } = useMeeting();
  const { colors } = theme;
  const { thing: t, ref } = item;
  const input = useRef<TextInput>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");

  const blocks = approvalBlocks(item);
  const shots = t.report?.screenshots ?? [];
  return (
    <>
      <Card>
        <Line tone="accent">
          {item.workspaceName}　/　{item.leaderName || "负责人未匹配"}
        </Line>
        <Line tone="title">{t.title}</Line>
        <VersionDetails value={ref} />
        <Line tone="muted">更新于 {t.updatedAt}</Line>
        <Line tone="accent">原目标</Line>
        <ReportMarkdown text={t.goal || "未填写"} theme={theme} />
        {!item.leaderId && <Line tone="danger">负责人未匹配，无法邀请或打回。</Line>}
        <View style={s.row}>
          <Button
            label={here ? "带报告追问" : "请负责人入场讲解"}
            disabled={!item.leaderId || !item.leaderName}
            press={ask}
          />
          <Line tone="muted">填入聊天草稿，发送后仅供讨论</Line>
        </View>
      </Card>
      <Card>
        <Line tone="title">验收报告</Line>
        {[...new Set([t.report?.summary, t.verificationSummary, t.summary])].map((text) =>
          text ? <ReportMarkdown key={text} text={text} theme={theme} /> : null,
        )}
        {!t.report && <Line tone="muted">尚无正式报告，可先核实步骤。</Line>}
        <ShotCarousel shots={shots} theme={theme} onOpen={open} />
        <Leftovers items={t.report ? t.report.leftovers : null} theme={theme} />
        <Checks {...{ item, preview, shots }} nodeId={PROJECTED_GOAL_ID} criteria={t.acceptanceCriteria} />
      </Card>
      {t.steps.map((step, i) => {
        const v = step.verification;
        const shots = v?.screenshots ?? [];
        return (
          <Card key={step.id}>
            <Line tone="accent">
              步骤 {i + 1} · {{ done: "完成", doing: "进行中", todo: "待开始", failed: "失败" }[step.status]}
            </Line>
            <Line tone="title">{step.title}</Line>
            {[step.handoff, step.waitingOnUser, step.failureReason, v?.summary, v?.evidence].map((text, j) =>
              text ? <ReportMarkdown key={j} text={text} theme={theme} /> : null,
            )}
            <ShotCarousel shots={shots} theme={theme} onOpen={open} />
            <Leftovers items={v ? v.leftovers : null} theme={theme} />
            <Checks {...{ item, preview, shots }} nodeId={step.id} criteria={step.acceptanceCriteria} />
          </Card>
        );
      })}
      {(!!t.method || !!t.preview || !!t.decisions.length) && (
        <Card>
          <Line tone="title">原方案与决策</Line>
          {!!t.method && <ReportMarkdown text={t.method} theme={theme} />}
          {t.preview && (
            <>
              <ReportMarkdown text={t.preview.summary} theme={theme} />
              <ShotCarousel shots={t.preview.screenshots} theme={theme} onOpen={open} />
              <Leftovers items={t.preview.leftovers} theme={theme} />
            </>
          )}
          {t.decisions.map((d, i) => (
            <Line key={i}>
              {d.at} · {d.text}
              {d.reason && " · " + d.reason}
            </Line>
          ))}
        </Card>
      )}
      {(!!blocks.length || show) && (
        <Card>
          {!!blocks.length && <Line tone="danger">{blocks.join(" · ")}</Line>}
          {t.reviewStatus === "pending" && show && (
            <>
              <Button label="收起打回意见" press={() => setShow(false)} />
              <TextInput
                ref={input}
                multiline
                editable={!busy}
                placeholder="请写明问题和修改要求"
                placeholderTextColor={colors.foregroundMuted}
                style={[s.input, { color: colors.foreground, borderColor: colors.border }]}
                value={feedback.comment}
                onChangeText={(comment) => edit({ ...feedback, comment })}
              />
              <View style={s.row}>
                <OfficeImageInput
                  inputRef={input}
                  images={feedback.images}
                  disabled={busy}
                  onBusyChange={setReading}
                  onError={setError}
                  onChange={(images) => {
                    const check = reviewImagesSchema.safeParse(images);
                    setError(check.success ? "" : check.error.issues[0].message);
                    if (check.success) edit({ ...feedback, images: check.data });
                  }}
                />
                <Line tone="muted">可粘贴或选图 · 最多 4 张，共 4 MB</Line>
              </View>
              {!!error && <Line tone="danger">{error}</Line>}
              <Pictures
                images={feedback.images}
                open={open}
                remove={(i) => edit({ ...feedback, images: feedback.images.filter((_, j) => i !== j) })}
              />
              <Button
                label="预览打回"
                disabled={reading || !item.leaderId || !feedback.comment.trim()}
                press={() =>
                  preview({
                    action: "reject",
                    ref,
                    comment: feedback.comment.trim(),
                    images: reviewImagesSchema.parse(feedback.images),
                  })
                }
              />
            </>
          )}
        </Card>
      )}
    </>
  );
}

export function Replacement({ item, select }: { item: Item; select: (action: Action) => void }) {
  const {
    theme: { colors },
    busy,
  } = useMeeting();
  const [choice, choose] = useState("");
  const [reason, explain] = useState("");
  const target = item.replacements.find((r) => versionKey(r.ref) === choice);
  return (
    <>
      <Line tone="muted">明确替代事项并填写依据，仅收起旧项</Line>
      {item.replacements.map((r) => (
        <Button
          key={versionKey(r.ref)}
          label={`${r.title} · ${r.ref.thingId} · ${shortVersion(r.ref.version)}`}
          checked={choice === versionKey(r.ref)}
          press={() => {
            choose(versionKey(r.ref));
            explain("");
          }}
        />
      ))}
      {target && <VersionDetails key={choice} value={target.ref} label="替代版本" />}
      <TextInput
        multiline
        editable={!busy}
        placeholder="替代依据"
        placeholderTextColor={colors.foregroundMuted}
        value={reason}
        onChangeText={explain}
        style={[s.input, { color: colors.foreground, borderColor: colors.border }]}
      />
      <Button
        label="加入收起清单"
        disabled={!target || !reason.trim()}
        press={() =>
          target &&
          select({
            action: "supersede",
            ref: item.ref,
            replacement: target.ref,
            reason: reason.trim(),
          })
        }
      />
    </>
  );
}

export const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  card: { gap: 9, padding: 14, borderRadius: 12, borderWidth: 1, minWidth: 0 },
  check: { borderTopWidth: 1, paddingTop: 10, gap: 6 },
  button: { paddingVertical: 8, paddingHorizontal: 12, borderWidth: 1, borderRadius: 8, maxWidth: "100%" },
  input: { minHeight: 74, padding: 10, borderWidth: 1, borderRadius: 8, fontSize: 14, textAlignVertical: "top" },
});
