import { OPERATION_GROUPS, type OperationGroup } from './operationGroups';

/**
 * Идентификатор панели вкладок: на него ссылаются вкладки (`aria-controls`). Саму панель
 * размечает `AccountScreen`, поэтому идентификаторы и связка «вкладка ↔ панель» заданы здесь
 * и не набираются в двух местах.
 */
export const OPERATIONS_PANEL_ID = 'operations-panel';

/** Идентификатор вкладки группы: на вкладку активной группы панель ссылается (`aria-labelledby`). */
export const operationTabId = (group: OperationGroup): string => `operation-tab-${group}`;

interface GroupTabsProps {
  /** Активная вкладка. */
  active: OperationGroup;
  /** Нажатие вкладки. */
  onChange: (group: OperationGroup) => void;
}

/**
 * Вкладки групп операций — «Куплено», «Запланировано», «Кандидат» в порядке `OPERATION_GROUPS`;
 * их подписи — обычный текст, не заголовки: единственный h1 экрана — имя счёта.
 *
 * Своя разметка вместо antd `Tabs` и `Segmented`: `Tabs` прячет не поместившиеся вкладки
 * в меню «ещё», а `Segmented` обрезает «Запланировано» многоточием; три кнопки в строку
 * помещаются уже на экране шириной 320 px (стили `.group-tabs*`).
 *
 * Чистая презентация: активная вкладка приходит свойством, нажатие отдаётся наружу — адрес
 * (`?group=<группа>`) ведёт `AccountScreen`. Все три вкладки — в порядке табуляции, Enter
 * и пробел переключают.
 */
export function GroupTabs({ active, onChange }: GroupTabsProps) {
  return (
    <div role="tablist" aria-label="Группы операций" className="group-tabs">
      {OPERATION_GROUPS.map(({ group, label }) => (
        <button
          key={group}
          type="button"
          role="tab"
          id={operationTabId(group)}
          aria-selected={group === active}
          aria-controls={OPERATIONS_PANEL_ID}
          className="group-tabs__tab"
          onClick={() => onChange(group)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
