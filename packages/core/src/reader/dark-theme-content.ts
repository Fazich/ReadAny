/**
 * Identify light paper with sparse, mostly neutral ink. A small colored or
 * midtone illustration can sit inside large white margins, so look at those
 * pixels independently from the amount of paper.
 */
export function classifyPdfPageIsLight(
  rgbaData: Uint8ClampedArray,
  width: number,
  height: number,
): boolean {
  const pixels = width * height;
  if (!pixels || rgbaData.length !== pixels * 4) return false;

  let paper = 0;
  let chromatic = 0;
  let midtone = 0;
  const tiles = 8;
  const tileInk = new Uint32Array(tiles * tiles);
  const tilePixels = new Uint32Array(tiles * tiles);

  for (let y = 0; y < height; y++) {
    const row = Math.floor((y * tiles) / height) * tiles;
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const opacity = rgbaData[offset + 3] / 255;
      const white = 255 * (1 - opacity);
      const r = rgbaData[offset] * opacity + white;
      const g = rgbaData[offset + 1] * opacity + white;
      const b = rgbaData[offset + 2] * opacity + white;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const spread = Math.max(r, g, b) - Math.min(r, g, b);
      const tile = row + Math.floor((x * tiles) / width);
      tilePixels[tile]++;

      if (luma >= 215 && spread <= 32) {
        paper++;
      } else {
        tileInk[tile]++;
        if (spread > 32) chromatic++;
        if (luma > 60 && luma < 215) midtone++;
      }
    }
  }

  return (
    paper / pixels >= 0.83 &&
    chromatic / pixels <= 0.012 &&
    midtone / pixels <= 0.09 &&
    // A densely filled region is characteristic of a dark image inset.
    !tileInk.some((ink, tile) => tilePixels[tile] >= 16 && ink / tilePixels[tile] > 0.72)
  );
}

/** Sample a rendered PDF canvas without reading its full-resolution bitmap. */
export function classifyPdfCanvasIsLight(canvas: HTMLCanvasElement): boolean {
  const sample = canvas.ownerDocument.createElement("canvas");
  sample.width = Math.min(128, canvas.width);
  sample.height = Math.min(128, canvas.height);
  try {
    const context = sample.getContext("2d", { willReadFrequently: true });
    if (!context) return false;
    context.imageSmoothingEnabled = false;
    context.drawImage(canvas, 0, 0, sample.width, sample.height);
    const { data } = context.getImageData(0, 0, sample.width, sample.height);
    return classifyPdfPageIsLight(data, sample.width, sample.height);
  } catch {
    return false;
  }
}

const BACKGROUND_CONTAINERS =
  "p, div, span, section, article, main, blockquote, ul, ol, li, dd, dt, h1, h2, h3, h4, h5, h6, td, th, caption, figcaption, label, pre, code, aside, figure, table, thead, tbody, tfoot, tr, dl, header, footer, nav, details, summary";
const TEXT_ELEMENTS = `${BACKGROUND_CONTAINERS}, strong, em, b, i, u, s, small, cite, q, sub, sup, font, mark`;
const SOFT_BACKGROUND_CONTAINERS = "pre, code, blockquote";

interface InlineOverride {
  element: HTMLElement;
  property: "color" | "background-color";
  originalValue: string;
  originalPriority: string;
  value: string;
}

const documentOverrides = new WeakMap<Document, InlineOverride[]>();

function readColor(color: string) {
  // CSSOM serializes ordinary sRGB CSS colors (including hex and named colors)
  // to rgb/rgba. Preserve colors in other color spaces.
  const match = color.match(/^rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)$/);
  if (!match) return;
  const r = Number(match[1]);
  const g = Number(match[2]);
  const b = Number(match[3]);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const spread = max - min;
  return {
    alpha: match[4] === undefined ? 1 : Number(match[4]),
    neutral: spread <= 24 && spread <= (max + min) * 0.35,
    luma: 0.299 * r + 0.587 * g + 0.114 * b,
  };
}

