/**
 * 单词发音 — 直接用浏览器 speechSynthesis（系统语音），固定英文音色与慢速。
 *
 * 不走听书用的 BrowserTTSPlayer，因此不会建立听书会话、不会改动 tts-store；
 * 但两者共用同一个 speechSynthesis 队列，所以只在听书完全停止时才允许发音（见卡片组件）。
 */

let activeUtterance: SpeechSynthesisUtterance | null = null;

function isSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

/** 朗读单个英文单词；播完或被取消时回调 onDone，系统语音不可用或真实报错时回调 onError。 */
export function speakEnglishWord(word: string, onDone: () => void, onError: () => void): void {
  if (!isSupported()) {
    onError();
    return;
  }
  stopSpeakingWord();
  const utterance = new SpeechSynthesisUtterance(word);
  utterance.lang = "en-US";
  utterance.rate = 0.9;
  const englishVoice = window.speechSynthesis
    .getVoices()
    .find((voice) => voice.lang.toLowerCase().startsWith("en"));
  if (englishVoice) utterance.voice = englishVoice;

  // 只有当前请求的回调才算数：取消或关闭卡片后，旧朗读的事件不能再影响界面状态。
  const finish = (failed: boolean) => {
    if (activeUtterance !== utterance) return;
    activeUtterance = null;
    if (failed) onError();
    else onDone();
  };
  utterance.onend = () => finish(false);
  utterance.onerror = (event) => {
    // 主动停止会被 WebView 报告成 canceled / interrupted，这不是发音故障。
    finish(event.error !== "canceled" && event.error !== "interrupted");
  };
  activeUtterance = utterance;
  window.speechSynthesis.speak(utterance);
}

/** 只取消本模块发起的单词朗读，不会打断听书。 */
export function stopSpeakingWord(): void {
  if (!activeUtterance) return;
  activeUtterance = null;
  if (isSupported()) window.speechSynthesis.cancel();
}
