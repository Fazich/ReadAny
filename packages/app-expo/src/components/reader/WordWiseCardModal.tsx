import { SheetShell, type SheetShellHandle } from "@/components/ui/SheetShell";
import { useColors } from "@/styles/theme";
import {
  type WordWiseTap,
  isCustomOnlyWordWiseTap,
  normalizeWordKey,
} from "@readany/core/wordwise/dictionary";
import { useRef } from "react";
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
        <View>
          <Text style={[styles.word, { color: colors.foreground }]}>{tap.word}</Text>
          {!!meta && <Text style={{ color: colors.mutedForeground }}>{meta}</Text>}
        </View>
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