function isDarkNeutralText(color: string) {
  const ink = readColor(color);
  return ink && ink.alpha >= 0.7 && ink.neutral && ink.luma <= 115;
}

interface ChapterColors {
  text: string;
  clearBackground: boolean;
  lightBackdrop: HTMLElement | null;
}

export function syncEpubDarkModeColors(
  doc: Document,
  { isDark, foreground }: { isDark: boolean; foreground: string },
): void {
  for (const override of documentOverrides.get(doc) ?? []) {
    const { element, property, originalValue, originalPriority, value } = override;
    // Preserve changes made by the chapter since the override was applied.
    if (
      element.style.getPropertyValue(property) !== value ||
      element.style.getPropertyPriority(property) !== "important"
    ) {
      continue;
    }
    if (originalValue) element.style.setProperty(property, originalValue, originalPriority);
    else element.style.removeProperty(property);
  }
  documentOverrides.delete(doc);

  const win = doc.defaultView;
  if (!isDark || !win) return;

  const chapterColors = new Map<Element, ChapterColors>();
  const inspectColors = (element: Element): ChapterColors => {
    const cached = chapterColors.get(element);
    if (cached) return cached;

    const computed = win.getComputedStyle(element);
    const background = readColor(computed.backgroundColor);
    const clearBackground = Boolean(
      background?.neutral &&
        background.alpha >= 0.7 &&
        background.luma >= 205 &&
        element.matches(BACKGROUND_CONTAINERS) &&
        !element.closest("a"),
    );

    let lightBackdrop: HTMLElement | null = null;
    if (background && background.alpha >= 0.35 && !clearBackground) {
      if (background.luma >= 145 && element instanceof win.HTMLElement) lightBackdrop = element;
    } else if (element !== doc.body && element.parentElement) {
      lightBackdrop = inspectColors(element.parentElement).lightBackdrop;
    }

    const colors = { text: computed.color, clearBackground, lightBackdrop };
    chapterColors.set(element, colors);
    return colors;
  };

  const overrides: InlineOverride[] = [];
  const schedule = (element: HTMLElement, property: InlineOverride["property"], value: string) => {
    overrides.push({
      element,
      property,
      originalValue: element.style.getPropertyValue(property),
      originalPriority: element.style.getPropertyPriority(property),
      value,
    });
  };
  const brightened = new Set<HTMLElement>();
  const checkedBackdrops = new Set<HTMLElement>();
  const preserveInheritedText = (backdrop: HTMLElement) => {
    if (checkedBackdrops.has(backdrop)) return;
    checkedBackdrops.add(backdrop);
    const { text } = inspectColors(backdrop);
    if (backdrop.closest("a") || backdrop.style.color || !isDarkNeutralText(text)) return;
    // A light surface can inherit dark ink from a container that we brighten.
    // Pin the original ink at that boundary so its descendants keep the contrast.
    for (let parent = backdrop.parentElement; parent; parent = parent.parentElement) {
      if (brightened.has(parent)) {
        schedule(backdrop, "color", text);
        return;
      }
    }
  };

  // Read the author's cascade for the entire chapter before applying changes,
  // including colors inherited from an ancestor that will itself be changed.
  for (const element of Array.from(doc.querySelectorAll<HTMLElement>(TEXT_ELEMENTS))) {
    if (element.closest("a")) continue;
    const { text, clearBackground, lightBackdrop } = inspectColors(element);
    if (isDarkNeutralText(text)) {
      if (lightBackdrop) {
        preserveInheritedText(lightBackdrop);
      } else {
        schedule(element, "color", foreground);
        brightened.add(element);
      }
    }
    if (clearBackground) {
      schedule(
        element,
        "background-color",
        element.matches(SOFT_BACKGROUND_CONTAINERS) ? "rgba(255, 255, 255, 0.06)" : "transparent",
      );
    }
  }
  for (const override of overrides) {
    override.element.style.setProperty(override.property, override.value, "important");
    override.value = override.element.style.getPropertyValue(override.property);
  }
  documentOverrides.set(doc, overrides);
}
