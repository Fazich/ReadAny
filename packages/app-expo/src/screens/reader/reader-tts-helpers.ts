import type { VisibleTTSSegment as TTSSegment, VisibleTTSContext } from "@/hooks/use-reader-bridge";
import { normalizeTTSDebugText } from "./tts-debug-utils";

function normalizeTTSSegmentIdentityText(text?: string | null) {
  return (text || "").replace(/\s+/g, " ").trim();
}

function stripCfiAssertions(value: string) {
  return value.replace(/\[[^\]]*\]/g, "");
}

function getTTSCfiStartIdentity(cfi?: string | null) {
  const raw = (cfi || "").trim();
  if (!raw) return "";
  const inner = raw.startsWith("epubcfi(") && raw.endsWith(")") ? raw.slice(8, -1) : raw;
  const bangIndex = inner.indexOf("!");
  if (bangIndex < 0) return stripCfiAssertions(inner);

  const sectionPath = stripCfiAssertions(inner.slice(0, bangIndex));
  const localPath = stripCfiAssertions(inner.slice(bangIndex + 1));
  const commaIndex = localPath.indexOf(",");
  if (commaIndex < 0) return `${sectionPath}!${localPath}`;

  const commonPath = localPath.slice(0, commaIndex);
  const rangePath = localPath.slice(commaIndex + 1);
  const rangeEndIndex = rangePath.indexOf(",");
  const startPath = rangeEndIndex >= 0 ? rangePath.slice(0, rangeEndIndex) : rangePath;
  return `${sectionPath}!${commonPath}${startPath}`;
}

export function previewTTSQueue(segments: TTSSegment[], limit = 8) {
  return segments.slice(0, limit).map((segment, index) => ({
    index,
    cfi: segment.cfi || null,
    text: normalizeTTSDebugText(segment.text),
  }));
}

function getTTSSegmentIdentity(segment: TTSSegment | null | undefined) {
  return `${getTTSCfiStartIdentity(segment?.cfi)}::${normalizeTTSSegmentIdentityText(segment?.text)}`;
}

export function filterDistinctTTSSegments(incoming: TTSSegment[], ...existingGroups: TTSSegment[][]) {
  const seen = new Set(existingGroups.flat().map(getTTSSegmentIdentity));
  return incoming.filter((segment) => {
    if (!segment.text.trim()) return false;
    const identity = getTTSSegmentIdentity(segment);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

export function dedupeTTSSegments(segments: TTSSegment[]) {
  return filterDistinctTTSSegments(segments);
}

export function areTTSSegmentListsEqual(a: TTSSegment[], b: TTSSegment[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if ((a[i]?.cfi || null) !== (b[i]?.cfi || null)) return false;
    if ((a[i]?.text || "").trim() !== (b[i]?.text || "").trim()) return false;
  }
  return true;
}

export function mergeUniqueTTSSegments(
  base: TTSSegment[],
  incoming: TTSSegment[],
  direction: "prepend" | "append" = "append",
) {
  return dedupeTTSSegments(direction === "prepend" ? [...incoming, ...base] : [...base, ...incoming]);
}

export function normalizeExtractedTTSSegments(segments: TTSSegment[]) {
  return dedupeTTSSegments((segments || []).map(({ text, cfi }) => ({ text: text.trim(), cfi })));
}

export function getTTSLyricContext(
  current: TTSSegment[],
  leading: VisibleTTSContext,
  center: VisibleTTSContext,
  trailing: VisibleTTSContext,
  limit: number,
) {
  if (limit <= 0) return { previous: [], future: [] };
  const previous = filterDistinctTTSSegments(
    [...(leading.before || []), ...(center.before || [])],
    current,
  ).slice(-limit);
  const future = filterDistinctTTSSegments(
    [...(center.after || []), ...(trailing.after || [])],
    previous,
    current,
  ).slice(0, limit);
  return { previous, future };
}
