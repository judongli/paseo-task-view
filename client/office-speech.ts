import { speechChunk } from "./office-speech-chunks";
import { readingTime } from "./office-logic";

// Optional Web Speech surface. Native hosts do not provide DOM types or voices.
type Voice = { name: string; lang: string; localService: boolean };
type Utterance = {
  voice: Voice;
  lang: string;
  rate: number;
  onstart: () => void;
  onboundary: (event: { charIndex: number }) => void;
  onend: () => void;
  onerror: () => void;
};
type SpeechHost = {
  SpeechSynthesisUtterance?: new (text: string) => Utterance;
  speechSynthesis?: {
    getVoices(): Voice[];
    speak(value: Utterance): void;
    cancel(): void;
    addEventListener(type: "voiceschanged", listener: () => void): void;
    removeEventListener(type: "voiceschanged", listener: () => void): void;
  };
};

export function chineseVoice(voices: Voice[]) {
  const chinese = voices.filter(v => /^(zh|cmn)([-_]|$)/i.test(v.lang));
  const microsoft = chinese.filter(v => /^Microsoft\b/i.test(v.name));
  const local = chinese.filter(v => v.localService);
  const mainland = (v: Voice) => /[-_]CN\b/i.test(v.lang);
  return microsoft.find(v => /Xiaoxiao|晓晓/i.test(v.name)) ?? microsoft.find(mainland) ??
    microsoft[0] ?? local.find(mainland) ?? local[0];
}

// Keep only one short utterance queued. Cancel on interruption and resume at
// a word boundary even when the host only reports start and end.
export function speakStep(text: string, offset: number, speed: number,
  position: (offset: number, display: number) => void, finish: (success: boolean) => void,
  host: SpeechHost = globalThis as SpeechHost, localOnly = false) {
  const synth = host.speechSynthesis;
  const Speech = host.SpeechSynthesisUtterance;
  let current: Utterance | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let clock: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  let waiting = false;

  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(clock);
    clearTimeout(timer);
    if (waiting) synth?.removeEventListener?.("voiceschanged", start);
    if (current) {
      current = undefined;
      try { synth?.cancel(); } catch { /* The host may already be gone. */ }
    }
  }
  function complete(ok: boolean) {
    if (stopped) return;
    stop();
    finish(ok);
  }
  function next(voice: Voice) {
    if (stopped || !Speech || !synth) return;
    offset += text.slice(offset).match(/^\s*/u)![0].length;
    const { chunk, cursor } = speechChunk(text.slice(offset));
    if (!chunk) return complete(true);
    try {
      const item = new Speech(chunk);
      current = item;
      item.voice = voice;
      item.lang = voice.lang;
      item.rate = speed;
      const duration = readingTime(chunk, speed);
      let anchor = 0;
      // Some engines emit only end/error. Allow a brief startup delay.
      let since = Date.now() + 350;
      function tick() {
        if (current !== item) return;
        const estimate = anchor + (Date.now() - since) * chunk.length / duration;
        const [word, display] = cursor(estimate);
        position(offset + word, offset + display);
      }
      item.onstart = () => {
        if (current !== item) return;
        since = Date.now();
      };
      item.onboundary = ({ charIndex }) => {
        if (current !== item || !(charIndex >= 0 && charIndex < chunk.length)) return;
        anchor = charIndex;
        since = Date.now();
        tick();
      };
      item.onerror = () => { if (current === item) complete(false); };
      item.onend = () => {
        if (current !== item) return;
        clearTimeout(timer);
        clearInterval(clock);
        current = undefined;
        offset += chunk.length;
        position(offset, offset);
        next(voice);
      };
      timer = setTimeout(() => complete(false), 6000 + duration * 2);
      clock = setInterval(tick, 80);
      synth.speak(item);
    } catch { complete(false); }
  }
  function start() {
    if (stopped || current) return;
    try {
      if (!synth || !Speech) return complete(false);
      const voices = synth.getVoices();
      if (!voices.length) {
        if (!waiting) {
          waiting = true;
          timer = setTimeout(() => complete(false), 2000);
          synth.addEventListener("voiceschanged", start);
        }
        return;
      }
      clearTimeout(timer);
      const voice = chineseVoice(localOnly ? voices.filter(v => v.localService) : voices);
      if (voice) next(voice);
      else complete(false);
    } catch { complete(false); }
  }
  start();
  return stop;
}
