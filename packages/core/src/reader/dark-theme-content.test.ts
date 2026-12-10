// @vitest-environment jsdom
import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";
import { classifyPdfPageIsLight, syncEpubDarkModeColors } from "./dark-theme-content";

const PAGE_SIZE = 128;

function classifyPage(colorAt: (x: number, y: number) => [number, number, number]) {
  const data = new Uint8ClampedArray(PAGE_SIZE * PAGE_SIZE * 4);
  for (let y = 0; y < PAGE_SIZE; y++) {
    for (let x = 0; x < PAGE_SIZE; x++) {
      data.set([...colorAt(x, y), 255], (y * PAGE_SIZE + x) * 4);
    }
  }
  return classifyPdfPageIsLight(data, PAGE_SIZE, PAGE_SIZE);
}

describe("classifyPdfPageIsLight", () => {
  it("accepts clean paper with rows of text and line art", () => {
    expect(
      classifyPage((x, y) =>
        x > 14 && x < 110 && y > 16 && y < 112 && (y % 8 === 0 || x === 64)
          ? [28, 28, 28]
          : [251, 251, 249],
      ),
    ).toBe(true);
  });

  it("rejects a colorful inset even when white margins dominate the page", () => {
    expect(
      classifyPage((x, y) =>
        x >= 48 && x < 80 && y >= 48 && y < 80 ? [125, 172, 225] : [255, 255, 255],
      ),
    ).toBe(false);
  });

  it("rejects a grayscale photo with large white margins", () => {
    expect(
      classifyPage((x, y) => {
        if (x < 37 || x >= 91 || y < 37 || y >= 91) return [255, 255, 255];
        const shade = 70 + ((x + y) % 20) * 6;
        return [shade, shade, shade];
      }),
    ).toBe(false);
  });

  it("rejects an already dark page and missing pixel data", () => {
    expect(classifyPage(() => [28, 28, 30])).toBe(false);
    expect(classifyPdfPageIsLight(new Uint8ClampedArray(), 128, 128)).toBe(false);
  });
});

