import { CloseCircleFilled } from '@ant-design/icons';
import { Alert, Button, Form, Input, Modal, Segmented, type InputRef } from 'antd';
import type { RuleObject, RuleRender } from 'antd/es/form';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

import { ALERT_CLASS_NAMES, ERROR_ALERT_ICON, PENDING_LOADING } from '../../app/feedback';
import type {
  AccountResponse,
  OperationCreateRequest,
  OperationResponse,
} from '../../shared/api/generated/model';
import { CANCEL_BUTTON, DELETE_BUTTON, RETRY_LABEL } from '../accounts/messages';
import {
  ADD_BUTTON,
  AMOUNT_INVALID_MESSAGE,
  AMOUNT_LABEL,
  AMOUNT_ZERO_MESSAGE,
  CREATE_DIALOG_TITLE,
  DATE_LABEL,
  DATE_REQUIRED_MESSAGE,
  DELETE_DIALOG_TITLE,
  DELETE_OPERATION_ACTION,
  DELETE_OPERATION_CONFIRMATION,
  DESCRIPTION_LABEL,
  DESCRIPTION_TOO_LONG_MESSAGE,
  EDIT_DIALOG_TITLE,
  EXPENSE_LABEL,
  GROUP_DATE_REQUIRED_MESSAGE,
  GROUP_FIELD_LABEL,
  INCOME_LABEL,
  SAVE_BUTTON,
  TYPE_CONTROL_LABEL,
  TYPE_LABEL,
  type OperationAction,
  type OperationFailure,
  getOperationFailure,
} from './messages';
import { isCalendarDate, todayIso } from './operationDates';
import {
  OPERATION_GROUPS,
  isOperationGroup,
  requiresDate,
  type OperationGroup,
} from './operationGroups';
import { isZeroAmount, normalizeAmount } from './money';
import { useCreateOperation, useDeleteOperation, useUpdateOperation } from './useOperations';

/** Значения формы — строки: пустые «Описание» и «Дата» уходят на сервер как `null`. */
interface OperationFormValues {
  type: OperationResponse['type'];
  amount: string;
  description: string;
  date: string;
  group: OperationGroup;
}

/** Что показано в окне: форма (создание или изменение) либо подтверждение удаления. */
type OperationView = 'form' | 'delete';

/** Запрос окна, отказ которого показан уведомлением: сохранение (создание или изменение) либо удаление. */
type OperationRequest = 'save' | 'delete';

/**
 * Отказ последнего запроса окна: сообщение и то, какой запрос его получил — сохранение или
 * удаление. Уведомление — одно состояние на оба вида окна (переход «форма → удаление» его
 * не сбрасывает), а «Повторить» повторяет только отказавший запрос — поэтому кнопка появляется
 * лишь в виде, которому этот запрос принадлежит.
 */
interface OperationRequestFailure {
  request: OperationRequest;
  failure: OperationFailure;
}

/** Сообщение об отказе действия; `null` (401 — поток входа) оставляет уведомления нет. */
const requestFailure = (
  error: unknown,
  action: OperationAction,
): OperationRequestFailure | null => {
  const failure = getOperationFailure(error, action);
  return failure === null ? null : { request: action === 'delete' ? 'delete' : 'save', failure };
};

/** Предел описания в кодовых точках — тот же, что в контракте. */
const DESCRIPTION_MAX_LENGTH = 255;

/** Пункты переключателя типа — «Расход» и «Доход». */
const TYPE_OPTIONS = [
  { label: EXPENSE_LABEL, value: 'expense' },
  { label: INCOME_LABEL, value: 'income' },
] satisfies Array<{ label: string; value: OperationResponse['type'] }>;

/*
 * Правила полей — те же, что на сервере; форма проверяет их до запроса. antd показывает сообщения
 * всех сработавших правил поля, поэтому каждое правило отвечает ровно за один случай, а пустое
 * значение проверяет только то правило, для которого оно ошибка.
 */

