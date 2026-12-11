import { getPlatformService } from "../services/platform";
import { fetchEdgeTTSAudio } from "./edge-tts";

export type PlayWordMp3Result = "played" | "invalid_audio" | "unavailable" | "aborted";
export type PronounceWordResult = "played" | "aborted" | "failed";

export interface PronounceWordOptions {
  signal?: AbortSignal;
  playMp3: (audio: ArrayBuffer) => Promise<PlayWordMp3Result>;
  playSystem: () => Promise<boolean>;
}

const YOUDAO_TIMEOUT_MS = 2_500;
const EDGE_TIMEOUT_MS = 3_500;
const CACHE_LIMIT = 64;
const audioCache = new Map<string, ArrayBuffer>();

export function clearWordPronunciationCache(): void {
  audioCache.clear();
}

export function isValidMp3Audio(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 128) return false;
  const [first, second, third] = new Uint8Array(buffer, 0, 3);
  return (
    (first === 0x49 && second === 0x44 && third === 0x33) ||
    (first === 0xff && (second & 0xe0) === 0xe0)
  );
}

function cacheAudio(key: string, audio: ArrayBuffer): void {
  audioCache.delete(key);
  audioCache.set(key, audio);
  if (audioCache.size > CACHE_LIMIT) {
    const oldest = audioCache.keys().next();
    if (!oldest.done) audioCache.delete(oldest.value);
  }
}

async function fetchYoudaoMp3(
  word: string,
  signal?: AbortSignal,
): Promise<ArrayBuffer | undefined> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  const timeout = setTimeout(onAbort, YOUDAO_TIMEOUT_MS);
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    return await new Promise<ArrayBuffer | undefined>((resolve) => {
      const settle = (audio?: ArrayBuffer) => {
        controller.signal.removeEventListener("abort", onSourceAbort);
        resolve(audio);
      };
      const onSourceAbort = () => settle();
      controller.signal.addEventListener("abort", onSourceAbort, { once: true });
      const fetchAudio = async () => {
        const response = await getPlatformService().fetch(
          `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(word)}&type=2`,
          {
            method: "GET",
            responseType: "arraybuffer",
            timeoutMs: YOUDAO_TIMEOUT_MS,
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted || !response.ok) return;
        const contentType = response.headers.get("content-type")?.trim().toLowerCase();
        if (
          contentType?.startsWith("text/") ||
          /^application\/json(?:\s*;|$)/.test(contentType ?? "")
        ) {
          return;
        }
        const audio = await response.arrayBuffer();
        if (!controller.signal.aborted && isValidMp3Audio(audio)) return audio;
      };
      void fetchAudio().then(settle, onSourceAbort);
    });
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function pronounceEnglishWord(
  word: string,
  { signal, playMp3, playSystem }: PronounceWordOptions,
): Promise<PronounceWordResult> {
  if (signal?.aborted) return "aborted";
  const trimmed = word.trim();
  if (!trimmed) return "failed";
  const key = trimmed.toLowerCase();

  const trySystem = async (): Promise<PronounceWordResult> => {
    if (signal?.aborted) return "aborted";
    const played = await playSystem().catch(() => false);
    if (signal?.aborted) return "aborted";
    return played ? "played" : "failed";
  };

  const cached = audioCache.get(key);
  if (cached) {
    const result = await playMp3(cached.slice(0));
    if (signal?.aborted || result === "aborted") return "aborted";
    if (result === "unavailable") return trySystem();
    if (audioCache.get(key) === cached) {
      if (result === "played") cacheAudio(key, cached);
      else audioCache.delete(key);
    }
    if (result === "played") return "played";
  }

  const youdaoAudio = await fetchYoudaoMp3(trimmed, signal);
  if (signal?.aborted) return "aborted";
  if (youdaoAudio) {
    const result = await playMp3(youdaoAudio.slice(0));
    if (signal?.aborted || result === "aborted") return "aborted";
    if (result === "unavailable") return trySystem();
    if (result === "played") {
      cacheAudio(key, youdaoAudio);
      return "played";
    }
  }

  const edgeAudio = await fetchEdgeTTSAudio(
    { text: trimmed, voice: "en-US-AriaNeural", lang: "en-US", rate: 1.0, pitch: 1.0 },
    { signal, timeoutMs: EDGE_TIMEOUT_MS, cache: false },
  ).catch(() => undefined);
  if (signal?.aborted) return "aborted";
  if (edgeAudio && isValidMp3Audio(edgeAudio)) {
    const result = await playMp3(edgeAudio.slice(0));
    if (signal?.aborted || result === "aborted") return "aborted";
    if (result === "played") {
      cacheAudio(key, edgeAudio);
      return "played";
    }
  }
  return trySystem();
}

export interface SystemEnglishVoiceCandidate {
  id?: string;
  name?: string;
  label?: string;
  lang: string;
  quality?: string;
  isDefault?: boolean;
  localService?: boolean;
}

const NOVELTY_VOICE =
  /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|eddy|flo|fred|good news|grandma|grandpa|hysterical|jester|junior|kathy|organ|pipe organ|princess|ralph|reed|rocko|sandy|shelley|superstar|trinoids|whisper|wobble|zarvox)\b/;
const PREFERRED_VOICE =
  /\b(samantha|ava|zoe|allison|alex|nicky|evan|nathan|aria|jenny|guy|zira|google us english|en-us-x-(sfg|tpf|iol|iob|tpd))\b/;
const ENHANCED_VOICE = /enhanced|premium|neural|natural|siri/;
const LOW_QUALITY_VOICE = /compact|espeak|eloquence/;

function localeRank(lang: string): number {
  switch (lang) {
    case "en-us":
      return 3;
    case "en-gb":
      return 2;
    case "en-au":
    case "en-ca":
      return 1;
    default:
      return 0;
  }
}

export function selectBestEnglishSystemVoice<T extends SystemEnglishVoiceCandidate>(
  voices: readonly T[],
): T | undefined {
  const english = voices.flatMap((voice) => {
    const lang = voice.lang.toLowerCase().replace(/_/g, "-");
    if (lang !== "en" && !lang.startsWith("en-")) return [];
    const name = [voice.name, voice.label, voice.id].join(" ").toLowerCase().replace(/_/g, " ");
    const description = `${name} ${voice.quality?.toLowerCase() ?? ""}`;
    return [
      {
        voice,
        novelty: Number(NOVELTY_VOICE.test(name.replace(/-/g, " "))),
        network: Number(voice.localService === false),
        locale: localeRank(lang),
        quality:
          30 * Number(ENHANCED_VOICE.test(description)) +
          20 * Number(PREFERRED_VOICE.test(name)) -
          15 * Number(LOW_QUALITY_VOICE.test(description)),
      },
    ];
  });
  english.sort(
    (a, b) =>
      a.novelty - b.novelty ||
      a.network - b.network ||
      b.locale - a.locale ||
      b.quality - a.quality ||
      Number(Boolean(b.voice.isDefault)) - Number(Boolean(a.voice.isDefault)),
  );
  return english[0]?.voice;
}
