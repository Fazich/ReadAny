import { ChevronRightIcon } from "@/components/ui/Icon";
import type { RootStackParamList } from "@/navigation/RootNavigator";
import { useColors } from "@/styles/theme";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useWordWiseStore } from "@readany/core/stores/wordwise-store";
import { clearWordWiseAICache } from "@readany/core/wordwise/cache";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { SettingsHeader } from "./SettingsHeader";

export default function WordWiseSettingsScreen({
  navigation,
}: NativeStackScreenProps<RootStackParamList, "WordWiseSettings">) {
  const { t } = useTranslation();
  const colors = useColors();
  const { hintLevel, setHintLevel, aiRefineEnabled, setAIRefineEnabled, customWords, knownWords } =
    useWordWiseStore();
  const [clearing, setClearing] = useState(false);
  const [message, setMessage] = useState("");
  async function clearCache() {
    setClearing(true);
    setMessage("");
    try {
      await clearWordWiseAICache();
      setMessage(t("reader.wordwise.cacheCleared"));
    } catch {
      setMessage(t("reader.wordwise.cacheError"));
    } finally {
      setClearing(false);
    }
  }
  const card = [styles.card, { backgroundColor: colors.card, borderColor: colors.border }];
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={["top"]}>
      <SettingsHeader title={t("reader.wordwise.title")} />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={{ color: colors.mutedForeground }}>{t("reader.wordwise.settingsDesc")}</Text>
        <View style={card}>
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
                <Text
                  style={{
                    color: level === hintLevel ? colors.primaryForeground : colors.foreground,
                  }}
                >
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
            </View>
            <Switch
              accessibilityLabel={t("reader.wordwise.ai")}
              value={aiRefineEnabled}
              onValueChange={setAIRefineEnabled}
            />
          </View>

          <Pressable
            accessibilityRole="button"
            style={[
              styles.row,
              { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
            ]}
            disabled={clearing}
            onPress={clearCache}
          >
            <Text style={{ color: colors.primary }}>{t("reader.wordwise.clearCache")}</Text>
            {clearing && <ActivityIndicator color={colors.primary} />}
          </Pressable>
          {!!message && (
            <Text accessibilityLiveRegion="polite" style={{ color: colors.mutedForeground }}>
              {message}
            </Text>
          )}
        </View>
        <Pressable
          style={[...card, styles.row]}
          accessibilityRole="button"
          onPress={() => navigation.navigate("WordWiseVocabulary")}
        >
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: colors.foreground, fontWeight: "600" }}>
              {t("reader.wordwise.manageVocabulary")}
            </Text>
            <Text style={{ color: colors.mutedForeground }}>
              {t("reader.wordwise.vocabularySummary", {
                custom: Object.keys(customWords).length,
                known: knownWords.length,
              })}
            </Text>
          </View>
          <ChevronRightIcon size={18} color={colors.mutedForeground} />
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  content: { padding: 16, gap: 16, width: "100%", maxWidth: 760, alignSelf: "center" },
  card: { padding: 16, gap: 10, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    minHeight: 44,
  },
  level: {
    flex: 1,
    minWidth: 44,
    minHeight: 44,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
});