/** Сумма: ввод, который не приводится к формату сервера, — одно сообщение, нуль — другое. */
const validateAmount = (_rule: RuleObject, value: unknown): Promise<void> => {
  const canonical = typeof value === 'string' ? normalizeAmount(value) : null;
  if (canonical === null) return Promise.reject(new Error(AMOUNT_INVALID_MESSAGE));
  if (isZeroAmount(canonical)) return Promise.reject(new Error(AMOUNT_ZERO_MESSAGE));
  return Promise.resolve();
};

/** Описание: не длиннее 255 кодовых точек после отбрасывания пробелов по краям; пустое — «без описания». */
const validateDescription = (_rule: RuleObject, value: unknown): Promise<void> =>
  typeof value === 'string' && [...value.trim()].length > DESCRIPTION_MAX_LENGTH
    ? Promise.reject(new Error(DESCRIPTION_TOO_LONG_MESSAGE))
    : Promise.resolve();

/**
 * Дата, формат: непустое значение, которое не является календарной датой. Пустое значение правило
 * пропускает — его проверяет только правило группы: иначе под полем было бы два сообщения.
 */
const validateDateFormat = (_rule: RuleObject, value: unknown): Promise<void> =>
  typeof value === 'string' && value !== '' && !isCalendarDate(value)
    ? Promise.reject(new Error(DATE_REQUIRED_MESSAGE))
    : Promise.resolve();

/**
 * Дата, правило группы: пустое значение при группе, которой дата нужна («Куплено»,
 * «Запланировано»). Валидатор читает «Группу» формы, а `dependencies` поля повторяет проверку
 * при её смене; у «Кандидата» пустая дата ошибкой не считается.
 */
const validateDateForGroup: RuleRender = ({ getFieldValue }) => ({
  validator: (_rule, value) => {
    const group = getFieldValue('group');
    return typeof value === 'string' &&
      value === '' &&
      isOperationGroup(group) &&
      requiresDate(group)
      ? Promise.reject(new Error(GROUP_DATE_REQUIRED_MESSAGE))
      : Promise.resolve();
  },
});

/** Значения формы при создании: расход без суммы и описания, дата — сегодня, группа — активная вкладка. */
const createInitialValues = (group: OperationGroup): OperationFormValues => ({
  type: 'expense',
  amount: '',
  description: '',
  date: todayIso(),
  group,
});

/** Значения формы при изменении — поля операции; без описания и без даты — пустые строки. */
const editInitialValues = (operation: OperationResponse): OperationFormValues => ({
  type: operation.type,
  amount: operation.amount,
  description: operation.description ?? '',
  date: operation.date ?? '',
  group: operation.group,
});

/**
 * Тело запроса — пять полей; `amount` уже проверен формой и нормализован. Описание — без пробелов
 * по краям или `null`, дата — значение или `null`. Изменение отправляет те же пять полей, а не
 * только изменённые: тело создания подходит и для него.
 */
const toRequestBody = (
  { type, description, date, group }: OperationFormValues,
  amount: string,
): OperationCreateRequest => {
  const trimmedDescription = description.trim();
  return {
    amount,
    type,
    group,
    description: trimmedDescription === '' ? null : trimmedDescription,
    date: date === '' ? null : date,
  };
};

/**
 * Уведомление об отказе — над содержимым вида, одно на оба вида окна. «Повторить» показывается
 * только для устранимого повтором отказа запроса этого вида (сохранение — в форме, удаление —
 * в подтверждении) и повторяет его; отказ другого вида остаётся текстом без кнопки.
 */
const failureNotice = (
  failure: OperationRequestFailure | null,
  request: OperationRequest,
  retry: ReactNode,
): ReactNode =>
  failure === null ? null : (
    <Alert
      type="error"
      showIcon
      icon={ERROR_ALERT_ICON}
      title={failure.failure.text}
      action={failure.request === request && failure.failure.retry ? retry : undefined}
      classNames={ALERT_CLASS_NAMES}
    />
  );

