import {
  type PlayWordMp3Result,
  pronounceEnglishWord,
  selectBestEnglishSystemVoice,
} from "@readany/core/tts";
import { Audio } from "expo-av";
import { File, Paths } from "expo-file-system";
import { canUseSystemTtsSynthesis, synthesizeSystemTtsToFile } from "./system-tts-synthesis";
import { getSystemVoiceOptionsAsync } from "./system-voices";

const WORD_RATE = 1.0;

interface ActiveEntry {
  controller: AbortController;
  sound: Audio.Sound | null;
  file: File | null;
}

let activeRequest = 0;
let current: ActiveEntry | null = null;

async function release(entry: ActiveEntry): Promise<void> {
  const { sound, file } = entry;
  entry.sound = null;
  entry.file = null;
  try {
    if (sound) {
      sound.setOnPlaybackStatusUpdate(null);
      await sound.unloadAsync();
    }
  } catch (error) {
    console.warn("[WordWise] Failed to unload pronunciation audio", error);
  } finally {
    try {
      if (file?.exists) file.delete();
    } catch (error) {
      console.warn("[WordWise] Failed to delete pronunciation audio", error);
    }
  }
}

export function stopSpeakingWord(): void {
  activeRequest += 1;
  const entry = current;
  current = null;
  if (entry) {
    entry.controller.abort();
    void release(entry);
  }
}

export async function speakEnglishWord(
  word: string,
  onDone: () => void,
  onError: () => void,
): Promise<void> {
  stopSpeakingWord();
  const request = activeRequest;
  const entry: ActiveEntry = { controller: new AbortController(), sound: null, file: null };
  current = entry;
  const { signal } = entry.controller;
  const isStale = () => request !== activeRequest || signal.aborted;

  const playFile = async (file: File): Promise<PlayWordMp3Result> => {
    entry.file = file;
    let onAbort: (() => void) | undefined;
    try {
      if (isStale()) return "aborted";
      const { sound } = await Audio.Sound.createAsync({ uri: file.uri });
      entry.sound = sound;
      if (isStale()) return "aborted";

      const playback = new Promise<PlayWordMp3Result>((resolve) => {
        sound.setOnPlaybackStatusUpdate((status) => {
          if (isStale()) resolve("aborted");
          else if (!status.isLoaded && status.error) resolve("invalid_audio");
          else if (status.isLoaded && status.didJustFinish) resolve("played");
        });
        onAbort = () => resolve("aborted");
        signal.addEventListener("abort", onAbort, { once: true });
      });
      const status = await sound.playAsync();
      if (isStale()) return "aborted";
      if (!status.isLoaded) return "invalid_audio";
      const result = await playback;
      return isStale() ? "aborted" : result;
    } catch {
      return isStale() ? "aborted" : "invalid_audio";
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
      await release(entry);
    }
  };

  const playMp3 = async (audio: ArrayBuffer): Promise<PlayWordMp3Result> => {
    if (isStale()) return "aborted";
    try {
      const file = new File(Paths.cache, `wordwise_word_${request}_${Date.now()}.mp3`);
      entry.file = file;
      file.write(new Uint8Array(audio));
      const result = await playFile(file);
      return isStale() ? "aborted" : result;
    } catch {
      await release(entry);
      return isStale() ? "aborted" : "invalid_audio";
    }
  };

  const playSystem = async (): Promise<boolean> => {
    if (isStale() || !canUseSystemTtsSynthesis()) return false;
    const voices = await getSystemVoiceOptionsAsync();
    if (isStale()) return false;
    const voice = selectBestEnglishSystemVoice(voices);
    if (!voice) return false;

    const uri = await synthesizeSystemTtsToFile(word.trim(), {
      rate: WORD_RATE,
      language: "en-US",
      voice: voice.id,
    });
    const file = new File(uri);
    if (isStale()) {
      entry.file = file;
      await release(entry);
      return false;
    }
    const result = await playFile(file);
    return !isStale() && result === "played";
  };

  const result = await pronounceEnglishWord(word, { signal, playMp3, playSystem }).catch(
    () => "failed" as const,
  );
  if (isStale()) return;
  current = null;
  if (result === "played") onDone();
  else onError();
}
