// Compatibility module for the canonical thread/task context resolver.
// Policy lives in role-policy.ts; prompt assembly lives in prompts.ts.
export {
  WORKER_ROLES,
  isWorkerRole,
  normalizeModeRole,
  parseThreadMetadata,
  policyForState,
  resolveCanonicalTaskId,
  toolsForState,
  modeInstructionBlockId,
  type AksMode,
  type ThreadModeState,
  type WorkerRole,
} from "./role-policy";
export {
  instructionsForState,
  coreInstructionBlock,
  modeInstructionBlock,
} from "./prompts";
