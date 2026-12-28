# Tasks

## 1. Компонент OperationsTable

- [x] 1.1 Создать `apps/web/src/pages/account/OperationsTable.tsx`: antd `Table` с `dataSource`,
  `rowKey="id"`, `pagination={false}` и столбцами «Сумма», «Описание», «Дата», «Действие»; ячейки
  рендерят прежние помощники — `signedAmount` (класс `operations-table__amount--income|--expense`),
  `NO_DESCRIPTION_LABEL` (класс `--empty` у пустого), `formatOperationDate`/`NO_DATE_LABEL`,
  `TRANSITION_TARGET`/`transitionLabel`/`transitionActionLabel`. Проверка:
  `pnpm --filter @budgen/web typecheck` проходит без ошибок.
- [x] 1.2 Настроить строку через `onRow`: `className="operations-table__row"`, `tabIndex: 0`,
  `onClick` вызывает `onEdit(operation, event.currentTarget)`, `onKeyDown` открывает окно по Enter
  и Space (`preventDefault` у Space); кнопка перехода в столбце «Действие» — прежняя antd `Button`
  с индикатором `PENDING_LOADING`, `disabled` по `transitionPending`/`transitionsBlocked` и
  `event.stopPropagation()` в `onClick`. Проверка: пункты 1.3 и 2.2 (тесты клика и клавиатуры).
- [x] 1.3 Написать `apps/web/src/pages/account/OperationsTable.test.tsx` (вместо
  `OperationRow.test.tsx`): роли `table`/`row`/`columnheader`/`cell`; заголовки «Сумма», «Описание»,
  «Дата», «Действие» в этом порядке; суммы со знаком и классами цвета, «Без описания», «без даты»;
  `userEvent.click` по строке вызывает `onEdit` с элементом строки; таб ставит фокус на строку,
  Enter и Space открывают окно; кнопки перехода — только вперёд, с доступным именем
  `transitionActionLabel`, их нажатие `onEdit` не вызывает; класс строки `operations-table__row`
  и атрибут `tabindex`. Проверка:
  `pnpm --filter @budgen/web exec vitest run src/pages/account/OperationsTable.test.tsx` — зелёный.

## 2. Интеграция в OperationsList

- [x] 2.1 В ветке непустого массива `OperationsList.tsx` рендерить `<OperationsTable …/>` вместо
  `<ul>`/`OperationRow`; удалить `apps/web/src/pages/account/OperationRow.tsx` и константу
  `OPEN_OPERATION_PREFIX` из `messages.ts` (вместе с упоминанием в комментариях `messages.ts`);
  состояния загрузки, пустой вкладки и ошибок не трогать. Проверка:
  `pnpm --filter @budgen/web typecheck` — без ошибок и без ссылок на удалённые файлы.
- [x] 2.2 Обновить `OperationsList.test.tsx`: роли `row` вместо `listitem`, чтение ячеек — через
  `.operations-table__*`; сценарии состояний (загрузка, пусто, ошибка, фоновое обновление,
  уведомление) остаются прежними. Проверка:
  `pnpm --filter @budgen/web exec vitest run src/pages/account/OperationsList.test.tsx` — зелёный.

## 3. Стили таблицы

- [x] 3.1 В `apps/web/src/app/styles.css` удалить `.operation-list`, `.operation-row` и все
  `.operation-row__*`; добавить `.operations-table__row` (`min-height: 44px`, `cursor: pointer`),
  `.operations-table__action` (`min-height: 44px`), `.operations-table__amount--income/--expense`
  (прежние переменные цветов), `.operations-table__description--empty` (приглушённый цвет),
  перенос текста в ячейках (`overflow-wrap: anywhere`) — фиксированных ширин больше 320 px нет.
  Проверка: тест CSS-правил в `OperationsTable.test.tsx` (правило задаёт не менее 44 px; в файле
  нет фиксированных ширин больше 320 px) — зелёный, и ручная проверка экрана 320 px
  (`pnpm dev:web`, девтулы браузера): длинное описание переносится, горизонтальной прокрутки нет,
  кнопка перехода доступна.

## 4. Смежные тесты экрана счёта

- [x] 4.1 Обновить `OperationDialog.test.tsx`: открытие окна — нажатие строки (не кнопки);
  селекторы `.operation-row__*` → `.operations-table__*`, роли `listitem` → `row`; убрать проверки
  `OPEN_OPERATION_PREFIX`. Проверка:
  `pnpm --filter @budgen/web exec vitest run src/pages/account/OperationDialog.test.tsx` — зелёный.
- [x] 4.2 Обновить `OperationTransition.test.tsx`: класс кнопки перехода `operations-table__action`,
  строки — роли `row`, нажатия кнопок не открывают окно изменения. Проверка:
  `pnpm --filter @budgen/web exec vitest run src/pages/account/OperationTransition.test.tsx` — зелёный.
- [x] 4.3 Обновить `AccountPage.test.tsx`: `findAllByRole('listitem')` → строки таблицы.
  Проверка: `pnpm --filter @budgen/web exec vitest run src/pages/account/AccountPage.test.tsx`
  — зелёный.

## 5. Документация и итоговая проверка

- [x] 5.1 Обновить `README.md`, подраздел «Счёт и операции в веб-клиенте»: перечень вкладки —
  таблица со столбцами «Сумма», «Описание», «Дата», «Действие»; изменение — нажатие строки
  (указателем или Enter/Space). Проверка: чтение подраздела — строки из требования
  «README описывает экран счёта» на месте.
- [x] 5.2 Прогнать полную проверку репозитория: `pnpm check` (линт и типы API и веб-клиента,
  контракт, тесты обеих частей) — код выхода 0.

## Остаточные проверки (вне автоматизации)

- Ручная проверка экрана 320 px в браузере (`pnpm dev:web`, девтулы): длинное описание
  и крупная сумма переносятся в ячейках, горизонтальной прокрутки нет, кнопка перехода
  доступна. jsdom макет не считает — правиле стилей покрыты тестом чтением CSS, живой экран
  не проверялся.
- Флак `aria-selected` вкладки «Кандидат» в `OperationDialog.test.tsx` (~1/11 полных
  прогонов, происхождение не установлено — см. журнал эксперимента).

## Workflow follow-up

- Заархивировать изменение после реализации и проверки (`openspec archive 2026-12-28-operations-table`).
- После архивации убедиться, что дельта `operations` вошла в основную спецификацию без потерь.
