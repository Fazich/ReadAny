/**
 * 单词发音 — 用应用自带的 SystemTtsSynthesis 原生模块合成到临时文件，再用 expo-av 播放。
 *
 * 不走 expo-speech：它在 Android 上会额外创建第二个 TextToSpeech 实例（ColorOS 等引擎会崩，
 * 见 system-voices.ts），而且 language 用 Locale(String) 解析，"en-US" 会回退到设备默认语言。
 * 也不走听书用的 TrackPlayer，因此不会建立听书会话、不会改动 tts-store。
 */
import { Audio } from "expo-av";
import { File } from "expo-file-system";
import { canUseSystemTtsSynthesis, synthesizeSystemTtsToFile } from "./system-tts-synthesis";
import { getSystemVoiceOptionsAsync } from "./system-voices";

const WORD_RATE = 0.9;

/** 一次发音请求自己持有的资源，停止、失败、完成时都只清理自己这一份。 */
interface ActiveEntry {
  sound: Audio.Sound | null;
  file: string | null;
}

let activeRequest = 0;
let current: ActiveEntry | null = null;

function deleteTempFile(uri: string) {
  try {
    new File(uri).delete();
  } catch {}
}

async function release(entry: ActiveEntry) {
  if (current === entry) current = null;
  const { sound, file } = entry;
  entry.sound = null;
  entry.file = null;
  if (sound) await sound.unloadAsync().catch(() => {});
  if (file) deleteTempFile(file);
}

/** 停止当前单词发音；进行中的合成请求随之失效，不会再出声。 */
export function stopSpeakingWord(): void {
  activeRequest += 1;
  const entry = current;
  current = null;
  if (entry) void release(entry);
}

/** 朗读单个英文单词；播完回调 onDone，没有英文语音或合成/播放失败时回调 onError。 */
export async function speakEnglishWord(
  word: string,
  onDone: () => void,
  onError: () => void,
): Promise<void> {
  const request = ++activeRequest;
  const isStale = () => request !== activeRequest;
  const entry: ActiveEntry = { sound: null, file: null };
  current = entry;

  const settle = async (failed: boolean) => {
    await release(entry);
    // 清理是异步的，期间可能已经停止或开始了新的发音：过期回调不能再改界面状态。
    if (isStale()) return;
    activeRequest += 1;
    if (failed) onError();
    else onDone();
  };

  try {
    if (!canUseSystemTtsSynthesis()) throw new Error("System TTS synthesis module is unavailable");
    const voices = await getSystemVoiceOptionsAsync();
    const englishVoice =
      voices.find((voice) => voice.lang.toLowerCase().startsWith("en-us")) ??
      voices.find((voice) => voice.lang.toLowerCase().startsWith("en"));
    if (!englishVoice) throw new Error("No English voice available");
    if (isStale()) {
      await release(entry);
      return;
    }
    // language 一起传：Android 设置 voice 失败时至少还能落到英文 locale，而不是设备默认语言。
    const uri = await synthesizeSystemTtsToFile(word, {
      rate: WORD_RATE,
      language: "en-US",
      voice: englishVoice.id,
    });
    entry.file = uri;
    if (isStale()) {
      await release(entry);
      return;
    }
    const { sound } = await Audio.Sound.createAsync({ uri });
    entry.sound = sound;
    if (isStale()) {
      await release(entry);
      return;
    }
    sound.setOnPlaybackStatusUpdate((status) => {
      if (!status.isLoaded) {
        if ("error" in status) void settle(true);
        return;
      }
      if (status.didJustFinish) void settle(false);
    });
    await sound.playAsync();
  } catch {
    await settle(true);
  }
}
