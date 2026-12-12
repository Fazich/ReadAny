import { createVectorModelStore } from "./vector-model-store-shared";

export { createVectorModelStore } from "./vector-model-store-shared";
export type {
  BuiltinModelStatus,
  BuiltinModelState,
  VectorModelState,
} from "./vector-model-store-shared";

export const useVectorModelStore = createVectorModelStore();
