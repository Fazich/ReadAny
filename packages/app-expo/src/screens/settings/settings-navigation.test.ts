import { describe, expect, it } from "vitest";
import { settingsCategory, settingsCategoryAction } from "./settings-navigation";

describe("设置分类导航", () => {
  it("生词提示可替换设置分类，全屏词表不属于设置尾栈", () => {
    const tabs = { name: "Tabs", key: "tabs" };
    const settings = { name: "WordWiseSettings" };
    expect(settingsCategory("WordWiseSettings")).toBe("WordWiseSettings");
    expect(
      settingsCategoryAction(
        { index: 1, routes: [tabs, { name: "TranslationSettings" }] },
        "WordWiseSettings",
      )?.payload.routes,
    ).toEqual([tabs, settings]);
    expect(settingsCategory("WordWiseVocabulary")).toBeUndefined();
    const routes = [tabs, settings, { name: "WordWiseVocabulary" }];
    expect(settingsCategoryAction({ index: 2, routes }, "FontSettings")?.payload.routes).toEqual([
      ...routes,
      { name: "FontSettings" },
    ]);
    expect(settingsCategoryAction({ index: 1, routes }, "FontSettings")?.payload.routes).toEqual([
      tabs,
      { name: "FontSettings" },
    ]);
  });

  it("切换分类不累积设置历史，并保留书籍入口和key", () => {
    const tabs = { name: "Tabs", key: "tabs" };
    const book = { name: "BookChat", key: "book-chat", params: { bookId: "book-1" } };
    const action = settingsCategoryAction(
      {
        index: 3,
        routes: [
          tabs,
          book,
          { name: "AISettings", key: "ai" },
          { name: "SyncSettings", key: "sync" },
        ],
      },
      "AppearanceSettings",
    );
    expect(action).toEqual({
      type: "RESET",
      payload: { index: 2, routes: [tabs, book, { name: "AppearanceSettings" }] },
    });
    expect(action?.payload.routes[1]).toBe(book);
  });

  it("反馈详情归反馈分类，切换其它分类会移除整个设置尾栈", () => {
    expect(settingsCategory("FeedbackDetail")).toBe("Feedback");
    expect(settingsCategory("Reader")).toBeUndefined();
    const state = {
      index: 2,
      routes: [
        { name: "Tabs", key: "tabs" },
        { name: "Feedback", key: "feedback" },
        { name: "FeedbackDetail", key: "detail", params: { issueNumber: 1 } },
      ],
    };
    expect(settingsCategoryAction(state, "Feedback")?.payload.routes).toEqual(
      state.routes.slice(0, 2),
    );
    expect(
      settingsCategoryAction(state, "FontSettings")?.payload.routes.map((route) => route.name),
    ).toEqual(["Tabs", "FontSettings"]);
  });

  it("当前分类不重开，也不恢复index后的旧页面", () => {
    expect(
      settingsCategoryAction({ index: 0, routes: [{ name: "AISettings" }] }, "AISettings"),
    ).toBeUndefined();
    expect(
      settingsCategoryAction(
        {
          index: 0,
          routes: [
            { name: "Tabs", key: "tabs" },
            { name: "Reader", key: "stale" },
          ],
        },
        "AISettings",
      )?.payload.routes,
    ).toEqual([{ name: "Tabs", key: "tabs" }, { name: "AISettings" }]);
  });
});
