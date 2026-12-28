# System prompt templates

All model-facing instruction texts are standalone Markdown files, not inline
TypeScript strings. The AKS engine owns canonical roles, castes, boundaries and
role prompts; this BB plugin owns its mode wrapper, tool instructions, helpers
and workflow templates, and consumes the engine contract through `vendor/`.

## Ownership: AKS engine vs BB plugin

| Area | Owner | Location |
|---|---|---|
| Roles, castes (`elite`, `management`, `workers`), boundaries, tool sets, role prompts, shared `common/*` and `workflows/worker-start` fragments | AKS engine | AKS repo `src/aks/modules/assistants/catalog.json` + `src/aks/modules/assistants/prompts/{common,roles,workflows}/` |
| Consumed engine contract | BB plugin (generated) | `vendor/assistants.json` (roles, `castes`, tools, flags, rendered `mode`/`handoff`), `vendor/aks-core.json` (file contents incl. `src/aks/modules/assistants/prompts/**`) |
| `core/memory`, `mode/off`, `prompts/tools/*`, `prompts/helpers/*`, `workflows/project-context` | BB plugin | `prompts/` in this repo |
| Tool schema `description` fields | BB plugin | `server.ts` alongside Zod input schemas |
| Role policy and tool sets | BB plugin consumer | `lib/role-policy.ts` from `vendor/assistants.json` |

Canonical role prompt lookup for agents and people: `aks assistants list`,
`aks assistants prompt [role]` (default `orchestrator`); the same through BB:
`bb aks assistants list`, `bb aks assistants prompt [role]`. In production BB
threads the role instruction comes from the delivery (`definition.mode` in
`vendor/assistants.json`), selected by `lib/prompts.ts`/`lib/role-policy.ts`.
`PROMPT_TEMPLATES` explicitly lists `role/architect` for the template contract,
while every role prompt in production goes through delivery.

## Layout

Plugin-local files (checked in and edited here):

- `prompts/common/memory.md` — core memory block (`core/memory`).
- `prompts/roles/off.md` — `off` mode instructions (`mode/off`).
- `prompts/helpers/` — skill AI-editor prompts: `skill-ai.md`,
  `skill-description.md`, `skill-body.md`, `skill-full.md`, `skill-draft.md`.
- `prompts/tools/` — per-tool instruction strings: `recall.md`, `remember.md`,
  `history.md`, `skills.md`, `tdd.md`, `verify.md`, `project.md`,
  `strategy.md`, `tracker.md`.
- `prompts/workflows/project-context.md` — dynamic project context template.

Engine-owned templates (no local copies; resolved from `vendor/aks-core.json`
first by `renderPrompt`): `common/strategy.md`, `common/delegation.md`,
`common/supervision.md`, `common/worker.md`, `roles/strategist.md`,
`roles/orchestrator.md`, `roles/planner.md`, `roles/architect.md`,
`roles/test-writer.md`, `roles/implementer.md`, `roles/verifier.md`,
`roles/researcher.md`, `workflows/worker-start.md`.

## Registry and loading

1. `lib/prompt-templates.ts` holds the explicit `PROMPT_TEMPLATES` registry
   (20 ids across `common`, `core`, `helper`, `mode`, `role`, `tool`,
   `workflow`). Each entry declares a literal relative `.md` path under
   `prompts/`, its `params`, and optional `sections` / `blocks`.
2. `renderPrompt(id, params, options)` loads the template synchronously:
   - for any file present in `vendor/aks-core.json` under
     `src/aks/modules/assistants/prompts/<file>`, the vendored engine file wins
     (single source of truth for roles and shared fragments);
   - otherwise it reads the local `prompts/<file>` (two candidate roots:
     `../prompts/` and `./prompts/`, with an in-memory cache);
   - it validates paths (no absolute paths, `..`, backslashes or URLs),
     section/block markers, exact 1:1 match between declared `params` and
     `{{placeholders}}`, and interpolates in a single pass (no double
     interpolation, no `eval`). Marker comments are stripped from output.
3. `lib/prompts.ts` connects policy (`lib/role-policy.ts`, driven by
   `vendor/assistants.json`) and instruction block markers
   (`lib/instruction-blocks.ts`) to `renderPrompt()`. `server.ts` passes
   structured data and never inspects prompt text to authorize tool calls.

### Template syntax

