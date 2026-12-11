import { SpeakingVolumeIcon } from "@/components/ui/Icon";
import { SheetShell, type SheetShellHandle } from "@/components/ui/SheetShell";
import { speakEnglishWord, stopSpeakingWord } from "@/lib/platform/speak-word";
import { useTTSStore } from "@/stores";
import { useColors, withOpacity } from "@/styles/theme";
import {
  type WordWiseTap,
  isCustomOnlyWordWiseTap,
  normalizeWordKey,
} from "@readany/core/wordwise/dictionary";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

export function WordWiseCardModal({
  tap,
  onClose,
  onKnown,
  onAskAI,
}: { tap: WordWiseTap; onClose: () => void; onKnown: () => void; onAskAI: () => void }) {
  const { t } = useTranslation();
  const colors = useColors();
  const sheetRef = useRef<SheetShellHandle>(null);
  const [speaking, setSpeaking] = useState(false);
  const [pronounceFailed, setPronounceFailed] = useState(false);
  // 听书会话还在（播放 / 加载 / 暂停）时禁用发音，避免和听书抢音频焦点与语音队列。
  const ttsActive = useTTSStore((s) => s.playState !== "stopped");
  // 卡片会被原地换成另一个词（ReaderScreen 直接替换 tap），靠父组件的 key 触发卸载来停掉旧发音。
  useEffect(() => () => stopSpeakingWord(), []);
  const togglePronounce = () => {
    if (speaking) {
      stopSpeakingWord();
      setSpeaking(false);
      return;
    }
    setPronounceFailed(false);
    setSpeaking(true);
    void speakEnglishWord(
      tap.word,
      () => setSpeaking(false),
      () => {
        setSpeaking(false);
        setPronounceFailed(true);
      },
    );
  };
  const meta = [
    tap.lemma !== normalizeWordKey(tap.word) && tap.lemma,
    tap.phonetic && `/${tap.phonetic}/`,
  ]
    .filter(Boolean)
    .join(" · ");
  const gloss = tap.aiGloss || tap.gloss;
  return (
    <SheetShell ref={sheetRef} visible onClose={onClose} placement="bottom" maxHeight={440}>
      <ScrollView contentContainerStyle={styles.stack}>
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text style={[styles.word, { color: colors.foreground }]}>{tap.word}</Text>
            {!!meta && <Text style={{ color: colors.mutedForeground }}>{meta}</Text>}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("reader.wordwise.pronounce")}
            accessibilityState={{ disabled: ttsActive, busy: speaking }}
            disabled={ttsActive}
            hitSlop={4}
            onPress={togglePronounce}
            style={[
              styles.pronounce,
              speaking && { backgroundColor: withOpacity(colors.primary, 0.12) },
            ]}
          >
            <SpeakingVolumeIcon
              size={20}
              speaking={speaking}
              color={
                speaking ? colors.primary : ttsActive ? colors.mutedForeground : colors.foreground
              }
            />
          </Pressable>
        </View>
        {pronounceFailed && (
          <Text accessibilityLiveRegion="polite" style={{ color: colors.destructive }}>
            {t("reader.wordwise.pronounceFailed")}
          </Text>
        )}
        <Text style={[styles.gloss, { color: colors.foreground }]}>
          {tap.aiGloss && (
            <Text style={{ color: colors.primary }}>
              {t("reader.wordwise.contextual")}
              {"  "}
            </Text>
          )}
          {gloss}
        </Text>
        {!!tap.detail && tap.detail !== gloss && (
          <Text style={[styles.detail, { borderColor: colors.border, color: colors.foreground }]}>
            {tap.detail}
          </Text>
        )}
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            onPress={() => (sheetRef.current ? sheetRef.current.dismiss(onKnown) : onKnown())}
            style={[styles.button, { backgroundColor: colors.muted }]}
          >
            <Text style={{ color: colors.foreground }}>
              {t(
                isCustomOnlyWordWiseTap(tap)
                  ? "reader.wordwise.removeCustom"
                  : "reader.wordwise.markKnown",
              )}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => (sheetRef.current ? sheetRef.current.dismiss(onAskAI) : onAskAI())}
            style={styles.button}
          >
            <Text style={{ color: colors.primary }}>{t("reader.wordwise.askAI")}</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SheetShell>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 12, paddingVertical: 10 },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
  },
  headerText: { flex: 1 },
  pronounce: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  word: { fontSize: 28, fontWeight: "600", marginBottom: 2 },
  gloss: { fontSize: 16, fontWeight: "600" },
  detail: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
    fontSize: 15,
    lineHeight: 22,
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  button: { borderRadius: 8, paddingHorizontal: 12, minHeight: 44, justifyContent: "center" },
});
