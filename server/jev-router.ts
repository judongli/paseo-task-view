import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export interface JevConfig {
  endpoint: string;
  apiKey: string;
  model: string;
  confidenceThreshold: number;
}

export interface JevStatusSnapshot {
  configured: boolean;
  endpoint: string;
  model: string;
  lastStatus: "ok" | "error" | "untested";
  lastLatencyMs: number | null;
  lastError: string | null;
}

export interface JevRouteCandidate {
  workspaceId: string;
  agentId: string;
  workspaceTitle: string;
  goalTitle?: string | null;
  branch?: string | null;
  kind: string;
  unread: boolean;
  snippet: string;
}

export type JevRouteDecision =
  | {
      target: "leader";
      workspaceId: string;
      agentId: string;
      workspaceTitle: string;
      confidence: number;
      latencyMs: number;
      via: "jev";
    }
  | {
      target: "secretary";
      confidence: number;
      latencyMs: number;
      via: "jev" | "fallback";
      error?: string;
    };

const DEFAULT_ENDPOINT = "https://api.typesafe.ai/v1/systemone";
const DEFAULT_MODEL = "jev-latest";
const DEFAULT_THRESHOLD = 0.88;
const DEFAULT_MARGIN_THRESHOLD = 0.8;
const REQUEST_TIMEOUT_MS = 2800;

export class JevPolicyRouter {
  private readonly configPath: string;
  private cachedConfig: JevConfig | null = null;
  private lastStatus: "ok" | "error" | "untested" = "untested";
  private lastLatencyMs: number | null = null;
  private lastError: string | null = null;

  constructor(configPath?: string) {
    this.configPath =
      configPath ??
      path.join(os.homedir(), ".paseo", "plugin-data", "paseo-task-view", "jev-config.json");
  }

  private async loadConfig(): Promise<JevConfig | null> {
    if (this.cachedConfig) return this.cachedConfig;
    const envKey = process.env.TYPESAFE_API_KEY?.trim();
    const envEndpoint = process.env.TYPESAFE_ENDPOINT?.trim();

    let fileCfg: Partial<JevConfig> = {};
    try {
      const raw = await readFile(this.configPath, "utf-8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        fileCfg = parsed as Partial<JevConfig>;
      }
    } catch {
      // No saved config file yet
    }

    const apiKey = envKey || fileCfg.apiKey?.trim() || "";
    const endpoint = envEndpoint || fileCfg.endpoint?.trim() || DEFAULT_ENDPOINT;
    const model = fileCfg.model?.trim() || DEFAULT_MODEL;
    const confidenceThreshold =
      typeof fileCfg.confidenceThreshold === "number" &&
      fileCfg.confidenceThreshold > 0 &&
      fileCfg.confidenceThreshold <= 1
        ? fileCfg.confidenceThreshold
        : DEFAULT_THRESHOLD;

    if (!apiKey) return null;
    this.cachedConfig = { apiKey, endpoint, model, confidenceThreshold };
    return this.cachedConfig;
  }