describe("syncEpubDarkModeColors", () => {
  const dark = { isDark: true, foreground: "#e8e8ed" };
  const light = { isDark: false, foreground: "#1a1a1a" };

  it("restores inline values and priorities and leaves CSS-authored styles in the cascade", () => {
    document.head.innerHTML = "<style>article { color: #222; background-color: #eee; }</style>";
    document.body.innerHTML = `
      <article>
        <p style="color: black !important; background-color: #f4f4f4">Text</p>
        <blockquote style="background-color: white"><code>Code</code></blockquote>
      </article>
    `;
    const article = document.querySelector("article");
    const paragraph = document.querySelector("p");
    const quote = document.querySelector("blockquote");
    assert(article && paragraph && quote);
    const originalColor = paragraph.style.color;
    const originalBackground = paragraph.style.backgroundColor;

    syncEpubDarkModeColors(document, dark);
    expect(getComputedStyle(paragraph).color).toBe("rgb(232, 232, 237)");
    expect(paragraph.style.backgroundColor).toBe("transparent");
    expect(article.style.color).toBe("rgb(232, 232, 237)");
    expect(article.style.backgroundColor).toBe("transparent");
    expect(quote.style.backgroundColor).toBe("rgba(255, 255, 255, 0.06)");

    syncEpubDarkModeColors(document, dark);
    syncEpubDarkModeColors(document, light);
    expect(paragraph.style.color).toBe(originalColor);
    expect(paragraph.style.getPropertyPriority("color")).toBe("important");
    expect(paragraph.style.backgroundColor).toBe(originalBackground);
    expect(paragraph.style.getPropertyPriority("background-color")).toBe("");
    expect(article.style.color).toBe("");
    expect(article.style.backgroundColor).toBe("");
    expect(getComputedStyle(article).color).toBe("rgb(34, 34, 34)");
    expect(getComputedStyle(article).backgroundColor).toBe("rgb(238, 238, 238)");
    expect(quote.style.backgroundColor).toBe("white");
  });

  it("preserves colorful text, colorful backgrounds and inline-styled links", () => {
    document.head.innerHTML = "";
    document.body.innerHTML = `
      <div style="background-color: #eddf52; color: #18338b"><span>Colored text</span></div>
      <p><a style="color: #222" href="#"><span style="color: black">Link</span></a></p>
      <span style="color: #200000">Dark red text</span>
      <p style="color: black; background-color: #333">Gray background</p>
    `;
    const elements = Array.from(document.querySelectorAll("div, a, a span, body > span"));
    const styles = elements.map((element) => element.getAttribute("style"));
    syncEpubDarkModeColors(document, dark);
    expect(elements.map((element) => element.getAttribute("style"))).toEqual(styles);
    const coloredText = document.querySelector("div span");
    const grayBackground = document.querySelector("p:last-child");
    assert(coloredText && grayBackground);
    expect(getComputedStyle(coloredText).color).toBe("rgb(24, 51, 139)");
    expect(getComputedStyle(grayBackground).backgroundColor).toBe("rgb(51, 51, 51)");
    syncEpubDarkModeColors(document, light);
    expect(elements.map((element) => element.getAttribute("style"))).toEqual(styles);
  });

  it("keeps dark text readable on pastel callouts and highlights", () => {
    document.head.innerHTML = "";
    document.body.innerHTML = `
      <section style="color: #1f2937">
        <aside style="background-color: #fef3c7"><p data-ink>Inherited dark text</p></aside>
        <figure style="background-color: #e0f2fe"><figcaption data-ink style="color: #000">Caption</figcaption></figure>
        <p><mark data-ink style="background-color: #eddf52; color: #000">Highlight</mark></p>
        <footer style="background-color: rgba(254, 243, 199, 0.35)">
          <strong data-ink style="color: #000">Translucent callout</strong>
        </footer>
        <p data-dark-surface style="background-color: #333; color: black">Dark surface</p>
      </section>
    `;
    const darkInk = Array.from(document.querySelectorAll<HTMLElement>("[data-ink]"));
    const authorColors = darkInk.map((element) => getComputedStyle(element).color);
    const section = document.querySelector("section");
    const darkSurface = document.querySelector("[data-dark-surface]");
    const backdrop = document.querySelector("aside");
    assert(section && darkSurface && backdrop);

    syncEpubDarkModeColors(document, dark);
    expect(getComputedStyle(section).color).toBe("rgb(232, 232, 237)");
    expect(getComputedStyle(darkSurface).color).toBe("rgb(232, 232, 237)");
    expect(darkInk.map((element) => getComputedStyle(element).color)).toEqual(authorColors);
    expect(getComputedStyle(backdrop).backgroundColor).toBe("rgb(254, 243, 199)");

    syncEpubDarkModeColors(document, light);
    expect(backdrop.style.color).toBe("");
    expect(getComputedStyle(section).color).toBe("rgb(31, 41, 55)");
    expect(darkInk.map((element) => getComputedStyle(element).color)).toEqual(authorColors);
  });

  it("clears zebra-striped table and aside backgrounds and restores their styles", () => {
    document.head.innerHTML = `
      <style>
        table, tr:nth-child(odd), aside { background-color: white }
        tr:nth-child(even) { background-color: #eeeeee }
        td, aside p { color: black }
      </style>
    `;
    document.body.innerHTML = `
      <table><tbody>
        <tr><td>Odd</td></tr>
        <tr><td>Even</td></tr>
      </tbody></table>
      <aside style="background-color: #f4f4f4 !important"><p>Aside</p></aside>
    `;
    const surfaces = Array.from(document.querySelectorAll<HTMLElement>("table, tr, aside"));
    const ink = Array.from(document.querySelectorAll<HTMLElement>("td, aside p"));
    const savedSurfaceColors = surfaces.map((element) => getComputedStyle(element).backgroundColor);
    const aside = document.querySelector("aside");
    assert(aside);

    syncEpubDarkModeColors(document, dark);
    expect(surfaces.map((element) => element.style.backgroundColor)).toEqual(
      Array(surfaces.length).fill("transparent"),
    );
    expect(ink.map((element) => getComputedStyle(element).color)).toEqual(
      Array(ink.length).fill("rgb(232, 232, 237)"),
    );

    syncEpubDarkModeColors(document, light);
    expect(surfaces.map((element) => getComputedStyle(element).backgroundColor)).toEqual(
      savedSurfaceColors,
    );
    expect(aside.style.getPropertyPriority("background-color")).toBe("important");
    expect(ink.map((element) => getComputedStyle(element).color)).toEqual(
      Array(ink.length).fill("rgb(0, 0, 0)"),
    );
  });

  it("brightens strong and legacy font text and restores inline or presentational color", () => {
    // jsdom does not map the legacy color attribute to a presentational hint.
    document.head.innerHTML = '<style>font[color="#000"] { color: #000 }</style>';
    document.body.innerHTML = `
      <p><strong style="color: #000">Strong</strong> <font color="#000">Legacy</font></p>
    `;
    const strong = document.querySelector("strong");
    const font = document.querySelector("font");
    assert(strong && font);

    syncEpubDarkModeColors(document, dark);
    expect(getComputedStyle(strong).color).toBe("rgb(232, 232, 237)");
    expect(getComputedStyle(font).color).toBe("rgb(232, 232, 237)");

    syncEpubDarkModeColors(document, light);
    expect(getComputedStyle(strong).color).toBe("rgb(0, 0, 0)");
    expect(font.style.color).toBe("");
    expect(font.getAttribute("color")).toBe("#000");
    expect(getComputedStyle(font).color).toBe("rgb(0, 0, 0)");
  });
});
