<p align="center">
  <img src="docs/images/banner-bb-plugin.ru.png" alt="AKS Memory для BB">
</p>

<p align="center">Память, задачи, worker-диалоги и навыки для BB.</p>

<p align="center">
  <a href="README.md">English</a> | <a href="README.ru.md">Русский</a>
</p>

<p align="center">
  <a href="https://getbb.app"><img alt="BB >=0.52" src="https://img.shields.io/badge/BB-%3E%3D0.52-blue.svg"></a>
  <a href="https://getbb.app"><img alt="Plugin SDK >=0.6.255" src="https://img.shields.io/badge/Plugin%20SDK-%3E%3D0.6.255-green.svg"></a>
  <a href="LICENSE"><img alt="License MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg"></a>
  <a href="https://github.com/tikhomirov/bb-plugin-aks/releases"><img alt="Release" src="https://img.shields.io/github/v/tikhomirov/bb-plugin-aks?label=release&color=orange"></a>
</p>

[![Обзор AKS Memory](docs/images/overview.webp)](docs/images/overview.webp)

## Установка

```sh
bb plugin install git:github.com/tikhomirov/bb-plugin-aks@v0.4.0 --yes
bb plugin reload aks
bb aks status
```

Из локальной копии:

```sh
npm install
npm run build
bb plugin install . --yes
```

Требования: BB 0.52+, Plugin SDK 0.6.255+ и Node.js 22+ на узле памяти.

## Граница версий

Вендоренное ядро AKS в этом плагине — `tikhomirov/aks@8e671740742f24dc200ed1b2e161d47cf7338691` (см. `source` в `vendor/aks-core.json`); BB предоставляет только синхронизацию трекера Jira. GitHub Issues и Confluence — только в standalone AKS CLI, в BB-плагин они не включаются.

## Быстрый старт

1. Откройте **AKS Memory** в боковой панели BB.
2. Выберите узел памяти и при необходимости `AKS_HOME` в **Настройках** (или `bb plugin config aks set memoryHostId <id>` / `aksHome <path>`).
3. В диалоге проекта откройте панель AKS и нажмите **«Внедрить AKS в проект»**.
4. Выберите режим диалога в панели composer. Новые диалоги стартуют в `off`; `/aks` или «используй AKS» переключает в orchestrator.

## Что даёт плагин

- **Память** — память по запросу на SQLite с областями `global` / `domain` / `project` / `task` / `agent`, историей на FTS5, графом знаний и опциональным семантическим поиском.
- **Задачи и качество** — задачи `ABC-N` в стиле Jira, критерии в `.ai/quality.yml`, гейты DoR / TDD / DoD, реальные доказательства `aks_task_run`, отчёты, оценки и независимая проверка.
- **BB worker-диалоги** — orchestrator и strategist делегируют работу дочерним BB-диалогам (`planner`, `test-writer`, `implementer`, `verifier`, `researcher`) через `aks_spawn_worker`. Они оперируют памятью, данными задач и отчётами worker-диалогов, не просят выйти из Plan mode и не выполняют работу сами. Попытки запуска долговечны, ждут `task_assign`, схлопывают параллельные повторы и восстанавливают неизвестный результат без дублей.
- **Стратегия и циклы** — стратегии, планы, циклы разработки с гипотезой, stop-rule и blocking-решениями.
- **Навыки** — глобальные навыки управляются человеком; проектные навыки хранятся реальными файлами в `.agents/skills`; черновики неактивны до активации.
- **Интеграции трекеров** — аккаунты Jira/Confluence с write-only токенами на узле памяти, фоновой синхронизацией трекера (job в очереди выполняется обработчиком на том же хосте, результат виден на вкладке **«Интеграции»**), разрешением конфликтов и нумерацией проектов.
- **Нативный дашборд BB** — вкладки «Обзор», «Проекты», «Задачи», «Промпты», «Память», «Граф», «Навыки», «Контекст», «Стратегия», «Интеграции», «Режимы диалога» и «Настройки», а также сверка привязок проектов, живой контекст и опциональное зеркалирование в BB Tasks.
- **Read-only Plan mode** — read-only режимам и ролям нужен принудительный Plan mode провайдера. OpenCode включает Plan автоматически перед dispatch при необходимости; провайдеры со slash-командой просят включить Plan или сменить режим.

## Режимы

| Режим | Назначение |
| --- | --- |
| `off` | Обычный BB-агент только с инструментами памяти AKS; задачи и гейты не создаются. |
| `strategist` | Определяет направление продукта: ценность, стратегии, планы, циклы, метрики и решения; может делегировать worker-диалоги; read-only для кода. |
| `orchestrator` | Ведёт исполнение конкретных задач AKS: DoR, роли, worker-диалоги, проверка доказательств и закрытие по гейтам; read-only для кода. |
| `worker` | Дочерний BB-диалог с ролью `planner`, `test-writer`, `implementer`, `verifier` или `researcher` (по умолчанию `implementer`). |

## Инструменты и CLI

Основные инструменты: `aks_recall`, `aks_remember`, `aks_history`, `aks_skills`, `aks_task_*`, `aks_project_*`, `aks_strategy`, `aks_plan`, `aks_cycle`, `aks_decision`, `aks_tracker_*`, `aks_spawn_worker`, `aks_worker_*`.

```sh
bb aks status
bb aks recall "решения по релизу"
bb aks task list
bb aks skills project list
bb aks project reconcile --dry-run
```

Полный список инструментов и протокол: [`skills/aks-memory/SKILL.md`](skills/aks-memory/SKILL.md). Обзор для агентов: [`PLUGIN_OVERVIEW.md`](PLUGIN_OVERVIEW.md). Справка CLI: `bb aks --help`.

## Настройки

| Настройка | Смысл |
| --- | --- |
| `memoryHostId` | Узел, владеющий средой AKS и SQLite-хранилищем; пусто — основной узел BB. |
| `aksHome` | Абсолютный путь хранилища AKS на этом узле; пусто — стандартное хранилище AKS. |
| `autoDisableConflicts` | Отключать конфликтующие плагины памяти после готовности AKS (по умолчанию `true`). |
| `extraConflictingPlugins` | Дополнительные ID конфликтующих плагинов через запятую. |
| `autoHealProjects` | Сверять дубли/worktree проектов и перепривязывать BB-проекты (по умолчанию `true`). |
| `skillsRouterEnabled` | Роутер навыков (переключатель сверху вкладки «Навыки»): включён — агенту виден только `skill-router`, каталог скрыт и доступен через `aks_skills` по категориям; выключен — все активные навыки возвращаются. Применяется сразу. |
| `mirrorBbTasks` | Опциональное одностороннее зеркалирование задач AKS в BB Tasks. |

Семантический поиск опционален и настраивается в **AKS Memory → Настройки → Семантический поиск**. Провайдер и модель по умолчанию для каждого режима диалога настраиваются в **AKS Memory → Настройки → Модели по умолчанию для режимов диалога**: выбор берётся из общего каталога провайдеров и моделей BB, применяется при переключении режима в новом диалоге и для дочерних worker-диалогов. Данные памяти остаются в локальных `aks.db` / `history.db`; токены трекеров write-only хранятся в `secrets.env` (права `0600`) на узле памяти.

## Разработка

```sh
npm install
npm test
npm run typecheck
npm run build
bb plugin doctor
```

## Лицензия

MIT. См. [LICENSE](LICENSE) и [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
