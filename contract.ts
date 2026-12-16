import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const knowledgeRequest = z.object({
  operation: z.enum([
    "status", "dashboard", "remember", "recall", "get", "forget", "history",
    "tdd_status", "task_done", "task_record_test", "task_repair", "task_verify", "task_coverage", "task_mutation",
    "skills_list", "skills_search", "skills_get", "skills_draft", "skills_sync", "skills_transition",
  ]),
  input: z.record(z.string(), z.unknown()).optional(),
  serverId: z.string().min(1).max(512).optional(),
  externalProjectId: z.string().min(1).max(512).optional(),
  projectName: z.string().min(1).max(512).optional(),
  aksProjectId: z.string().max(512).optional(),
  threadId: z.string().max(512).optional(),
  taskId: z.string().max(512).optional(),
  agentId: z.string().max(512).optional(),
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
