import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { maxVoiceBytes, officeVoiceRpc } from "../shared/office-voice";

// Use the existing local tool cache only. --offline limits uv, not the speech client.
// edge-tts handles the fixed Microsoft service and its normal verification.
function launch() {
  const home = homedir();
  return spawn(join(home, ".local/bin/uvx"), [
    "--offline", "--no-config", "--no-python-downloads", "--no-build",
    "edge-tts@7.3.1", "--voice", "zh-CN-XiaoxiaoNeural", "--file", "-", "--no-progress",
  ], {
    cwd: "/",
    env: { HOME: home, PATH: "/usr/bin:/bin", PYTHONUTF8: "1", PYTHONNOUSERSITE: "1" },
    detached: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
}

// MPEG-2 Layer III, 48 kbps, 24 kHz, no padding, mono. Each frame is 144 bytes.
function validMp3(data: Buffer) {
  if (data.length < 288 || data.length % 144) return false;
  for (let i = 0; i < data.length; i += 144) {
    if (data[i] !== 0xff || data[i + 1] !== 0xf3 ||
        (data[i + 2] & 0xfe) !== 0x64 || (data[i + 3] & 0xc0) !== 0xc0) return false;
  }
  return true;
}

function synthesize(text: string, start: typeof launch, timeout: number) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = start();
    const chunks: Buffer[] = [];
    let bytes = 0;
    let done = false;
    const timer = setTimeout(stop, timeout);
    function stop() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // uvx can have a Python child. The detached group belongs to this request.
      if (child.pid && child.exitCode === null) {
        try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      }
      child.stdout.destroy();
      child.stdin.destroy();
      reject(new Error("Voice synthesis failed"));
    }
    child.on("error", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    child.stdout.on("data", (chunk: Buffer) => {
      if (done) return;
      bytes += chunk.length;
      if (bytes > maxVoiceBytes) return stop();
      chunks.push(chunk);
    });
    child.once("close", (code) => {
      if (done) return;
      if (code !== 0) return stop();
      done = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks, bytes));
    });
    child.stdin.end(text, "utf8");
  });
}

export function createOfficeVoice(start = launch, timeout = 15_000) {
  let active = 0;
  return async (input: { text: string }) => {
    const parsed = officeVoiceRpc.input.safeParse(input);
    if (!parsed.success) throw new Error("Invalid voice input");
    if (active >= 2) throw new Error("Voice synthesis busy");
    active++;
    try {
      const audio = await synthesize(parsed.data.text, start, timeout);
      if (!validMp3(audio)) throw new Error("Invalid audio");
      return { audio: audio.toString("base64") };
    } catch {
      throw new Error("Office voice unavailable");
    } finally {
      active--;
    }
  };
}

export const officeVoice = createOfficeVoice();
