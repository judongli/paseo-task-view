import * as PluginClient from "@getpaseo/plugin/client";
import * as UI from "@getpaseo/plugin/client/ui";
import { officeVoiceSettings } from "../shared/office-voice-settings";

const options = [
  { label: "微软晓晓（在线）", value: "online" },
  { label: "本机中文", value: "local" },
] as const;

export function OfficeVoiceSettings() {
  const settings = PluginClient.useSettings(officeVoiceSettings);
  return (
    <UI.SettingsSection title="办公室讲解">
      <UI.SettingsCard>
        {settings.status === "loading" ? (
          <UI.SettingsRow label="正在加载语音设置…" />
        ) : settings.status !== "ready" ? (
          <UI.SettingsAction
            label="无法读取语音设置"
            error={settings.saveError ?? settings.error}
            disabled={settings.saving}
            actionLabel={settings.status === "invalid" ? "恢复默认值" : "重试"}
            onPress={() => {
              if (settings.status === "invalid") void settings.reset();
              else void settings.reload();
            }}
          />
        ) : (
          <UI.SettingsSelect
            label={settings.saving ? "讲解语音（保存中…）" : "讲解语音"}
            hint="选择在线语音时，讲解文本会发送给微软合成语音。此设置对连接到该主机的所有设备生效。"
            options={options}
            value={settings.values.provider}
            disabled={settings.saving}
            error={settings.saveError}
            onValueChange={(provider) => {
              if (settings.saving || provider === settings.values.provider) return;
              void settings.save({ ...settings.values, provider }, settings.revision);
            }}
          />
        )}
        {settings.status === "ready" && settings.saveError && (
          <UI.SettingsAction label="获取最新设置" actionLabel="重新加载" onPress={() => void settings.reload()} />
        )}
      </UI.SettingsCard>
    </UI.SettingsSection>
  );
}