interface OperationFormProps {
  /** Значения полей при открытии окна. */
  initialValues: OperationFormValues;
  /** Создание (`false`) или изменение (`true`) — кнопка «Добавить» или «Сохранить». */
  editing: boolean;
  /** Запрос в полёте: кнопки недоступны, на кнопке отправки — индикатор. */
  pending: boolean;
  /**
   * Изменение заблокировано: запрос в полёте или окончательный отказ (404) — недоступны
   * и отправка формы, и «Удалить операцию».
   */
  submitBlocked: boolean;
  /** Отказ последнего запроса окна; `null` — уведомления нет. */
  failure: OperationRequestFailure | null;
  /** Отправка корректной формы. */
  onSubmit: (values: OperationFormValues) => void;
  /** «Удалить операцию» — только в виде изменения: открыть подтверждение; создания нет — `undefined`. */
  onDelete?: () => void;
  /** «Отмена»: закрыть окно. */
  onCancel: () => void;
  /** Ссылка на поле «Сумма»: окно ставит на него фокус при возврате из подтверждения удаления. */
  amountRef?: RefObject<InputRef | null>;
}

/**
 * Форма операции — вид содержимого окна. Значения и сообщения правил живут в самой форме и
 * создаются заново при каждом открытии окна. Проверки — те же, что на сервере, поэтому до
 * запроса доходят только корректные значения.
 *
 * «Тип» — переключатель antd `Segmented` (два пункта в строку); его доступное имя задано явно:
 * библиотека подписывает группу по-английски. «Дата» — нативное поле даты: платформенный выбор
 * без библиотеки дат, значение — тот же формат, что в контракте; кнопка очистки подписана
 * локалью («Очистить»), её значок скрыт от вспомогательных технологий. «Группа» — нативный
 * `<select>` с тремя пунктами (платформенный список выбора); antd связывает его с подписью поля.
 *
 * «Отмена», «Повторить» и «Удалить операцию» — кнопки окон раздела «Счета» (классы целей
 * нажатия). «Удалить операцию» — текстовая опасная кнопка под рядом кнопок, только при
 * изменении. Пока запрос идёт, заблокированы только кнопки, а не вся форма: блокировка формы
 * не дошла бы до нативного `<select>`.
 */
function OperationForm({
  initialValues,
  editing,
  pending,
  submitBlocked,
  failure,
  onSubmit,
  onDelete,
  onCancel,
  amountRef,
}: OperationFormProps) {
  return (
    <Form<OperationFormValues>
      className="operation-form"
      layout="vertical"
      requiredMark={false}
      initialValues={initialValues}
      onFinish={onSubmit}
      aria-busy={pending}
    >
      {failureNotice(
        failure,
        'save',
        // «Повторить» — только для сбоя, который устраняется повтором того же запроса.
        <Button htmlType="submit" className="accounts-dialog__button" disabled={pending}>
          {RETRY_LABEL}
        </Button>,
      )}
      <Form.Item name="type" label={TYPE_LABEL}>
        <Segmented<OperationResponse['type']>
          options={TYPE_OPTIONS}
          block
          aria-label={TYPE_CONTROL_LABEL}
        />
      </Form.Item>
      <Form.Item name="amount" label={AMOUNT_LABEL} rules={[{ validator: validateAmount }]}>
        <Input ref={amountRef} inputMode="decimal" autoComplete="off" />
      </Form.Item>
      <Form.Item
        name="description"
        label={DESCRIPTION_LABEL}
        rules={[{ validator: validateDescription }]}
      >
        <Input />
      </Form.Item>
      {/* Два правила даты — каждое про свой случай; `dependencies` повторяет проверку при смене группы. */}
      <Form.Item
        name="date"
        label={DATE_LABEL}
        dependencies={['group']}
        rules={[{ validator: validateDateFormat }, validateDateForGroup]}
      >
        <Input type="date" allowClear={{ clearIcon: <CloseCircleFilled aria-hidden /> }} />
      </Form.Item>
      <Form.Item name="group" label={GROUP_FIELD_LABEL}>
        <select className="operation-form__select">
          {OPERATION_GROUPS.map(({ group, label }) => (
            <option key={group} value={group}>
              {label}
            </option>
          ))}
        </select>
      </Form.Item>
      <div className="accounts-dialog__actions">
        <Button className="accounts-dialog__button" disabled={pending} onClick={onCancel}>
          {CANCEL_BUTTON}
        </Button>
        <Button
          className="accounts-dialog__button"
          type="primary"
          htmlType="submit"
          disabled={submitBlocked}
          loading={pending ? PENDING_LOADING : false}
        >
          {editing ? SAVE_BUTTON : ADD_BUTTON}
        </Button>
      </div>
      {onDelete !== undefined && (
        // Вид изменения: удаление — отдельной строкой под кнопками, на всю ширину окна;
        // недоступно, пока запрос идёт, и после окончательного отказа.
        <Button
          type="text"
          danger
          block
          className="accounts-dialog__button operation-form__delete"
          disabled={submitBlocked}
          onClick={onDelete}
        >
          {DELETE_OPERATION_ACTION}
        </Button>
      )}
    </Form>
  );
}

