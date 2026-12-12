import { createVectorModelStore } from "@readany/core/stores/vector-model-store-shared";
import { withPersist } from "./persist";

export type {
  BuiltinModelStatus,
  BuiltinModelState,
  VectorModelState,
} from "@readany/core/stores/vector-model-store-shared";

export const useVectorModelStore = createVectorModelStore({
  withPersist,
  defaults: { vectorModelMode: "remote", selectedBuiltinModelId: null },
});
