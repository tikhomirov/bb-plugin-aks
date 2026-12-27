# System prompt templates

All model-facing instruction texts live as standalone Markdown files under `prompts/` rather than inline TypeScript strings.

## Layout

- `prompts/common/` — shared building blocks (`memory.md`, `strategy.md`, `delegation.md`, `supervision.md`, `worker.md`).
- `prompts/roles/` — mode instructions (`off.md`, `strategist.md`, `orchestrator.md`) and worker role duties (`planner.md`, `test-writer.md`, `implementer.md`, `verifier.md`, `researcher.md`). Worker role files contain two sections (`mode` and `spawn`) in one file so mode instructions and spawn instructions stay aligned.
- `prompts/helpers/` — skill AI-editor templates (`skill-ai.md`, `skill-description.md`, `skill-body.md`, `skill-full.md`).
- `prompts/workflows/` — dynamic workflow templates (`worker-start.md`, `project-context.md`).
- `prompts/tools/` — tool-level `instructions:` strings (`recall.md`, `remember.md`, `history.md`, `skills.md`, `tdd.md`, `verify.md`, `project.md`, `strategy.md`, `tracker.md`).

Tool schema `description` fields remain in `server.ts` alongside their Zod input schemas. Role tool sets, `readOnlyCode` / `readOnlyMemory` flags, and permission modes remain in `lib/role-policy.ts` (no `node:fs` imports, so the frontend bundle `app.tsx` stays browser-safe).

## Strategy and responsibility

The [Astra prompt](roles/strategist.md) contains the five-section template for the project root `STRATEGY.md`. This is the strategist's only permitted edit. The role ends with a directive to the planner. Delegation and supervision fragments belong only to the orchestrator. These are instructions for the model. The plugin does not enforce a filesystem allowlist.

The [shared hierarchy](common/strategy.md) is interpolated into the strategist and orchestrator modes, the worker mode and the initial worker message. It stays independent of the optional memory block and contains no module-specific tool names, so module filtering cannot remove the rules. Ordinary `off` threads keep their existing behavior.

## How templates are loaded and assembled

1. `lib/prompt-templates.ts` holds the explicit `PROMPT_TEMPLATES` registry mapping each template ID to a literal relative `.md` path under `prompts/`, its declared `params`, and any declared `sections` or `blocks`.
2. `renderPrompt(id, params, options)` loads the template synchronously (with in-memory caching for production roots), validates the section and optional block markers, ensures placeholders and `params` match 1-to-1, and interpolates `{{param}}` in a single pass (no double interpolation, no `eval`).
3. `lib/prompts.ts` connects policy (`lib/role-policy.ts`) and instruction block markers (`lib/instruction-blocks.ts`) to `renderPrompt()`. `server.ts` passes structured data and never inspects prompt text to authorize tool calls.

### Template syntax

- Placeholders: `{{name}}` (`[a-zA-Z0-9_]+`), every placeholder must be listed in `params` in `lib/prompt-templates.ts`.
- Sections (for multi-part files):
  ```markdown
  <!-- prompt:section:mode:start -->
  ...
  <!-- prompt:section:mode:end -->
  ```
- Optional blocks (toggled via `options.include`):
  ```markdown
  <!-- prompt:block:gates:start -->
  ...
  <!-- prompt:block:gates:end -->
  ```

## Editing an existing prompt

1. Edit the Markdown file under `prompts/` (keep existing `{{...}}` placeholders and `<!-- prompt:... -->` markers intact unless updating the code contract).
2. Run checks and update intentional snapshots if text was changed on purpose:
   ```sh
   npx vitest run tests/prompt-templates.test.ts tests/prompt-snapshots.test.ts tests/role-policy.test.ts
   npm run typecheck
   ```
3. Rebuild and reload the plugin when testing inside BB:
   ```sh
   bb plugin build "$PWD" && bb plugin reload aks
   ```

## Adding a new prompt template

1. Create the `.md` file in the appropriate `prompts/<group>/` directory.
2. Register its ID, literal relative path, `params`, and optional `sections` / `blocks` in `PROMPT_TEMPLATES` in `lib/prompt-templates.ts`.
3. Add an assembly helper in `lib/prompts.ts` and call it from `server.ts` with structured data.
4. Add unit tests in `tests/prompt-templates.test.ts` / `tests/role-policy.test.ts` and snapshot coverage if the prompt reaches the model.
5. Run the full suite (`npm test && npm run typecheck && bb plugin doctor "$PWD"`).
