import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const knowledgeRequest = z.object({
  operation: z.enum([
    "module_catalog", "modules", "status", "dashboard", "remember", "recall", "get", "forget", "memory_update", "memory_delete", "history",
    "tdd_status", "task_done", "task_start", "task_set_dor", "task_record_test", "task_run",
    "task_repair", "task_verify", "task_coverage", "task_mutation", "task_check", "task_unblock",
    "task_reopen", "task_report", "task_get", "task_list", "task_assign", "retro",
    "project_status", "project_bind", "project_rebind", "project_resolve", "project_reconcile",
    "skills_categories", "skills_list", "skills_search", "skills_get", "skills_draft", "skills_sync", "skills_transition", "skills_router_status", "skills_router_update",
    "project_skills_list", "project_skill_get", "project_skill_draft", "project_skill_transition",
    "project_skills_sync", "project_adopt", "graph", "semantic_status", "semantic_update", "semantic_reindex",
    "strategy_create", "strategy_list", "strategy_get", "strategy_file_write", "plan_create", "plan_list", "plan_get",
    "cycle_budget_set", "cycle_start", "cycle_close", "cycle_list", "cycle_get", "cycle_status",
    "decision_create", "decision_list", "decision_resolve", "decision_reopen",
    "tracker_status", "tracker_conflicts", "tracker_sync", "tracker_resolve",
    "tracker_bind", "tracker_account_add", "tracker_test", "tracker_cloud_read", "tracker_sync_worker",
    "numbering_get", "numbering_set",
  ]),
  input: z.record(z.string(), z.unknown()).optional(),
  serverId: z.string().min(1).max(512).optional(),
  externalProjectId: z.string().min(1).max(512).optional(),
  projectName: z.string().min(1).max(512).optional(),
  aksProjectId: z.string().max(512).optional(),
  threadId: z.string().max(512).optional(),
  taskId: z.string().max(512).optional(),
  agentId: z.string().max(512).optional(),
  role: z.string().max(64).optional(),
  path: z.string().max(4096).optional(),
  workspacePath: z.string().max(4096).optional(),
  remote: z.string().max(2048).optional(),
  code: z.string().max(64).optional(),
  domains: z.array(z.string().max(120)).optional(),
}).strict();

const home = z.string().min(1).max(4096).optional();

export const hostContract = defineRpcContract({
  prepare: {
    input: z.object({ home }).strict(),
    output: z.object({
      apiVersion: z.number().int().positive(),
      nodeVersion: z.string(),
    }).strict(),
  },
  knowledge: {
    input: z.object({
      home,
      request: knowledgeRequest,
    }).strict(),
    output: z.object({ result: z.unknown() }).strict(),
  },
});