  async saveConfig(input: {
    apiKey: string;
    endpoint?: string;
    model?: string;
    confidenceThreshold?: number;
  }): Promise<JevStatusSnapshot> {
    const next: JevConfig = {
      apiKey: input.apiKey.trim(),
      endpoint: input.endpoint?.trim() || DEFAULT_ENDPOINT,
      model: input.model?.trim() || DEFAULT_MODEL,
      confidenceThreshold:
        typeof input.confidenceThreshold === "number" &&
        input.confidenceThreshold > 0 &&
        input.confidenceThreshold <= 1
          ? input.confidenceThreshold
          : DEFAULT_THRESHOLD,
    };
    await mkdir(path.dirname(this.configPath), { recursive: true });
    await writeFile(this.configPath, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
    await chmod(this.configPath, 0o600).catch(() => {});
    this.cachedConfig = next.apiKey ? next : null;
    this.lastStatus = "untested";
    this.lastError = null;
    this.lastLatencyMs = null;
    return this.getStatus();
  }

  async getStatus(): Promise<JevStatusSnapshot> {
    const cfg = await this.loadConfig();
    return {
      configured: Boolean(cfg?.apiKey),
      endpoint: cfg?.endpoint ?? DEFAULT_ENDPOINT,
      model: cfg?.model ?? DEFAULT_MODEL,
      lastStatus: this.lastStatus,
      lastLatencyMs: this.lastLatencyMs,
      lastError: this.lastError,
    };
  }

  async routeMessage(
    message: string,
    candidates: readonly JevRouteCandidate[],
  ): Promise<JevRouteDecision> {
    const cfg = await this.loadConfig();
    if (!cfg || candidates.length === 0) {
      return {
        target: "secretary",
        confidence: 1,
        latencyMs: 0,
        via: "fallback",
      };
    }

    // Keep Jev state objective and bias-free: no positional "right above input" hint that overpowers semantics
    const limited = candidates.slice(0, 8);
    const criteria: Record<string, string> = {};
    const stateLines: string[] = [
      `User message: ${message.slice(0, 500)}`,
      "",
      "Active task Leaders:",
    ];

    limited.forEach((cand, idx) => {
      const key = `leader_${idx}`;
      const cleanSnippet = cand.snippet
        .replace(/```ui[\s\S]*?```/g, (m) => m.replace(/```ui|```/g, " "))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 520);
      const metaParts = [
        cand.goalTitle ? `Goal: ${cand.goalTitle}` : null,
        cand.branch ? `Branch: ${cand.branch}` : null,
      ].filter(Boolean);
      const metaText = metaParts.length > 0 ? ` [${metaParts.join(" | ")}]` : "";
      const shortTopic = cand.goalTitle || cleanSnippet.slice(0, 120);
      criteria[key] = `Unambiguously addressed to task "${cand.workspaceTitle}" Leader (${shortTopic}).`;
      stateLines.push(
        `- [${key}] Task "${cand.workspaceTitle}"${metaText}: ${cleanSnippet}`,
      );
    });

    criteria.secretary =
      "Personal secretary: managing todos/agenda, asking global overview, creating new tasks, OR whenever the target Leader is not 100% obvious and needs deeper reasoning.";

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const t0 = Date.now();

    try {
      const res = await fetch(cfg.endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: cfg.model,
          state: stateLines.join("\n"),
          questions: {
            route: {
              type: "choice",
              instructions:
                "Route the user message. Pick a specific leader_N ONLY when the user's message clearly and unmistakably matches that task's topic, goal, or recent message. If there is ANY ambiguity or indirect reference that requires deeper reasoning, pick secretary so the Secretary Agent can handle it safely.",
              criteria,
            },
          },
        }),
        signal: controller.signal,
      });

      const latencyMs = Date.now() - t0;
      this.lastLatencyMs = latencyMs;

      if (!res.ok) {
        const rawErr = await res.text().catch(() => "");
        let msg = `HTTP ${res.status}`;
        try {
          const parsed = JSON.parse(rawErr) as { detail?: { message?: string }; error?: { message?: string } };
          const detailMsg = parsed?.detail?.message || parsed?.error?.message;
          if (detailMsg) msg = `HTTP ${res.status}: ${detailMsg}`;
        } catch {
          if (rawErr.trim()) msg = `HTTP ${res.status}: ${rawErr.trim().slice(0, 140)}`;
        }
        this.lastStatus = "error";
        this.lastError = msg;
        return {
          target: "secretary",
          confidence: 0,
          latencyMs,
          via: "fallback",
          error: msg,
        };
      }

      const data = (await res.json()) as {
        answers?: {
          route?: {
            choice?: string;
            confidence?: number;
            probabilities?: Record<string, number>;
          };
        };
      };

      const routeAnswer = data?.answers?.route;
      const choice = routeAnswer?.choice ?? "secretary";
      const prob =
        typeof routeAnswer?.probabilities?.[choice] === "number"
          ? routeAnswer.probabilities[choice]
          : 0.5;
      const marginConfidence =
        typeof routeAnswer?.confidence === "number" ? routeAnswer.confidence : prob;

      this.lastStatus = "ok";
      this.lastError = null;

      // Dual-gate: require both high class probability AND high top1-vs-top2 confidence margin
      // before bypassing the Secretary Agent, so ambiguous messages safely fall back to Secretary.
      if (
        choice.startsWith("leader_") &&
        prob >= cfg.confidenceThreshold &&
        marginConfidence >= DEFAULT_MARGIN_THRESHOLD
      ) {
        const idx = Number.parseInt(choice.slice("leader_".length), 10);
        const picked = Number.isFinite(idx) ? limited[idx] : undefined;
        if (picked) {
          return {
            target: "leader",
            workspaceId: picked.workspaceId,
            agentId: picked.agentId,
            workspaceTitle: picked.workspaceTitle,
            confidence: prob,
            latencyMs,
            via: "jev",
          };
        }
      }

      return {
        target: "secretary",
        confidence: prob,
        latencyMs,
        via: "jev",
      };
    } catch (err) {
      const latencyMs = Date.now() - t0;
      const msg = err instanceof Error ? err.message : String(err);
      this.lastStatus = "error";
      this.lastLatencyMs = latencyMs;
      this.lastError = msg;
      return {
        target: "secretary",
        confidence: 0,
        latencyMs,
        via: "fallback",
        error: msg,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
