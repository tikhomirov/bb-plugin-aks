// Compatibility module for the canonical thread/task context resolver.
// The implementation lives in role-policy.ts next to the role table.
export {
  WORKER_ROLES,
  isWorkerRole,
  normalizeModeRole,
  parseThreadMetadata,
  policyForState,
  resolveCanonicalTaskId,
  toolsForState,
  instructionsForState,
  coreInstructionBlock,
  modeInstructionBlock,
  modeInstructionBlockId,
  type AksMode,
  type ThreadModeState,
  type WorkerRole,
} from "./role-policy";