interface OperationContentProps {
  /** Изменяемая операция; `null` — создание новой операции. */
  operation: OperationResponse | null;
  /** Группа активной вкладки — начальное значение «Группа» при создании. */
  group: OperationGroup;
  /** Запрос в полёте: кнопки недоступны, на кнопке отправки — индикатор. */
  pending: boolean;
  /**
   * Изменение заблокировано: запрос в полёте или окончательный отказ (404) — недоступны
   * и отправка формы, и «Удалить операцию», и «Удалить».
   */
  submitBlocked: boolean;
  /** Отказ последнего запроса окна; `null` — уведомления нет. */
  failure: OperationRequestFailure | null;
  /** Показанный вид — состояние окна: форма либо подтверждение удаления. */
  view: OperationView;
  /** Смена вида: содержимое сообщает его окну — заголовок окна следует виду. */
  onViewChange: (view: OperationView) => void;
  /** Отправка корректной формы. */
  onSubmit: (values: OperationFormValues) => void;
  /** Удаление — кнопкой «Удалить» и «Повторить» после устранимого сбоя удаления. */
  onDelete: () => void;
  /** «Отмена»: закрыть окно либо, в подтверждении без окончательного отказа, вернуться к форме. */
  onCancel: () => void;
}

/**
 * Содержимое окна — монтируется, только пока окно открыто (`destroyOnHidden`), поэтому вид окна
 * и его форма начинаются заново при каждом открытии. Вид — состояние окна (приходит свойством):
 * смена вида не закрывает окно, поэтому ловушка фокуса и возврат фокуса — одни на все виды.
 *
 * Вид `form` — создание или изменение; вид `delete` — подтверждение удаления: текст «Удалить
 * операцию?», «Отмена» и опасное «Удалить». Пока показано подтверждение, форма остаётся
 * смонтированной, но скрыта (`hidden` — вне фокуса и дерева доступности): возврат «Отменой»
 * показывает её с введёнными до подтверждения значениями. Запрос на удаление отправляется
 * только кнопкой «Удалить» (и «Повторить» после сбоя удаления) — до её нажатия запроса нет.
 *
 * Фокус при смене вида остаётся внутри окна: в подтверждении его принимает «Отмена»
 * (`autoFocus`), при возврате к форме — «Сумма», первое поле.
 */
