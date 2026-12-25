import { Button } from 'antd';

import { PENDING_LOADING } from '../../app/feedback';
import type {
  OperationResponse,
  OperationTransitionRequest,
} from '../../shared/api/generated/model';
import { NO_DATE_LABEL, formatOperationDate } from './operationDates';
import { TRANSITION_TARGET, transitionLabel } from './operationGroups';
import { NO_DESCRIPTION_LABEL, OPEN_OPERATION_PREFIX } from './messages';
import { formatMoney, signedAmount } from './money';

interface OperationRowProps {
  /** Операция — элемент ответа списка активной вкладки. */
  operation: OperationResponse;
  /** Нажатие строки — изменение операции: `trigger` — сама кнопка строки (открывший элемент окна). */
  onEdit: (operation: OperationResponse, trigger: HTMLElement) => void;
  /** Нажатие кнопки перехода — та же операция и цель перехода (`TRANSITION_TARGET` по её группе). */
  onTransition?: (operation: OperationResponse, to: OperationTransitionRequest['to']) => void;
  /** Переход этой операции в полёте: кнопка недоступна и показывает индикатор хода запроса. */
  transitionPending?: boolean;
  /**
   * Переход любой операции в полёте: кнопка недоступна — второй переход не отправляется,
   * пока не ответан первый.
   */
  transitionsBlocked?: boolean;
}

/**
 * Доступное имя кнопки перехода — её текст и название операции: описание, а без описания —
 * сумма без знака («В запланировано «1 234,56 ₽»»).
 */
const transitionActionLabel = (
  operation: OperationResponse,
  to: OperationTransitionRequest['to'],
): string => `${transitionLabel(to)} «${operation.description ?? formatMoney(operation.amount)}»`;

/**
 * Строка операции — элемент списка; кнопка изменения — весь текст строки: сумма, описание
 * и дата столбиком. Доступное имя кнопки складывается из её содержимого со скрытым префиксом
 * «Изменить операцию. » (`OPEN_OPERATION_PREFIX`): скринридер называет и действие, и данные.
 *
 * Сумма — со знаком («+» доход, «−» расход) русским форматом (`signedAmount`): знак в тексте
 * делает смысл независимым от цвета, цвет задаёт класс суммы. Без описания — «Без описания»,
 * без даты — «без даты». Длинное описание переносится (стили `.operation-row__open`).
 *
 * Кнопка перехода (только вперёд) размещается рядом, в том же `li`, а не внутри кнопки
 * изменения: `<button>` внутри `<button>` запрещено. Тексты строки — обычный текст,
 * не заголовки: единственный h1 экрана — имя счёта.
 *
 * Кнопка перехода — одна на строку, только вперёд: у кандидата «В запланировано», у запланированной
 * операции «В куплено», у купленной её нет (`TRANSITION_TARGET`). Это текстовая кнопка, а не
 * значок: подпись объясняет действие без второго шага. Пока переход этой операции в полёте,
 * кнопка недоступна и показывает индикатор; пока в полёте переход другой операции — недоступна
 * без индикатора. Показ и нажатие — чистая презентация: ход запроса ведёт экран.
 */
export function OperationRow({
  operation,
  onEdit,
  onTransition,
  transitionPending = false,
  transitionsBlocked = false,
}: OperationRowProps) {
  const amount =
    operation.type === 'income'
      ? 'operation-row__amount operation-row__amount--income'
      : 'operation-row__amount operation-row__amount--expense';
  const description =
    operation.description === null
      ? 'operation-row__description operation-row__description--empty'
      : 'operation-row__description';
  // Цель перехода — по группе строки: только вперёд, у купленной операции перехода нет.
  const to = operation.group === 'purchased' ? undefined : TRANSITION_TARGET[operation.group];

  return (
    <li className="operation-row">
      <button
        type="button"
        className="operation-row__open"
        onClick={(event) => onEdit(operation, event.currentTarget)}
      >
        <span className="app-visually-hidden">{OPEN_OPERATION_PREFIX}</span>
        <span className={amount}>{signedAmount(operation)}</span>
        <span className={description}>{operation.description ?? NO_DESCRIPTION_LABEL}</span>
        <span className="operation-row__date">
          {operation.date === null ? NO_DATE_LABEL : formatOperationDate(operation.date)}
        </span>
      </button>
      {to !== undefined && (
        // Индикатор — `PENDING_LOADING`: значок без английской подписи, текст кнопки на месте.
        <Button
          type="default"
          className="operation-row__action accounts-dialog__button"
          aria-label={transitionActionLabel(operation, to)}
          disabled={transitionPending || transitionsBlocked}
          loading={transitionPending ? PENDING_LOADING : false}
          onClick={() => onTransition?.(operation, to)}
        >
          {transitionLabel(to)}
        </Button>
      )}
    </li>
  );
}
