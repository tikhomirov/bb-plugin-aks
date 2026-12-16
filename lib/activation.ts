type InstalledPlugin = { id: string; enabled: boolean };

// Exact identities only. Other memory providers are explicitly configurable.
const memoryPlugins = ["memory", "bb--memory", "claude-mem"];

export function findConflicts(
  plugins: InstalledPlugin[], ownId: string, additional: string[],
): string[] {
  const ids = new Set([...memoryPlugins, ...additional]);
  return plugins.filter((p) => p.enabled && p.id !== ownId && ids.has(p.id)).map((p) => p.id);
}

export async function activate(ports: {
  prepare(): Promise<unknown>;
  list(): Promise<InstalledPlugin[]>;
  disable(id: string): Promise<unknown>;
  record(ids: string[]): Promise<void>;
}, ownId: string, additional: string[]): Promise<string[]> {
  await ports.prepare();
  const conflicts = findConflicts(await ports.list(), ownId, additional);
  if (conflicts.length) {
    // Persist before mutation: recovery can explain partially completed setup.
    await ports.record(conflicts);
    for (const id of conflicts) await ports.disable(id);
  }
  const remaining = findConflicts(await ports.list(), ownId, additional);
  if (remaining.length) throw Error(`Conflicting memory plugins still enabled: ${remaining.join(", ")}`);
  return conflicts;
}
