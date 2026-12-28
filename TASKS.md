# TASKS — рефакторинг системы промптов

Цель: отделить содержание промптов от программной логики. Промпты —
самостоятельные Markdown-файлы, логика — минимальный загрузчик с реестром.
Канонические роли/касты и ролевые промпты принадлежат модулю ассистентов AKS;
BB потребляет контракт через `vendor/`.

| # | Этап | Статус |
|---|---|---|
| 1 | Baseline snapshot-тесты всех системных промптов (до рефакторинга) | done |
| 2 | Загрузчик и реестр шаблонов (`lib/prompt-templates.ts`) + тесты | done |
| 3 | Перенос текста в `prompts/**/*.md` без изменения снимков | done |
| 4 | `role-policy.ts` / `server.ts` выбирают ID шаблона и передают данные | done |
| 5 | Упаковка: `prompts/` в распространяемых пакетах, чистая сборка, vendor:core | done |
| 6 | Документация: где редактировать, как добавлять, как проверять | done |
| 7 | Полный regression suite, reload плагина в BB, PR | done (push/PR ждёт решения пользователя) |
| 8 | Контракт ассистентов AKS → BB: касты `elite`/`management`/`workers`, 8 ролей, `vendor/assistants.json` + `vendor/aks-core.json` | done |
| 9 | Скиллы: `grill-me` → `ask-me`, сокращение `aks-memory` до канонических указателей, правки UI скиллов | done |
| 10 | Финальная сверка и проверка: AKS `npm test` 504/504, bb-plugin-aks `vitest` 208/208, typecheck, build/reload | done |

Коммиты финала схемы:
- bb-plugin-aks: `f565161` feat(assistants), `01a4b71` refactor(prompts), `3b20290` fix(skills UI), `4194827` docs(skill).
- AKS: `dc07bb2` feat(assistants), `a7e8845` refactor(standalone+architect).

Решения, зафиксированные на инвентаризации:
- Переносятся системные промпты bb-plugin-aks; описания 40 инструментов
  остаются в коде как контракт схемы.
- Роли, касты, границы и ролевые промпты — канон модуля ассистентов AKS
  (`src/aks/modules/assistants/`); BB потребляет их через `vendor/` и не
  определяет роли самостоятельно.
- Семантика ролей (Strategist/Orchestrator/Planner/Architect, ограничения
  Test-writer/Verifier) не меняется автоматически — правки оформляются
  отдельными задачами.

Открытые пункты:
- push/PR не сделан — ожидает решения пользователя.
- Наблюдение: `role/architect` есть в реестре `PROMPT_TEMPLATES`, но в
  production инструкции всех ролей идут через delivery
  (`vendor/assistants.json`, `definition.mode`), а не через прямой рендер ID
  `role/architect`.
