# PROGRESS — рефакторинг системы промптов

## 2026-12-28

### Этап 7: финальный regression, reload и PR — done

- `npm test`: 12 тестовых файлов, 203/203 passed (включая 20 byte-identical снимков).
- `npm run typecheck`: зелёный (`tsc --noEmit`).
- `bb plugin build "$PWD" && bb plugin reload aks`: чистая сборка и reload успешны.
- Ветка `refactor/prompts-markdown` готова к push и открытию PR в `main`.

### Этап 6: документация — done

- `prompts/README.md`: раскладка `prompts/`, синтаксис `{{param}}` и маркеров
  `<!-- prompt:section/block -->`, порядок редактирования, добавления и
  проверки шаблонов, связь `lib/role-policy.ts` / `lib/prompts.ts` / `server.ts`.
- Ссылка на руководство добавлена в `README.md` и `README.ru.md`
  (раздел после обзора, рядом со ссылкой на протокол агента).

### Этап 5: упаковка и чистая сборка — done

- `npm pack --dry-run`: в tarball входят все 23 файла `prompts/**/*.md` и
  `skills/`; `dist/` собирается при установке (`bb plugin build`).
- Чистая сборка в checkout (`rm -rf dist && bb plugin build "$PWD"`) прошла;
  `dist/app.js` не содержит `node:fs`/`readFileSync`/`prompt-templates` —
  фронтенд-бандл чист, `lib/role-policy.ts` больше не тянет `node:fs`.
- `bb plugin reload aks` прошёл, плагин запущен.
- `npm run vendor:core -- /home/alex/Projects/aks`: runtime не изменился,
  обновился только sha источника в `vendor/aks-core.json` — откатил
  метаданные, чтобы не тащить unrelated vendor-обновление в PR.
- Изоляционная установка вне checkout: распакован tarball в
  `/tmp/opencode/pkg-check/package`, `npm install --omit=dev`, затем
  `bb plugin build` — сборка успешна; в собранном `dist/server.js` присутствуют
  оба кандидата путей (`../prompts/`, `./prompts/`), первичный резолвится в
  `prompts/` пакета.
- `bb plugin doctor "$PWD"`: "No SDK packaging problems found."

### Этап 4: разделение политики и сборки промптов — done

- `lib/prompts.ts`: сборка системных промптов (`coreInstructionBlock`,
  `modeInstructionBlock`, `instructionsForState`), описаний инструментов
  (`renderToolInstructions`), AI-helper (`renderSkillAiPrompt`),
  spawn-промпта воркера (`renderWorkerSpawnPrompt`) и контекста проекта
  (`renderProjectContext`) через `renderPrompt` из `lib/prompt-templates.ts`.
- `lib/role-policy.ts`: очищена от всех текстов инструкций; хранит только
  таблицу ролей/режимов, политики доступа, `modeInstructionBlockId` и без
  зависимости от `node:fs` (безопасно для браузерного бандла `app.tsx`).
- `lib/thread-context.ts`: совместимые реэкспорты из `role-policy.ts` и
  `prompts.ts`.
- `server.ts`: `TOOL_INSTRUCTIONS`, `buildSkillAiPrompt`, inline-сборка
  промпта воркера и `projectContribution` переведены на `lib/prompts.ts`.
- `lib/prompt-templates.ts`: порядок подстановки исправлен так, чтобы пустые
  строки параметров обрезались `trim()`, а пользовательские переносы строк в
  значениях не искажались.
- `tests/role-policy.test.ts`: добавлено 5 тестов (разделение `role-policy.ts`
  без `node:fs`, права доступа по таблице ролей, дедупликация блоков,
  отключённые модули и пустые опциональные блоки).

Проверено: `npm run typecheck` и `npm test` (12 файлов, 203 теста) зелёные,
все 20 baseline-снимков байт-идентичны.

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
