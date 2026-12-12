import { expect, it } from "vitest";
import { createVectorModelStore } from "./vector-model-store-shared";

it("resets interrupted downloads and clears stale errors during rehydration", () => {
  const store = createVectorModelStore({
    withPersist: (_key, creator, _reset, migrate) => (set, get, api) => {
      const persisted = {
        ...creator(set, get, api),
        builtinModelStates: {
          interrupted: { status: "downloading", progress: 42 },
          ready: { status: "ready", error: "stale" },
        },
      };
      return migrate ? migrate(persisted) : persisted;
    },
  });

  const states = store.getState().builtinModelStates;
  expect(states.interrupted).toEqual({ status: "idle" });
  expect(states.ready.status).toBe("ready");
  expect(states.ready.error).toBeUndefined();
});