function OperationDialogContent({
  operation,
  group,
  pending,
  submitBlocked,
  failure,
  view,
  onViewChange,
  onSubmit,
  onDelete,
  onCancel,
}: OperationContentProps) {
  // Начальные значения вычисляются один раз — при открытии окна: это исходное значение формы,
  // а не живое «сегодня».
  const [initialValues] = useState<OperationFormValues>(() =>
    operation === null ? createInitialValues(group) : editInitialValues(operation),
  );

  // Возврат из подтверждения удаления — фокус на «Сумму»: кнопка «Отмена» подтверждения ушла
  // из документа, и фокус иначе оказался бы на `body`. Эффект действует только на смене вида:
  // первый запуск (окно только открылось) ничего не фокусирует — фокус ставит antd.
  const amountRef = useRef<InputRef>(null);
  const lastView = useRef<OperationView>(view);
  useEffect(() => {
    const returnedToForm = lastView.current !== view && view === 'form';
    lastView.current = view;
    if (returnedToForm) amountRef.current?.focus();
  }, [view]);

  /** Форма → подтверждение удаления. Окно узнаёт вид тем же обновлением: заголовок окна следует виду. */
  const askToDelete = (): void => onViewChange('delete');

  return (
    <>
      {/* Форма остаётся смонтированной всё время, пока окно открыто: скрытая, она не теряет
          введённого до «Удалить операцию». Подтверждение показывается только своим видом. */}
      <div hidden={view !== 'form'}>
        <OperationForm
          initialValues={initialValues}
          editing={operation !== null}
          pending={pending}
          submitBlocked={submitBlocked}
          failure={failure}
          onSubmit={onSubmit}
          onDelete={operation === null ? undefined : askToDelete}
          onCancel={onCancel}
          amountRef={amountRef}
        />
      </div>
      {view === 'delete' && (
        <>
          {failureNotice(
            failure,
            'delete',
            <Button className="accounts-dialog__button" disabled={pending} onClick={onDelete}>
              {RETRY_LABEL}
            </Button>,
          )}
          <p>{DELETE_OPERATION_CONFIRMATION}</p>
          <div className="accounts-dialog__actions">
            {/* Фокус — на «Отмена»: безопасное действие в подтверждении удаления. */}
            <Button
              className="accounts-dialog__button"
              autoFocus
              disabled={pending}
              onClick={onCancel}
            >
              {CANCEL_BUTTON}
            </Button>
            <Button
              className="accounts-dialog__button"
              type="primary"
              danger
              disabled={submitBlocked}
              loading={pending ? PENDING_LOADING : false}
              onClick={onDelete}
            >
              {DELETE_BUTTON}
            </Button>
          </div>
        </>
      )}
    </>
  );
}

interface OperationDialogProps {
  /** Открыто ли окно. */
  open: boolean;
  /** Счёт операции: запрос создания адресован ему, после ответа обновляются его списки и итоги. */
  account: AccountResponse;
  /** Группа активной вкладки — начальное значение «Группа» при создании. */
  group: OperationGroup;
  /**
   * Изменяемая операция; `null` — создание новой. Пока окно закрывается анимацией, остаётся
   * прежней: содержимое (`destroyOnHidden` разрушает его только в конце анимации) продолжает
   * рендериться с прежними свойствами — заголовок и вид окна не сменяются на создание.
   */
  operation: OperationResponse | null;
  /** Окно закрыто без изменения: «Отмена», Escape, касание затемнения. */
  onCancel: () => void;
  /** Операция создана или изменена: окно закрывается; `saved` — операция из ответа сервера. */
  onSubmitted: (saved: OperationResponse) => void;
  /** Операция удалена (204): окно закрывается; фокус — на «Добавить операцию» (строки больше нет). */
  onDeleted: () => void;
  /**
   * Окно закрыто после окончательного отказа (404 — счёт или операция больше недоступны):
   * строка исчезнет с ответом обновления, фокус — на «Добавить операцию».
   */
  onUnavailable: () => void;
}

