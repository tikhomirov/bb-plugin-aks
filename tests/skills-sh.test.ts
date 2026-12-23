import { describe, expect, it } from "vitest";
import { parseSkillsShSearchOutput, skillsShSearchUrl } from "../lib/skills-sh";

describe("skills.sh search parsing", () => {
  it("parses skills.sh CLI output into structured items with install commands", () => {
    const output = [
      "Install with npx skills add <owner/repo@skill>",
      "",
      "mattpocock/skills@code-review 1M installs",
      "└ https://skills.sh/mattpocock/skills/code-review",
      "",
      "obra/superpowers@requesting-code-review 319.9K installs",
      "└ https://skills.sh/obra/superpowers/requesting-code-review",
    ].join("\n");
    expect(parseSkillsShSearchOutput(output)).toEqual([
      {
        package: "mattpocock/skills@code-review",
        name: "code-review",
        repository: "mattpocock/skills",
        installs: "1M",
        url: "https://skills.sh/mattpocock/skills/code-review",
        installCommand: "npx skills add mattpocock/skills@code-review",
      },
      {
        package: "obra/superpowers@requesting-code-review",
        name: "requesting-code-review",
        repository: "obra/superpowers",
        installs: "319.9K",
        url: "https://skills.sh/obra/superpowers/requesting-code-review",
        installCommand: "npx skills add obra/superpowers@requesting-code-review",
      },
    ]);
  });

  it("handles ANSI codes, truncated output and missing URLs", () => {
    const output = [
      "\u001b[32mInstall with npx skills add <owner/repo@skill>\u001b[0m",
      "acme/skills@lint-fix 12.3K installs",
      "acme/skills@format-code 900 installs",
      "└ https://skills.sh/acme/skills/format-code",
      "acme/skills@lint-fix 12.3K installs",
    ].join("\r\n");
    expect(parseSkillsShSearchOutput(output)).toEqual([
      {
        package: "acme/skills@lint-fix",
        name: "lint-fix",
        repository: "acme/skills",
        installs: "12.3K",
        url: "https://skills.sh/acme/skills/lint-fix",
        installCommand: "npx skills add acme/skills@lint-fix",
      },
      {
        package: "acme/skills@format-code",
        name: "format-code",
        repository: "acme/skills",
        installs: "900",
        url: "https://skills.sh/acme/skills/format-code",
        installCommand: "npx skills add acme/skills@format-code",
      },
    ]);
  });

  it("returns no items for empty or no-result output and builds the site search URL", () => {
    expect(parseSkillsShSearchOutput("No skills found")).toEqual([]);
    expect(parseSkillsShSearchOutput("")).toEqual([]);
    expect(skillsShSearchUrl("code review")).toBe("https://skills.sh/?q=code%20review");
  });
});
