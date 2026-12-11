import {
  type PlayWordMp3Result,
  pronounceEnglishWord,
  selectBestEnglishSystemVoice,
} from "@readany/core/tts";

let activeRequest = 0;
let activeController: AbortController | null = null;
let activeSource: AudioBufferSourceNode | null = null;
let activeUtterance: SpeechSynthesisUtterance | null = null;
let audioContext: AudioContext | null = null;

async function ensureRunningAudioContext(): Promise<AudioContext | null> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!audioContext || audioContext.state === "closed") audioContext = new AudioContext();
    const context = audioContext;
    if (context.state !== "running") {
      const resumed = await Promise.race([
        context.resume().then(() => true),
        new Promise<false>((resolve) => {
          timeout = setTimeout(() => resolve(false), 500);
        }),
      ]);
      if (!resumed) return null;
    }
    return context.state === "running" ? context : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function waitForVoices(synthesis: SpeechSynthesis, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timeout);
      synthesis.removeEventListener("voiceschanged", finish);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timeout = setTimeout(finish, 300);
    synthesis.addEventListener("voiceschanged", finish, { once: true });
    signal.addEventListener("abort", finish, { once: true });
  });
}

export function stopSpeakingWord(): void {
  activeRequest += 1;
  activeController?.abort();
  activeController = null;
}

export function speakEnglishWord(word: string, onDone: () => void, onError: () => void): void {
  stopSpeakingWord();
  const request = activeRequest;
  const controller = new AbortController();
  activeController = controller;
  const { signal } = controller;
  const isStale = () => request !== activeRequest || signal.aborted;
  // Start creation/resume while the click still grants user activation.
  const contextReady = ensureRunningAudioContext();

  const playMp3 = async (audio: ArrayBuffer): Promise<PlayWordMp3Result> => {
    const context = await contextReady;
    if (isStale()) return "aborted";
    if (!context || context.state !== "running") return "unavailable";

    try {
      const buffer = await context.decodeAudioData(audio.slice(0));
      if (isStale()) return "aborted";
      if (context.state !== "running") return "unavailable";
      const source = context.createBufferSource();
      source.buffer = buffer;
      return await new Promise<PlayWordMp3Result>((resolve) => {
        const finish = (result: PlayWordMp3Result) => {
          if (activeSource !== source) return;
          activeSource = null;
          source.onended = null;
          signal.removeEventListener("abort", onAbort);
          source.disconnect();
          resolve(result);
        };
        const onAbort = () => {
          try {
            source.stop();
          } catch (error) {
            console.warn("[WordWise] Failed to stop pronunciation audio", error);
          }
          finish("aborted");
        };
        activeSource = source;
        source.onended = () => finish(isStale() ? "aborted" : "played");
        signal.addEventListener("abort", onAbort, { once: true });
        try {
          source.connect(context.destination);
          source.start();
        } catch {
          finish("unavailable");
        }
      });
    } catch {
      return isStale() ? "aborted" : "invalid_audio";
    }
  };

  const playSystem = async (): Promise<boolean> => {
    if (isStale() || typeof window === "undefined" || !window.speechSynthesis) return false;
    const synthesis = window.speechSynthesis;
    let voices = synthesis.getVoices();
    if (!voices.length) {
      await waitForVoices(synthesis, signal);
      if (isStale()) return false;
      voices = synthesis.getVoices();
    }
    const selected = selectBestEnglishSystemVoice(
      voices.map((voice) => ({
        voice,
        id: voice.voiceURI,
        name: voice.name,
        lang: voice.lang,
        localService: voice.localService,
        isDefault: voice.default,
      })),
    );
    const utterance = new SpeechSynthesisUtterance(word.trim());
    utterance.lang = "en-US";
    utterance.rate = 1.0;
    if (selected) utterance.voice = selected.voice;

    return new Promise((resolve) => {
      const finish = (played: boolean) => {
        if (activeUtterance !== utterance) return;
        activeUtterance = null;
        utterance.onend = null;
        utterance.onerror = null;
        signal.removeEventListener("abort", onAbort);
        resolve(played);
      };
      const onAbort = () => {
        finish(false);
        synthesis.cancel();
      };
      activeUtterance = utterance;
      utterance.onend = () => finish(true);
      utterance.onerror = (event) => {
        finish(event.error === "canceled" || event.error === "interrupted");
      };
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        synthesis.speak(utterance);
      } catch {
        finish(false);
      }
    });
  };

  void pronounceEnglishWord(word, { signal, playMp3, playSystem })
    .catch(() => "failed" as const)
    .then((result) => {
      if (isStale()) return;
      activeController = null;
      if (result === "failed") onError();
      else onDone();
    });
}
