import { CheckIcon, ChevronDownIcon, Trash2Icon } from "@/components/ui/Icon";
import type { RootStackParamList } from "@/navigation/RootNavigator";
import { useColors } from "@/styles/theme";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useWordWiseVocabulary } from "@readany/core/hooks/use-wordwise-vocabulary";
import { hasExpandableDetail } from "@readany/core/wordwise/vocabulary";
import { useTranslation } from "react-i18next";
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { SettingsHeader } from "./SettingsHeader";

function Action({
  label,
  onPress,
  disabled,
  destructive,
}: { label: string; onPress: () => void; disabled?: boolean; destructive?: boolean }) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={styles.action}
    >
      <Text
        style={{
          textAlign: "center",
          color: disabled
            ? colors.mutedForeground
            : destructive
              ? colors.destructive
              : colors.primary,
          fontWeight: "600",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export default function WordWiseVocabularyScreen({
  route,
}: NativeStackScreenProps<RootStackParamList, "WordWiseVocabulary">) {
  const { t } = useTranslation();
  const colors = useColors();
  const v = useWordWiseVocabulary(route.params?.initialTab);
  const search = t(v.custom ? "reader.wordwise.searchCustom" : "reader.wordwise.search");
  const clear = t(v.custom ? "reader.wordwise.clearCustom" : "reader.wordwise.clearKnown");
  function confirmClear() {
    Alert.alert(
      t(
        v.custom
          ? "reader.wordwise.clearCustomConfirmTitle"
          : "reader.wordwise.clearKnownConfirmTitle",
      ),
      t(
        v.custom
          ? "reader.wordwise.clearCustomConfirmDesc"
          : "reader.wordwise.clearKnownConfirmDesc",
        { count: v.count },
      ),
      [
        { text: t("common.cancel"), style: "cancel" },
        { text: clear, style: "destructive", onPress: v.clear },
      ],
    );
  }
  function renderWord({ item: word }: { item: string }) {
    const entry = v.custom ? v.customWords[word] : undefined;
    const expandable = entry && hasExpandableDetail(entry);
    const open = v.expanded === word;
    const selected = v.selected.has(word);
    return (
      <View
        style={[
          styles.row,
          styles.item,
          {
            borderColor: colors.border,
            backgroundColor: v.selecting && selected ? colors.muted : colors.background,
          },
        ]}
      >
        <Pressable
          style={[styles.row, { flex: 1, minHeight: 44 }]}
          disabled={!v.selecting && !expandable}
          accessibilityRole={v.selecting ? "checkbox" : expandable ? "button" : "text"}
          accessibilityState={
            v.selecting ? { checked: selected } : expandable ? { expanded: open } : {}
          }
          accessibilityHint={
            !v.selecting && expandable
              ? t(open ? "reader.wordwise.hideDetail" : "reader.wordwise.showDetail")
              : undefined
          }
          onPress={() => v.toggleWord(word)}
        >
          {v.selecting && (
            <View
              style={[
                styles.check,
                { borderColor: selected ? colors.primary : colors.mutedForeground },
              ]}
            >
              {selected && <CheckIcon color={colors.primary} size={16} />}
            </View>
          )}
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={{ color: colors.foreground, fontSize: 16, fontWeight: "600" }}>
              {word}{" "}
              {entry?.phonetic && (
                <Text style={{ fontSize: 14, fontWeight: "400", color: colors.mutedForeground }}>
                  {entry.phonetic}
                </Text>
              )}
            </Text>
            {entry && <Text style={{ color: colors.foreground }}>{entry.gloss}</Text>}
            {open && expandable && (
              <Text style={{ color: colors.mutedForeground, lineHeight: 21 }}>{entry.detail}</Text>
            )}
          </View>
          {!v.selecting && expandable && (
            <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}>
              <ChevronDownIcon color={colors.mutedForeground} size={16} />
            </View>
          )}
        </Pressable>
        {!v.selecting && (
          <>
            {entry && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("reader.wordwise.markKnown")}
                onPress={() => v.markKnown(word)}
                style={styles.action}
              >
                <CheckIcon size={20} color={colors.primary} />
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("reader.wordwise.remove")}
              onPress={() => v.remove(word)}
              style={styles.action}
            >
              <Trash2Icon size={18} color={colors.mutedForeground} />
            </Pressable>
          </>
        )}
      </View>
    );
  }
  return (
    <SafeAreaView
      edges={["top", "left", "right", "bottom"]}
      style={{ flex: 1, backgroundColor: colors.background }}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <SettingsHeader
          title={t("reader.wordwise.manageVocabulary")}
          right={
            <Action
              label={t(v.selecting ? "reader.wordwise.done" : "reader.wordwise.select")}
              onPress={v.toggleBatch}
              disabled={!v.count && !v.selecting}
            />
          }
        />
        <View style={styles.content}>
          <View style={[styles.row, styles.tabs, { backgroundColor: colors.muted }]}>
            {(["custom", "known"] as const).map((tab) => {
              const custom = tab === "custom";
              const active = v.custom === custom;
              return (
                <Pressable
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  key={tab}
                  style={[
                    styles.action,
                    {
                      flex: 1,
                      borderRadius: 8,
                      backgroundColor: active ? colors.card : colors.muted,
                    },
                  ]}
                  onPress={() => v.switchTab(tab)}
                >
                  <Text
                    style={{
                      textAlign: "center",
                      fontWeight: "600",
                      color: active ? colors.primary : colors.mutedForeground,
                    }}
                  >
                    {t(custom ? "reader.wordwise.customWords" : "reader.wordwise.known")} (
                    {custom ? v.customCount : v.knownCount})
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <View style={[styles.row, { paddingHorizontal: 12, paddingBottom: 8 }]}>
            <TextInput
              style={[styles.input, { color: colors.foreground, backgroundColor: colors.muted }]}
              accessibilityLabel={search}
              placeholder={search}
              placeholderTextColor={colors.mutedForeground}
              autoCapitalize="none"
              autoCorrect={false}
              clearButtonMode="while-editing"
              value={v.query}
              onChangeText={v.setQuery}
            />
            <Action
              label={t(
                v.sort === "recent" ? "reader.wordwise.sortRecent" : "reader.wordwise.sortAlpha",
              )}
              onPress={v.toggleSort}
            />
            <Pressable
              style={styles.action}
              accessibilityRole="button"
              accessibilityLabel={clear}
              onPress={confirmClear}
              disabled={!v.count}
            >
              <Trash2Icon size={20} color={v.count ? colors.destructive : colors.mutedForeground} />
            </Pressable>
          </View>
          <FlatList
            style={{ flex: 1 }}
            data={v.filtered}
            extraData={{
              selecting: v.selecting,
              selected: v.selected,
              expanded: v.expanded,
              customWords: v.customWords,
            }}
            keyExtractor={(lemma) => lemma}
            renderItem={renderWord}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            removeClippedSubviews
            initialNumToRender={20}
            maxToRenderPerBatch={20}
            ListEmptyComponent={
              <Text style={{ color: colors.mutedForeground, textAlign: "center", padding: 24 }}>
                {t(
                  v.count
                    ? "reader.wordwise.empty"
                    : v.custom
                      ? "reader.wordwise.emptyCustom"
                      : "reader.wordwise.emptyKnown",
                )}
              </Text>
            }
          />
          {v.selecting && (
            <View
              style={{
                borderTopWidth: StyleSheet.hairlineWidth,
                borderColor: colors.border,
                paddingHorizontal: 16,
              }}
            >
              <View style={styles.row}>
                <Action
                  label={t(
                    v.allSelected ? "reader.wordwise.deselectAll" : "reader.wordwise.selectAll",
                  )}
                  onPress={v.toggleAll}
                  disabled={!v.filtered.length}
                />
                <Text style={{ color: colors.foreground }}>
                  {t("reader.wordwise.selectedCount", { count: v.selectedCount })}
                </Text>
              </View>
              <View style={styles.row}>
                {v.custom && (
                  <Action
                    label={t("reader.wordwise.batchMarkKnown")}
                    onPress={v.markSelected}
                    disabled={!v.selectedCount}
                  />
                )}
                <Action
                  destructive
                  label={t("reader.wordwise.batchRemove")}
                  onPress={v.removeSelected}
                  disabled={!v.selectedCount}
                />
              </View>
            </View>
          )}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  content: { flex: 1, maxWidth: 760, width: "100%", alignSelf: "center" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  tabs: { padding: 4, margin: 12, borderRadius: 12 },
  input: { flex: 1, minHeight: 44, borderRadius: 10, paddingHorizontal: 12, fontSize: 16 },
  action: {
    minHeight: 44,
    minWidth: 44,
    flexShrink: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  item: {
    paddingVertical: 8,
    paddingLeft: 16,
    paddingRight: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  check: {
    width: 20,
    height: 20,
    borderRadius: 5,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
