# PROGRESS — рефакторинг системы промптов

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
