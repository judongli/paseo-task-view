import React from "react";
import { createRoot } from "react-dom/client";
import { View, Text, StyleSheet } from "react-native";
import { SecretaryPlansPanel } from "../../client/secretary-plans-panel";

const THEMES = {
  warm: {
    shellBg: "#fff8e6",
    headerBg: "#f9edd0",
    headerBorder: "#dec897",
    headerTitle: "#473625",
    headerSub: "#7d6449",
    plugin: {
      colors: {
        surface0: "#fff8e6",
        surface1: "#fffdf6",
        surface2: "#efe0be",
        foreground: "#473625",
        foregroundMuted: "#7d6449",
        border: "#dec897",
        accent: "#346448",
        accentForeground: "#fffde9",
        statusSuccess: "#346448",
        statusDanger: "#8a2f1d",
        statusWarning: "#c6862c",
      },
    },
  },
  dark: {
    shellBg: "#181a1b",
    headerBg: "#202325",
    headerBorder: "#32373a",
    headerTitle: "#ece8df",
    headerSub: "#a39f95",
    plugin: {
      colors: {
        surface0: "#181a1b",
        surface1: "#222628",
        surface2: "#2a2f32",
        foreground: "#ece8df",
        foregroundMuted: "#a39f95",
        border: "#363c40",
        accent: "#6bbf8e",
        accentForeground: "#102017",
        statusSuccess: "#6bbf8e",
        statusDanger: "#e07a6b",
        statusWarning: "#dfb060",
      },
    },
  },
};

function buildScenario(mode) {
  const now = new Date(2026, 11, 29, 12, 40, 0, 0);
  const todayAt = (h, m) => new Date(2026, 11, 29, h, m, 0, 0).toISOString();
  const tomorrowAt = (h, m) => new Date(2026, 11, 30, h, m, 0, 0).toISOString();

  const pending = [
    {
      key: "decide-win7",
      kind: "decision",
      title: "Win7 是否纳入本次发版",
      summary: "影响面已梳理：安装包需额外内置运行库，体积增加约 18MB。\n建议：本次不纳入，单独排期。需要你确认。",
      reportedAt: todayAt(12, 28),
    },
    {
      key: "accept-input",
      kind: "acceptance",
      title: "输入框改动可以验收了",
      summary: "已完成：粘贴图片、草稿恢复、窄屏折叠。请在窄屏和桌面各试一次后告诉我结果。",
      reportedAt: todayAt(9, 5),
    },
  ];
  const followups = [
    { key: "plan-e2e-check", at: todayAt(13, 10), reason: "核对 E2E 首轮巡检结果" },
    { key: "plan-release-site", at: tomorrowAt(20, 0), reason: "发版后核对官网下载和更新" },
  ];
  const snapshot = (extra) => ({ now: now.toISOString(), plans: [], ...extra });

  if (mode === "xss") {
    return snapshot({
      pending: [{
        key: "xss",
        kind: "decision",
        title: "<img src=x onerror=\"window.__planXss = true\" />",
        summary: "<script>window.__planXss = true;</script>\n```bash\necho plain\n```",
        reportedAt: todayAt(12, 30),
      }],
    });
  }
  if (mode === "pending-only") return snapshot({ pending });
  if (mode === "followups-only") return snapshot({ plans: followups });
  // legacy: old response shape with handbook + autonomous-work row, no pending
  if (mode === "legacy") {
    return snapshot({
      plans: [{ key: "__secretary_next_work__", at: todayAt(12, 55), reason: "旧自主巡检：确认输入框是否完成" }, ...followups],
      handbook: "旧工作手册内容，不再显示",
    });
  }
  return snapshot({ plans: followups, pending });
}

const params = new URLSearchParams(location.search);
const mode = params.get("mode") || "full";
const themeName = params.get("theme") === "dark" ? "dark" : "warm";
const activeTheme = THEMES[themeName];
document.body.style.background = activeTheme.shellBg;
window.__plansAcceptanceSnapshot = buildScenario(mode);

const s = StyleSheet.create({
  shell: {
    flex: 1,
  },
  header: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  headerTitle: {
    fontSize: 14,
    fontWeight: "600",
  },
  headerSub: {
    fontSize: 12,
  },
  body: {
    flex: 1,
    minHeight: 0,
  },
});

const labels = {
  full: themeName === "dark" ? "完整样例 · 深色主题" : "完整样例（定时跟进 + 等你处理）",
  "pending-only": "仅等你处理",
  "followups-only": "仅定时跟进",
  legacy: "旧响应兼容",
  xss: "纯文本安全场景",
};

createRoot(document.getElementById("root")).render(
  <View style={[s.shell, { backgroundColor: activeTheme.shellBg }]}>
    <View
      style={[
        s.header,
        {
          backgroundColor: activeTheme.headerBg,
          borderBottomColor: activeTheme.headerBorder,
        },
      ]}
    >
      <Text style={[s.headerTitle, { color: activeTheme.headerTitle }]}>秘书计划</Text>
      <Text style={[s.headerSub, { color: activeTheme.headerSub }]}>{labels[mode] || mode}</Text>
    </View>
    <View style={s.body}>
      <SecretaryPlansPanel theme={activeTheme.plugin} />
    </View>
  </View>,
);
