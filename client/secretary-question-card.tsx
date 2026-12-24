import React, { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { QuestionSelection, SecretaryQuestionCardData } from "../shared/secretary-questions";

type Props = {
  card: SecretaryQuestionCardData;
  theme: PluginTheme;
  onRespond: (answers: QuestionSelection[] | null) => Promise<void>;
};

export function SecretaryQuestionCard({ card, theme: { colors }, onRespond }: Props) {
  const { questions } = card;
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<QuestionSelection[]>(() =>
    questions.map(() => ({ selected: [], other: "" })),
  );
  const [pending, setPending] = useState<"dismiss" | "submit" | null>(null);
  const [error, setError] = useState("");
  const [resolved, setResolved] = useState(false);
  const locked = useRef(false);

  const question = questions[index];
  if (resolved || !question) return null;
  const answer = answers[index];
  const multiple = question.multiSelect;
  const last = index === questions.length - 1;
  const answered = questions.map((q, i) =>
    answers[i].selected.length > 0 || answers[i].other.trim().length > 0 ||
      (q.allowEmpty && q.allowOther),
  );
  const disabled = !!pending || (last ? !answered.every(Boolean) : !answered[index]);
  const dismissLabel = questions.find((q) => q.dismissLabel)?.dismissLabel || "关闭";

  function change(next: QuestionSelection) {
    setAnswers((prev) => prev.map((value, i) => (i === index ? next : value)));
    setError("");
  }

  function toggle(option: number) {
    const { selected } = answer;
    const next = selected.includes(option)
      ? selected.filter((i) => i !== option)
      : multiple ? [...selected, option] : [option];
    change({ selected: next, other: multiple ? answer.other : "" });
  }

  async function respond(action: "dismiss" | "submit") {
    if (locked.current || (action === "submit" && disabled)) return;
    if (action === "submit" && !last) {
      setIndex(index + 1);
      return;
    }
    locked.current = true;
    setPending(action);
    setError("");
    try {
      await onRespond(action === "dismiss" ? null : answers);
      setResolved(true);
    } catch (err) {
      locked.current = false;
      setPending(null);
      setError(err instanceof Error && err.message ? err.message : "未能确认操作结果，请查看原现场或重试。");
    }
  }

  return (
    <View
      testID="secretary-question-card"
      style={[styles.card, { backgroundColor: colors.surface1, borderColor: colors.border }]}
    >
      {questions.length > 1 && (
        <View accessibilityRole="tablist" style={styles.row}>
          {questions.map((q, i) => (
            <Pressable
              key={i}
              testID={`secretary-question-tab-${i}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: index === i }}
              disabled={!!pending}
              onPress={() => setIndex(i)}
              style={[styles.tab, {
                borderColor: index === i ? colors.accent : colors.border,
                backgroundColor: index === i ? colors.surface2 : "transparent",
              }]}
            >
              <Text style={{ color: index === i ? colors.foreground : colors.foregroundMuted, fontSize: 13 }}>
                {answered[i] ? "✓ " : ""}{q.header || `问题 ${i + 1}`}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      <Text selectable style={[styles.title, { color: colors.foreground }]}>{question.question}</Text>
      <View key={index} style={styles.block}>
        {question.options.length > 0 && (
          <View
            accessibilityRole={multiple ? undefined : "radiogroup"}
            accessibilityLabel={question.question}
            style={styles.options}
          >
            {question.options.map((option, i) => {
              const checked = answer.selected.includes(i);
              return (
                <Pressable
                  key={i}
                  testID={`secretary-question-option-${index}-${i}`}
                  accessibilityRole={multiple ? "checkbox" : "radio"}
                  accessibilityLabel={option.label}
                  accessibilityHint={option.description}
                  accessibilityState={{ checked }}
                  aria-checked={checked}
                  disabled={!!pending}
                  onPress={() => toggle(i)}
                  style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                    styles.option,
                    (hovered || pressed || checked) && { backgroundColor: colors.surface2 },
                  ]}
                >
                  <View style={[styles.indicator, {
                    borderRadius: multiple ? 4 : 9,
                    borderColor: checked ? colors.accent : colors.foregroundMuted,
                    backgroundColor: checked && multiple ? colors.accent : "transparent",
                  }]}>
                    {checked && (multiple
                      ? <Text style={[styles.tick, { color: colors.accentForeground }]}>✓</Text>
                      : <View style={[styles.dot, { backgroundColor: colors.accent }]} />)}
                  </View>
                  <View style={styles.copy}>
                    <Text style={[styles.text, { color: checked ? colors.foreground : colors.foregroundMuted }]}>
                      {option.label}
                    </Text>
                    {option.description ? (
                      <Text style={[styles.text, { color: colors.foregroundMuted }]}>{option.description}</Text>
                    ) : null}
                    {option.preview ? (
                      <Text style={[styles.preview, { color: colors.foreground, backgroundColor: colors.surface0 }]}>
                        {option.preview}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}
        {(question.allowOther || !question.options.length) && (
          <TextInput
            testID={`secretary-question-other-${index}`}
            accessibilityLabel={question.question}
            placeholder={question.placeholder || (question.options.length ? "其他..." : "输入回答...")}
            placeholderTextColor={colors.foregroundMuted}
            editable={!pending}
            value={answer.other}
            onChangeText={(other) => change({ selected: multiple || !other ? answer.selected : [], other })}
            onSubmitEditing={() => void respond("submit")}
            style={[styles.input, { color: colors.foreground, backgroundColor: colors.surface2 }]}
          />
        )}
      </View>
      {error ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{error}</Text> : null}
      <View style={styles.row}>
        <Pressable
          testID="secretary-question-dismiss"
          accessibilityRole="button"
          accessibilityLabel={dismissLabel}
          disabled={!!pending}
          onPress={() => void respond("dismiss")}
          style={({ pressed }) => [styles.button, { borderColor: colors.border, opacity: pressed || pending ? 0.65 : 1 }]}
        >
          <Text style={[styles.text, { color: colors.foregroundMuted }]}>
            {pending === "dismiss" ? "关闭中…" : `×  ${dismissLabel}`}
          </Text>
        </Pressable>
        <Pressable
          testID="secretary-question-submit"
          accessibilityRole="button"
          accessibilityLabel={last ? "提交" : "下一题"}
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={() => void respond("submit")}
          style={({ pressed }) => [styles.button, {
            backgroundColor: colors.accent, borderColor: colors.accent, opacity: disabled ? 0.48 : pressed ? 0.8 : 1,
          }]}
        >
          <Text style={[styles.text, { color: colors.accentForeground }]}>
            {pending === "submit" ? "提交中…" : last ? "✓  提交" : "下一题 →"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: 12, marginVertical: 10, borderRadius: 9, borderWidth: 1, padding: 12, gap: 12 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tab: { maxWidth: "100%", paddingVertical: 5, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1 },
  title: { paddingHorizontal: 12, paddingBottom: 4, fontSize: 14, lineHeight: 21 },
  block: { gap: 8 },
  options: { gap: 4 },
  option: { flexDirection: "row", gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 6 },
  indicator: { width: 18, height: 18, marginTop: 2, alignItems: "center", justifyContent: "center", borderWidth: 1 },
  tick: { fontSize: 13, lineHeight: 16, fontWeight: "600" },
  dot: { width: 8, height: 8, borderRadius: 4 },
  copy: { flex: 1, minWidth: 0, gap: 4 },
  text: { fontSize: 14, lineHeight: 20 },
  preview: { padding: 8, fontSize: 13, lineHeight: 20, borderRadius: 6 },
  input: { minWidth: 0, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, fontSize: 14 },
  button: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 8, maxWidth: "100%" },
});
