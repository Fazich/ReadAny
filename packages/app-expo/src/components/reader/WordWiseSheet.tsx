import { ChevronRightIcon } from "@/components/ui/Icon";
import { SheetShell } from "@/components/ui/SheetShell";
import { useColors } from "@/styles/theme";
import { useWordWiseStore } from "@readany/core/stores/wordwise-store";
import type { WordWiseAIStatus } from "@readany/core/wordwise/ai";
import { useTranslation } from "react-i18next";
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";

export function WordWiseSheet({
  visible,
  bookId,
  isFixedLayout,
  status,
  onClose,
  onManageVocabulary,
}: {
  visible: boolean;
  bookId: string;
  isFixedLayout: boolean;
  status: WordWiseAIStatus;
  onManageVocabulary?: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const colors = useColors();
  const {
    bookWordWiseEnabled,
    customWords,
    knownWords,
    hintLevel,
    aiRefineEnabled,
    setBookWordWise,
    setHintLevel,
    setAIRefineEnabled,
  } = useWordWiseStore();
  const title = t("reader.wordwise.title");
  const enabled = !isFixedLayout && bookWordWiseEnabled[bookId] === true;
  return (
    <SheetShell visible={visible} onClose={onClose} placement="bottom" maxHeight={580}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.stack}>
        <View style={styles.row}>
          <Text style={[styles.title, { color: colors.foreground }]}>{title}</Text>
          <Switch
            accessibilityLabel={title}
            value={enabled}
            disabled={isFixedLayout}
            onValueChange={(value) => setBookWordWise(bookId, value)}
          />
        </View>
        {isFixedLayout ? (
          <Text style={{ color: colors.mutedForeground }}>{t("reader.wordwise.unsupported")}</Text>
        ) : (
          <>
            <Text style={{ color: colors.foreground }}>
              {t("reader.wordwise.level", { level: hintLevel })}
            </Text>
            <View style={styles.row}>
              {([1, 2, 3, 4, 5] as const).map((level) => (
                <Pressable
                  key={level}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: level === hintLevel }}
                  accessibilityLabel={t(`reader.wordwise.level${level}`)}
                  onPress={() => setHintLevel(level)}
                  style={[
                    styles.level,
                    { backgroundColor: level === hintLevel ? colors.primary : colors.muted },
                  ]}
                >
                  <Text style={{ color: level === hintLevel ? "#fff" : colors.foreground }}>
                    {level}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Text style={{ color: colors.mutedForeground }}>
              {t(`reader.wordwise.level${hintLevel}`)}
            </Text>
            <View style={styles.row}>
              <View>
                <Text style={{ color: colors.foreground }}>{t("reader.wordwise.ai")}</Text>
                {enabled && aiRefineEnabled && (
                  <Text accessibilityLiveRegion="polite" style={{ color: colors.mutedForeground }}>
                    {t(`reader.wordwise.${status}`)}
                  </Text>
                )}
              </View>
              <Switch
                accessibilityLabel={t("reader.wordwise.ai")}
                value={aiRefineEnabled}
                onValueChange={setAIRefineEnabled}
              />
            </View>
          </>
        )}
        {onManageVocabulary && (
          <Pressable
            style={[styles.row, { minHeight: 52 }]}
            accessibilityRole="button"
            onPress={onManageVocabulary}
          >
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.primary }}>{t("reader.wordwise.manageVocabulary")}</Text>
              <Text style={{ color: colors.mutedForeground }}>
                {t("reader.wordwise.vocabularySummary", {
                  custom: Object.keys(customWords).length,
                  known: knownWords.length,
                })}
              </Text>
            </View>
            <ChevronRightIcon size={18} color={colors.mutedForeground} />
          </Pressable>
        )}
      </ScrollView>
    </SheetShell>
  );
}
const styles = StyleSheet.create({
  stack: { gap: 10, paddingVertical: 8 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  title: { fontSize: 17, fontWeight: "600" },

  level: {
    flex: 1,
    minHeight: 44,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
});
