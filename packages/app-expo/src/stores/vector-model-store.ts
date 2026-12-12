import { createVectorModelStore } from "@readany/core/stores/vector-model-store";
import { withPersist } from "./persist";

export type {
  BuiltinModelStatus,
  BuiltinModelState,
  VectorModelState,
} from "@readany/core/stores/vector-model-store";

export const useVectorModelStore = createVectorModelStore({
  withPersist,
  defaults: { vectorModelMode: "remote", selectedBuiltinModelId: null },
});
