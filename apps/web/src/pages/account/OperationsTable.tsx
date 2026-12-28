import { Button, Table, type TableColumnsType } from 'antd';

import { PENDING_LOADING } from '../../app/feedback';
import type {
  OperationResponse,
  OperationTransitionRequest,
} from '../../shared/api/generated/model';
import { NO_DATE_LABEL, formatOperationDate } from './operationDates';
import { TRANSITION_TARGET, transitionLabel } from './operationGroups';
import {
  ACTION_COLUMN_LABEL,
  AMOUNT_LABEL,
  DATE_LABEL,
  DESCRIPTION_LABEL,
  NO_DESCRIPTION_LABEL,
} from './messages';
import { formatMoney, signedAmount } from './money';

interface OperationsTableProps {
  /** Операции активной вкладки — в порядке ответа сервера. */
  operations: OperationResponse[];
  /** Нажатие строки — изменение операции: `trigger` — сама строка (открывший элемент окна). */
  onEdit: (operation: OperationResponse, trigger: HTMLElement) => void;
  /** Нажатие кнопки перехода — та же операция и цель перехода (`TRANSITION_TARGET` по её группе). */
  onTransition?: (operation: OperationResponse, to: OperationTransitionRequest['to']) => void;
  /** Переход этой операции в полёте: кнопка недоступна и показывает индикатор хода запроса. */
  isTransitionPending?: (operation: OperationResponse) => boolean;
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
 * Операции активной вкладки таблицей: строка на операцию в порядке ответа сервера. Строка
 * целиком — цель изменения операции: нажатие указателем или Enter/Space открывает окно
 * (`onRow` вешает класс и обработчики на сам `tr`, поэтому `trigger` — строка). Строка
 * в порядке табуляции; Space гасит прокрутку страницы.
 *
 * Столбцы: «Сумма» — со знаком («+» доход, «−» расход) русским форматом (`signedAmount`),
 * цвет задаёт класс суммы, знак в тексте делает смысл независимым от цвета; «Описание» —
 * текст или «Без описания» с приглушённым классом; «Дата» — словами или «без даты»;
 * «Действие» — кнопка перехода только вперёд. У купленной операции кнопки нет
 * (`TRANSITION_TARGET`). Нажатие кнопки не всплывает в строку и не открывает окно изменения.
 *
 * Кнопка перехода — одна на строку: пока переход этой операции в полёте, кнопка недоступна
 * и показывает индикатор; пока в полёте переход другой операции — недоступна без индикатора.
 * Показ и нажатие — чистая презентация: ход запроса ведёт экран.
 */
export function OperationsTable({
  operations,
  onEdit,
  onTransition,
  isTransitionPending,
  transitionsBlocked = false,
}: OperationsTableProps) {
  const columns: TableColumnsType<OperationResponse> = [
    {
      key: 'amount',
      title: AMOUNT_LABEL,
      render: (_, operation) => (
        <span
          className={
            operation.type === 'income'
              ? 'operations-table__amount operations-table__amount--income'
              : 'operations-table__amount operations-table__amount--expense'
          }
        >
          {signedAmount(operation)}
        </span>
      ),
    },
    {
      key: 'description',
      title: DESCRIPTION_LABEL,
      render: (_, operation) => (
        <span
          className={
            operation.description === null
              ? 'operations-table__description operations-table__description--empty'
              : 'operations-table__description'
          }
        >
          {operation.description ?? NO_DESCRIPTION_LABEL}
        </span>
      ),
    },
    {
      key: 'date',
      title: DATE_LABEL,
      render: (_, operation) => (
        <span className="operations-table__date">
          {operation.date === null ? NO_DATE_LABEL : formatOperationDate(operation.date)}
        </span>
      ),
    },
    {
      key: 'action',
      title: ACTION_COLUMN_LABEL,
      render: (_, operation) => {
        // Цель перехода — по группе строки: только вперёд, у купленной операции перехода нет.
        const to = operation.group === 'purchased' ? undefined : TRANSITION_TARGET[operation.group];
        if (to === undefined) return null;
        const transitionPending = isTransitionPending?.(operation) ?? false;
        return (
          // Индикатор — `PENDING_LOADING`: значок без английской подписи, текст кнопки на месте.
          <Button
            type="default"
            className="operations-table__action"
            aria-label={transitionActionLabel(operation, to)}
            disabled={transitionPending || transitionsBlocked}
            loading={transitionPending ? PENDING_LOADING : false}
            // Клавиши на кнопке не должны открывать окно изменения через обработчик строки.
            onKeyDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onTransition?.(operation, to);
            }}
          >
            {transitionLabel(to)}
          </Button>
        );
      },
    },
  ];

  return (
    <Table<OperationResponse>
      className="operations-table"
      dataSource={operations}
      rowKey="id"
      pagination={false}
      columns={columns}
      onRow={(operation) => ({
        className: 'operations-table__row',
        tabIndex: 0,
        onClick: (event) => onEdit(operation, event.currentTarget),
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onEdit(operation, event.currentTarget);
          }
        },
      })}
    />
  );
}
