import { describe, it, expect } from "vitest";
import { activate, findConflicts } from "../lib/activation";

describe("single memory owner", () => {
  it("recognizes exact memory identities, not arbitrary names", () => {
    expect(findConflicts([
      { id: "memory", enabled: true },
      { id: "bb--memory", enabled: false },
      { id: "memory-profiler", enabled: true },
      { id: "custom-memory", enabled: true },
      { id: "aks", enabled: true },
    ], "aks", ["custom-memory"])).toEqual(["memory", "custom-memory"]);
  });
  it("prepares working AKS before disabling old memory and verifies the result", async () => {
    const calls: string[] = [];
    let enabled = true;
    await activate({
      prepare: async () => { calls.push("prepare"); },
      list: async () => [{ id: "memory", enabled }],
      disable: async (id) => { calls.push(id); enabled = false; },
      record: async (ids) => { calls.push(`record:${ids.join()}`); },
    }, "aks", []);
    expect(calls).toEqual(["prepare", "record:memory", "memory"]);
  });
  it("does not disable anything if runtime installation fails", async () => {
    let disabled = false;
    await expect(activate({
      prepare: async () => { throw Error("offline"); },
      list: async () => [{ id: "memory", enabled: true }],
      disable: async () => { disabled = true; },
      record: async () => {},
    }, "aks", [])).rejects.toThrow("offline");
    expect(disabled).toBe(false);
  });
  it("fails closed if a conflicting plugin remains enabled", async () => {
    await expect(activate({
      prepare: async () => {},
      list: async () => [{ id: "memory", enabled: true }],
      disable: async () => {},
      record: async () => {},
    }, "aks", [])).rejects.toThrow("memory");
  });
  it("repeated activation leaves already disabled plugins alone", async () => {
    let calls = 0;
    const ports = {
      prepare: async () => {},
      list: async () => [{ id: "memory", enabled: false }],
      disable: async () => { calls++; },
      record: async () => {},
    };
    await activate(ports, "aks", []);
    await activate(ports, "aks", []);
    expect(calls).toBe(0);
  });
});