- Placeholders: `{{name}}` (`[a-zA-Z0-9_]+`); every placeholder must be listed
  in `params` in `lib/prompt-templates.ts` and every declared param must be
  used.
- Sections (for multi-part files, selected with `options.section`):
  ```markdown
  <!-- prompt:section:mode:start -->
  ...
  <!-- prompt:section:mode:end -->
  ```
- Optional blocks (stripped unless named in `options.include`):
  ```markdown
  <!-- prompt:block:gates:start -->
  ...
  <!-- prompt:block:gates:end -->
  ```

## Where to edit

### AKS engine prompt (roles, castes, shared fragments)

1. Edit the Markdown in the AKS repo under
   `src/aks/modules/assistants/prompts/<group>/<file>.md` (or
   `catalog.json` for roles/castes/tools). Do not edit `vendor/` files by hand.
2. Run the AKS checks for the assistants module (`npm test` in the AKS repo).
3. Commit the AKS change, then in `bb-plugin-aks` regenerate the contract:
   ```sh
   npm run vendor:core -- /path/to/aks
   ```
   This updates both `vendor/aks-core.json` and `vendor/assistants.json`.
4. If model-facing text changed intentionally, update snapshots:
   ```sh
   npx vitest run tests/prompt-snapshots.test.ts -u
   npx vitest run tests/plugin.test.ts -u
   ```
5. Run prompt checks, full suite and typecheck:
   ```sh
   npx vitest run tests/prompt-templates.test.ts tests/prompt-snapshots.test.ts tests/role-policy.test.ts
   npm test
   npm run typecheck
   ```
6. Rebuild and reload the plugin in BB:
   ```sh
   bb plugin build "$PWD" && bb plugin reload aks
   ```

### BB-local prompt (off, tools, helpers, project context)

1. Edit the Markdown under `prompts/` (keep existing placeholders and
   `<!-- prompt:... -->` markers intact unless the code contract changes).
2. Run prompt checks and, for intentional text changes, update snapshots:
   ```sh
   npx vitest run tests/prompt-templates.test.ts tests/prompt-snapshots.test.ts tests/role-policy.test.ts
   npx vitest run tests/prompt-snapshots.test.ts -u   # only if text changed on purpose
   npm run typecheck
   ```
3. Rebuild and reload: `bb plugin build "$PWD" && bb plugin reload aks`.

## Adding a new prompt template

1. Choose the owner:
   - AKS role behavior/fragments: add the file in the AKS repo under
     `src/aks/modules/assistants/prompts/`, add/update the role in
     `catalog.json` if needed, commit, then re-vendor (`npm run vendor:core -- <aks>`);
   - plugin-local template (helper, tool instruction, workflow): create the
     `.md` file under the appropriate `prompts/<group>/` directory here.
2. Register its ID, literal relative path, `params`, and optional `sections` /
   `blocks` in `PROMPT_TEMPLATES` in `lib/prompt-templates.ts`.
3. Add an assembly helper in `lib/prompts.ts` and call it from `server.ts`
   with structured data.
4. Add unit tests in `tests/prompt-templates.test.ts` /
   `tests/role-policy.test.ts`; add snapshot coverage in
   `tests/prompt-snapshots.test.ts` (or `tests/plugin.test.ts` if it reaches
   model instructions/tool registrations).
5. Run the full suite:
   `npm test && npm run typecheck && bb plugin doctor "$PWD"`.

## Roles and castes

The AKS catalog groups roles into castes (canonical source: `catalog.json`,
`vendor/assistants.json`):

- `elite`: `strategist` (only permitted write is the project root `STRATEGY.md`).
- `management`: `orchestrator` (delegates, accepts verified results),
  `planner` (plans, does not implement), `architect` (architecture within
  strategy, does not implement).
- `workers`: `test-writer` (RED), `implementer` (GREEN, cannot accept own
  work), `verifier` (independent check, no implementation changes),
  `researcher` (read-only fact gathering).

The strategist prompt (vendored `roles/strategist.md`) contains the five-section
template for `STRATEGY.md`; this is the strategist's only permitted edit. The
shared hierarchy (vendored `common/strategy.md`) is interpolated into the
strategist and orchestrator modes, the worker mode and the initial worker
message. Delegation and supervision fragments belong only to the orchestrator.
These are instructions for the model; the plugin does not enforce a filesystem
allowlist. Ordinary `off` threads keep their existing behavior.
