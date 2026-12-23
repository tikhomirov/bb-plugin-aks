export type SkillsShSearchItem = {
  package: string;
  name: string;
  repository: string;
  installs: string;
  url: string;
  installCommand: string;
};

const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export function skillsShSearchUrl(query: string): string {
  return `https://skills.sh/?q=${encodeURIComponent(query.trim())}`;
}

function trimTrailingPunctuation(value: string): string {
  return value.replace(/[),.;]+$/u, "");
}

function packageParts(rawPackage: string): { package: string; repository: string; name: string } | null {
  const pkg = rawPackage.trim();
  const at = pkg.lastIndexOf("@");
  if (at <= 0 || at === pkg.length - 1) return null;
  const repository = pkg.slice(0, at).trim();
  const name = pkg.slice(at + 1).trim();
  if (!repository.includes("/") || !name || /\s/.test(pkg)) return null;
  return { package: pkg, repository, name };
}

/**
 * Parses the text output of `skills find <query>` from the skills.sh CLI.
 * The bundled AKS core truncates the output, so the last item may be partial
 * and any missing URL falls back to the deterministic skills.sh path.
 */
export function parseSkillsShSearchOutput(output: string): SkillsShSearchItem[] {
  const clean = output.replace(ANSI_PATTERN, "").replace(/\r\n?/g, "\n");
  const lines = clean.split("\n").map((line) => line.trim());
  const items = new Map<string, SkillsShSearchItem>();
  let current: SkillsShSearchItem | null = null;

  const remember = (rawPackage: string, installsRaw: string): SkillsShSearchItem | null => {
    const parts = packageParts(rawPackage);
    if (!parts) return null;
    const installs = installsRaw.replace(/\s+installs?\s*$/i, "").trim();
    const existing = items.get(parts.package);
    if (existing) {
      if (installs && !existing.installs) existing.installs = installs;
      return existing;
    }
    const item: SkillsShSearchItem = {
      package: parts.package,
      name: parts.name,
      repository: parts.repository,
      installs,
      url: `https://skills.sh/${parts.repository}/${parts.name}`,
      installCommand: `npx skills add ${parts.package}`,
    };
    items.set(parts.package, item);
    return item;
  };

  for (const line of lines) {
    if (!line) continue;
    if (/^Install with\s+npx skills add\b/i.test(line)) continue;
    const urlMatch = line.match(/https?:\/\/skills\.sh\/\S+/i);
    const url = urlMatch ? trimTrailingPunctuation(urlMatch[0]) : null;
    const resultMatch = line.match(/^(\S+@\S+)\s+(.+?)\s+installs?\s*$/i)
      ?? line.match(/(\S+@\S+)\s+([\d.,]+\s*[KMB]?\s+installs?)/i);
    if (resultMatch) {
      const item = remember(resultMatch[1] ?? "", resultMatch[2] ?? "");
      if (item) {
        if (url) item.url = url;
        current = item;
        continue;
      }
    }
    if (url && current) current.url = url;
  }
  return [...items.values()];
}
