import { createPaseoApi, type PaseoApi } from "@getpaseo/client";
import { createLeanHostClient, parseHostTarget } from "@getpaseo/client/node/lean";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import os from "node:os";
import path from "node:path";

function localHostTarget(listen: string): string {
  const target = parseHostTarget(listen);
  if (target.kind !== "socket" || target.offer || target.password) {
    throw new Error("自动整理只能连接本机 Paseo daemon。");
  }
  if (target.socketPath) return listen;

  const url = new URL(target.url);
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
  if (url.hostname === "[::]") url.hostname = "[::1]";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const localAddresses = Object.values(os.networkInterfaces())
    .flatMap((entries) => entries ?? []).map(({ address }) => address);
  const ipv4Loopback = isIP(host) === 4 && host.startsWith("127.");
  if (host !== "localhost" && host !== "::1" && !ipv4Loopback && !localAddresses.includes(host)) {
    throw new Error("Paseo 监听地址不属于本机。");
  }
  return url.toString();
}

/** The plugin SDK exposes its IPC API in handlers, not in the cold startup entry. */
export async function connectLocalDreamPaseo(expectedWorkerPid = process.ppid): Promise<{
  paseo: PaseoApi;
  respondToPermissionAndWait: ReturnType<typeof createLeanHostClient>["respondToPermissionAndWait"];
  close: () => Promise<void>;
}> {
  const configuredHome = process.env.PASEO_HOME?.trim();
  const home = configuredHome
    ? path.resolve(configuredHome.replace(/^~(?=\/|$)/, os.homedir()))
    : path.join(os.homedir(), ".paseo");
  const lock = JSON.parse(await readFile(path.join(home, "paseo.pid"), "utf8")) as {
    listen?: string;
    serverId?: string;
    uid?: number;
  };
  if (!lock.listen || !lock.serverId || (lock.uid != null && process.getuid && lock.uid !== process.getuid())) {
    throw new Error("无法确认本机 Paseo daemon。");
  }
  const connection = localHostTarget(lock.listen);
  const token = (await readFile(path.join(home, "local-credential"), "utf8").catch(() => "")).trim();
  const client = createLeanHostClient(connection, {
    clientId: `memory-auto-dream-${randomUUID()}`,
    clientType: "cli",
    localCredential: () => /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined,
    reconnect: { enabled: false },
    connectTimeoutMs: 5_000,
  });
  try {
    await client.connect();
    const status = await client.getDaemonStatus();
    if (status.serverId !== lock.serverId || status.pid !== expectedWorkerPid) {
      throw new Error("自动整理目标与插件所属 daemon 不一致。");
    }
    const paseo = createPaseoApi(client);
    return {
      paseo,
      respondToPermissionAndWait: client.respondToPermissionAndWait.bind(client),
      close: async () => {
        try { await paseo.dispose(); } finally { await client.close(); }
      },
    };
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}
