import { speechChunk } from "./office-speech-chunks";

export type Synthesize = (input: { text: string }) => Promise<{ audio: string }>;
type Clip = {
  currentTime: number;
  duration: number;
  playbackRate: number;
  onended: (() => void) | null;
  onerror: (() => void) | null;
  play(): Promise<void>;
  pause(): void;
  removeAttribute(name: string): void;
  load(): void;
};

type Chunk = { offset: number; text: string };
type Prefetch = {
  chunk: Chunk;
  audio?: string;
  failed?: boolean;
};

function chunkAt(text: string, from: number): Chunk | undefined {
  const start = from + text.slice(from).match(/^\s*/u)![0].length;
  const { chunk } = speechChunk(text.slice(start), 150);
  return chunk ? { offset: start, text: chunk } : undefined;
}

// One active clip at a time, prefetching at most one next chunk while playing.
// Pause and rate changes reuse the active clip and in-flight/prefetched audio.
// Disposing invalidates all in-flight replies and late clip callbacks.
export function onlineStep(text: string, synthesize: Synthesize, progress: (fraction: number) => void,
  finish: (ok: boolean) => void, Audio = (globalThis as { Audio?: new (src: string) => Clip }).Audio) {
  let clip: Clip | undefined;
  let current: Chunk | undefined;
  let offset = 0;
  let pending: Chunk | undefined;
  let prefetched: Prefetch | undefined;
  let stopped = false;
  let playing = false;
  let playAttempt = 0;
  let speed = 1;
  let lastTime = 0;
  let lastMovement = 0;
  let clock: ReturnType<typeof setInterval> | undefined;

  function request(chunk: Chunk) {
    try {
      return Promise.resolve(synthesize({ text: chunk.text }));
    } catch (error) {
      return Promise.reject(error);
    }
  }
  function release() {
    if (!clip) return;
    clip.onended = clip.onerror = null;
    clip.pause();
    clip.removeAttribute("src");
    clip.load();
    clip = undefined;
  }
  function dispose() {
    stopped = true;
    playing = false;
    pending = undefined;
    prefetched = undefined;
    clearInterval(clock);
    release();
  }
  function complete(ok: boolean) {
    if (stopped) return;
    dispose();
    finish(ok);
  }
  function tick() {
    if (clip && current && Number.isFinite(clip.duration) && clip.duration > 0) {
      if (clip.currentTime !== lastTime) {
        lastTime = clip.currentTime;
        lastMovement = Date.now();
      }
      progress((current.offset + current.text.length * Math.min(0.999, lastTime / clip.duration)) / text.length);
    }
    if (Date.now() - lastMovement > 20000) complete(false);
  }
  function prefetchNext() {
    if (!playing || stopped || !clip || !current || prefetched) return;
    const nextChunk = chunkAt(text, current.offset + current.text.length);
    if (!nextChunk) return;
    const entry: Prefetch = { chunk: nextChunk };
    prefetched = entry;
    void request(nextChunk).then(({ audio }) => {
      if (stopped || prefetched !== entry) return;
      entry.audio = audio;
      if (!clip && pending === entry.chunk) {
        pending = undefined;
        prefetched = undefined;
        activate(entry.chunk, audio);
      }
    }, () => {
      if (stopped || prefetched !== entry) return;
      entry.failed = true;
      if (!clip && pending === entry.chunk) complete(false);
    });
  }
  function play() {
    const active = clip;
    if (!active || !playing) return;
    lastMovement = Date.now();
    active.playbackRate = speed;
    // pause() may reject the previous play promise after this same clip resumes.
    const attempt = ++playAttempt;
    active.play().catch(() => {
      if (!stopped && playing && clip === active && attempt === playAttempt) complete(false);
    });
    prefetchNext();
  }
  function activate(chunk: Chunk, audio: string) {
    if (stopped) return;
    if (!Audio) return complete(false);
    try {
      current = chunk;
      offset = chunk.offset;
      lastTime = 0;
      const active = new Audio("data:audio/mpeg;base64," + audio);
      clip = active;
      active.onerror = () => { if (!stopped && clip === active) complete(false); };
      active.onended = () => {
        if (stopped || clip !== active) return;
        release();
        offset = chunk.offset + chunk.text.length;
        current = undefined;
        if (!chunkAt(text, offset)) return complete(true);
        if (playing) advance();
      };
      play();
    } catch { complete(false); }
  }
  function advance() {
    if (!playing || stopped || clip || pending) return;
    if (!Audio) return complete(false);
    const nextChunk = chunkAt(text, offset);
    if (!nextChunk) return complete(true);
    if (prefetched && prefetched.chunk.offset === nextChunk.offset && prefetched.chunk.text === nextChunk.text) {
      const entry = prefetched;
      if (entry.failed) {
        prefetched = undefined;
        return complete(false);
      }
      if (entry.audio !== undefined) {
        prefetched = undefined;
        return activate(nextChunk, entry.audio);
      }
      pending = entry.chunk;
      lastMovement = Date.now();
      return;
    }
    prefetched = undefined;
    pending = nextChunk;
    lastMovement = Date.now();
    void request(nextChunk).then(({ audio }) => {
      if (stopped || pending !== nextChunk) return;
      pending = undefined;
      activate(nextChunk, audio);
    }, () => {
      if (stopped || pending !== nextChunk) return;
      complete(false);
    });
  }
  function update(run: boolean, rate: number) {
    if (stopped) return;
    speed = rate;
    try {
      if (clip) clip.playbackRate = rate;
      if (run === playing) return;
      playing = run;
      clearInterval(clock);
      if (!run) return clip?.pause();
      lastMovement = Date.now();
      clock = setInterval(tick, 80);
      if (clip) play();
      else advance();
    } catch { complete(false); }
  }
  return { update, dispose };
}