/**
 * Окно операции: создание (поля по умолчанию, кнопка «Добавить»), изменение (поля операции,
 * кнопка «Сохранить» и текстовая «Удалить операцию») и подтверждение удаления («Удалить
 * операцию?», кнопки «Отмена» и «Удалить») — один `Modal` с двумя видами содержимого: одна
 * ловушка фокуса и один возврат фокуса на все виды. Управляемое окно: смонтировано на экране
 * постоянно, открыто по свойству `open`; содержимое создаётся заново при каждом открытии
 * (`destroyOnHidden`) — без прежних значений, ошибок и вида.
 *
 * Заголовок окна следует виду: заголовок задаёт `Modal` этого компонента, поэтому содержимое
 * сообщает окну свой вид, окно его запоминает и не меняет, пока окно закрывается, — вид
 * и заголовок переживают анимацию закрытия, как и операция окна. Новое открытие начинается
 * с формы.
 *
 * Сообщение об отказе — одно состояние окна для всех его видов: переход «форма → удаление»
 * не сбрасывает. Сбрасывается оно в начале каждой отправки (пока запрос в полёте, уведомления
 * и «Повторить» на экране нет), возвратом из подтверждения к форме и при закрытии — новое
 * открытие начинается без него. Окончательный отказ (404) относится ко всему окну, а не к одному
 * запросу: операция больше недоступна, поэтому до закрытия окна недоступны и отправка формы,
 * и «Удалить операцию», и «Удалить», а «Отмена» и Escape закрывают окно из любого вида —
 * через `onUnavailable()`. Без окончательного отказа «Отмена» и Escape в подтверждении
 * возвращают к форме, не закрывая окно.
 *
 * Пока запрос идёт, окно нельзя закрыть маской и Escape — результат изменения не должен
 * потеряться из виду, кнопки на это время блокируются, а ход запроса показывает индикатор
 * на кнопке отправки. Крестика нет (`closable={false}`): его значок подписан по-английски
 * для скринридеров, а закрывают «Отмена», Escape и маска. Возврат фокуса после закрытия —
 * задача экрана (эффектом после коммита закрытия), поэтому штатный возврат antd в конце
 * анимации выключен; ловушка фокуса внутри окна остаётся.
 */
