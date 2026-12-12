import { expect, it } from "vitest";
import { formatClock, formatDateLabel, getPeakChartDatum, localizeSemanticLabel } from "./format-utils";
import type { StatsChartBlock } from "./schema";

it("formats local time using the requested hour cycle", () => {
  const timestamp = new Date(2026, 0, 2, 15, 4).getTime();
  expect(formatClock(timestamp, true)).toBe("15:04");
  expect(formatClock(timestamp, false)).toMatch(/^03:04\sPM$/);
  expect(formatClock(undefined, false)).toBe("—");
  expect(formatClock(0, true)).toBe("—");
});

it("formats local calendar dates without shifting the day", () => {
  expect(formatDateLabel("2024-02-29", true)).toBe("2024年2月29日");
  expect(formatDateLabel("2024-02-29", false)).toBe("Feb 29, 2024");
  expect(formatDateLabel(undefined, true)).toBe("—");
});

it("returns the first positive maximum without reordering the chart", () => {
  const chart: StatsChartBlock = { id: "a", title: "A", type: "bar", data: [] };
  expect(getPeakChartDatum(chart)).toBeNull();
  chart.data.push({ key: "a", label: "A", value: 0 });
  expect(getPeakChartDatum(chart)).toBeNull();
  const peak = { key: "b", label: "B", value: 4 };
  chart.data.push(peak, { key: "c", label: "C", value: 4 });
  expect(getPeakChartDatum(chart)).toBe(peak);
  expect(chart.data.map((d) => d.key)).toEqual(["a", "b", "c"]);
});

it("resolves special categories and known labels, otherwise preserving the fallback", () => {
  const label = (key: string) => localizeSemanticLabel(key, "Other", { morning: "早晨" }, "未分类");
  expect(label("__uncategorized__")).toBe("未分类");
  expect(label("morning")).toBe("早晨");
  expect(label("unknown")).toBe("Other");
});
