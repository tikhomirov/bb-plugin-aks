# PROGRESS — рефакторинг системы промптов

## 2026-12-28

### Этап 3: Markdown-шаблоны `prompts/**/*.md` — done

- Созданы 23 файла шаблонов в `prompts/`:
  - `common/`: `memory.md`, `delegation.md`, `supervision.md`, `worker.md`;
  - `roles/`: `off.md`, `strategist.md`, `orchestrator.md`, `planner.md`,
    `test-writer.md`, `implementer.md`, `verifier.md`, `researcher.md`
    (у каждой worker-роли секции `mode` и `spawn` в одном файле);
  - `helpers/`: `skill-ai.md`, `skill-description.md`, `skill-body.md`,
    `skill-full.md`;
  - `workflows/`: `worker-start.md`, `project-context.md`;
  - `tools/`: `recall.md`, `remember.md`, `history.md`, `skills.md`, `tdd.md`,
    `verify.md`, `project.md`, `strategy.md`, `tracker.md`.
- Имя блока `readOnly` приведено к kebab-case `read-only` (по контракту
  регулярки загрузчика `[a-z0-9-]+`).
- Тест в `tests/prompt-templates.test.ts` проверяет наличие на диске и
  валидный рендер каждого из 23 зарегистрированных шаблонов.

### Этап 2: загрузчик и реестр шаблонов — done

- `lib/prompt-templates.ts`: явный реестр `PROMPT_TEMPLATES` (23 id: common,
  core, mode, role, helper, workflow, tool) с литеральными путями `prompts/`,
  декларацией параметров и опциональных секций/блоков; `renderPrompt(id,
  params, options)` — синхронная загрузка с кэшем, проверками (неизвестный id,
  отсутствие файла, лишние/пропущенные/не-строковые параметры, дрейф
  плейсхолдеров, дубликаты секций/блоков), без eval и двойной подстановки
  значений; `PromptTemplateError` — отдельный тип ошибки.
- `tests/prompt-templates.test.ts`: 8 тестов на контракт реестра и загрузчика
  (реестр, отсутствие файла, подстановка, пустые/пропущенные/лишние
  параметры, дрейф плейсхолдеров, секции, блоки, детерминизм).
- Тест нашёл баг: при включённом блоке маркеры комментариев оставались в
  выводе — исправлено (маркеры вырезаются всегда).

Проверено: typecheck зелёный; baseline-снимки не затронуты (этап 3 впереди).

## 2026-12-28

### Этап 1: baseline snapshot-тесты — done

Зафиксированы снимки ДО рефакторинга. Любой последующий расхождение снимка =
изменение текста инструкций для модели.

- `tests/prompt-snapshots.test.ts` + `tests/__snapshots__/prompt-snapshots.test.ts.snap`
  - core:v1 (AKS_CORE_INSTRUCTIONS);
  - все 8 режимов/ролей: off, strategist, orchestrator + 5 worker-ролей
    (с taskId и без) через `instructionsForState`;
  - ID инструкционных блоков (mode:off:v1, mode:strategist:v2,
    mode:orchestrator:v2, mode:worker:<role>:v1).
- `tests/plugin.test.ts` (describe «system prompt snapshots via the harness»)
  + `tests/__snapshots__/plugin.test.ts.snap`
  - тексты инструкций всех инструментов (`TOOL_INSTRUCTIONS`) через
    регистрации агент-тулов;
  - полный worker spawn prompt (блок 15 строк + duties + DoR/TDD/гейты)
    через `threads.spawn`;
  - AI-helper промпты `buildSkillAiPrompt` для всех 3 target
    (description/body/skill) через `skills_ai_update`;
  - динамический контекст проекта (`projectContribution`) через
    `instructionProvider`.

Проверено: повторный прогон снимки не переписывает (детерминизм).
Базовый suite: 179 тестов зелёный до изменений.