export function OperationDialog({
  open,
  account,
  group,
  operation,
  onCancel,
  onSubmitted,
  onDeleted,
  onUnavailable,
}: OperationDialogProps) {
  const [failure, setFailure] = useState<OperationRequestFailure | null>(null);

  const create = useCreateOperation(account.id, {
    onMutate: () => setFailure(null),
    onSuccess: ({ data }) => {
      setFailure(null);
      onSubmitted(data);
    },
    onError: (error: unknown) => setFailure(requestFailure(error, 'create')),
  });
  const update = useUpdateOperation(account.id, {
    onMutate: () => setFailure(null),
    onSuccess: ({ data }) => {
      setFailure(null);
      onSubmitted(data);
    },
    onError: (error: unknown) => setFailure(requestFailure(error, 'update')),
  });
  const remove = useDeleteOperation(account.id, {
    onMutate: () => setFailure(null),
    onSuccess: () => {
      setFailure(null);
      onDeleted();
    },
    onError: (error: unknown) => setFailure(requestFailure(error, 'delete')),
  });
  const editing = operation !== null;
  const pending = create.isPending || update.isPending || remove.isPending;

  // Окончательный отказ (404) относится ко всему окну: счёт или операция больше недоступны —
  // изменять и удалять нечего, отправка любого запроса заблокирована до закрытия окна.
  const submitBlocked = pending || failure?.failure.final === true;

  // Вид окна — состояние окна: по нему окно выбирает заголовок и путь «Отмены» (в подтверждении
  // она возвращает к форме), а содержимому вид приходит свойством. Содержимое лишь сообщает
  // смену вида (`onViewChange`): подтверждение открывает «Удалить операцию».
  const [view, setView] = useState<OperationView>('form');
  // Поколение содержимого: смена ключа пересоздаёт его с новыми значениями полей — так новое
  // открытие застраховано от содержимого, которое motion antd не успел разрушить (окно закрыто
  // и открыто снова до конца анимации). Возврат из подтверждения к форме содержимое не
  // пересоздаёт: форма остаётся смонтированной, и введённое до подтверждения не теряется.
  const [contentGeneration, setContentGeneration] = useState(0);
  const [seenOpen, setSeenOpen] = useState(open);
  if (open !== seenOpen) {
    setSeenOpen(open);
    // Новое открытие начинается с формы тем же рендером, что и `open` (правило «хранить сведения
    // о прошлых рендерах», без setState в эффекте): иначе первый кадр окна носил бы заголовок
    // вида, показанного перед закрытием. Пока окно закрывается, вид не меняется.
    if (open) {
      setView('form');
      setContentGeneration((generation) => generation + 1);
    }
  }

  // Предохранитель от повторной отправки: работает сразу после первого вызова, не дожидаясь
  // повторного рендера с заблокированной кнопкой (двойной клик). Через него идут кнопка
  // отправки, «Повторить» и «Удалить» — все отправляют запрос.
  const submitting = useRef(false);
  /** Предохранитель снимается, когда запрос завершился — ответом или отказом. */
  const settled = {
    onSettled: (): void => {
      submitting.current = false;
    },
  };

  const submit = (values: OperationFormValues): void => {
    if (submitting.current || submitBlocked) return;
    // Сумма уже проверена правилом формы; нормализация здесь — каноническая строка тела запроса.
    const amount = normalizeAmount(values.amount);
    if (amount === null || isZeroAmount(amount)) return;
    submitting.current = true;
    const data = toRequestBody(values, amount);
    if (operation !== null) update.mutate({ operationId: operation.id, data }, settled);
    else create.mutate({ accountId: account.id, data }, settled);
  };

  /** Удаление — кнопкой «Удалить» и «Повторить» после устранимого сбоя: тот же предохранитель, что у отправки формы. */
  const confirmDelete = (): void => {
    if (submitting.current || submitBlocked || operation === null) return;
    submitting.current = true;
    remove.mutate({ operationId: operation.id }, settled);
  };

  /**
   * «Отмена», Escape и касание затемнения. В подтверждении без окончательного отказа — возврат
   * к форме: окно не закрывается, показ снова переходит к форме (она оставалась смонтированной —
   * с введёнными до подтверждения значениями). Иначе — закрытие окна: после окончательного
   * отказа (404) — через `onUnavailable()` (фокус сразу на «Добавить операцию»: строка исчезнет
   * с ответом обновления, быть может, уже после возврата фокуса на неё), в остальных случаях —
   * через `onCancel()`.
   */
  const cancel = (): void => {
    if (pending) return;
    setFailure(null);
    if (view === 'delete' && failure?.failure.final !== true) {
      setView('form');
      return;
    }
    if (failure?.failure.final === true) onUnavailable();
    else onCancel();
  };

  const title =
    view === 'delete' ? DELETE_DIALOG_TITLE : editing ? EDIT_DIALOG_TITLE : CREATE_DIALOG_TITLE;

  return (
    <Modal
      open={open}
      title={title}
      centered
      closable={false}
      destroyOnHidden
      mask={{ closable: !pending }}
      keyboard={!pending}
      focusable={{ focusTriggerAfterClose: false }}
      footer={null}
      onCancel={cancel}
    >
      <OperationDialogContent
        key={contentGeneration}
        operation={operation}
        group={group}
        pending={pending}
        submitBlocked={submitBlocked}
        failure={failure}
        view={view}
        onViewChange={setView}
        onSubmit={submit}
        onDelete={confirmDelete}
        onCancel={cancel}
      />
    </Modal>
  );
}
