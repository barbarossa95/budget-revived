import { useQueryClient } from '@tanstack/react-query';
import { Alert, Button } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { PageTitle } from '../../app/PageTitle';
import { ALERT_CLASS_NAMES, ERROR_ALERT_ICON } from '../../app/feedback';
import { isApiError } from '../../shared/api/errors';
import { getGetAccountsQueryKey } from '../../shared/api/generated';
import type {
  AccountResponse,
  OperationResponse,
  OperationTransitionRequest,
} from '../../shared/api/generated/model';
import { RETRY_LABEL } from '../accounts/messages';
import { AccountHeader } from './AccountHeader';
import { GroupTabs, OPERATIONS_PANEL_ID, operationTabId } from './GroupTabs';
import { OperationDialog } from './OperationDialog';
import { OperationsList } from './OperationsList';
import { DEFAULT_GROUP, isOperationGroup } from './operationGroups';
import {
  ADD_OPERATION_ACTION,
  BACK_TO_ACCOUNTS,
  CLOSE_ACTION,
  TRANSITION_FAILED_TITLE,
  getOperationFailure,
} from './messages';
import { useAccountBalances, useAccountOperations, useTransitionOperation } from './useOperations';

/** Ушедший запрос перехода — операция и цель: по нему «Повторить» повторяет тот же переход. */
interface TransitionAttempt {
  operationId: string;
  to: OperationTransitionRequest['to'];
}

/** Сбой перехода: ушедший запрос и ошибка ответа. */
interface TransitionFailure extends TransitionAttempt {
  error: unknown;
}

/** Открытое окно операции и элемент, открывший его (`null` — окно закрыто). */
interface DialogState {
  /** Создание (кнопка «Добавить операцию») или изменение (строка операции). */
  kind: 'create' | 'edit';
  trigger: HTMLElement;
}

/** Куда вернуть фокус после закрытия окна. */
interface FocusTarget {
  trigger: HTMLElement | null;
  /** На кнопку «Добавить операцию», а не на открывший элемент. */
  toCreate: boolean;
}

/**
 * Найденный счёт: `AccountPage` монтирует экран только для счёта из ответа списка, поэтому
 * все запросы экрана (итоги, операции) адресованы существующему счёту. Ссылка «К счетам» —
 * над именем счёта, единственным `h1` экрана: подписи итогов, названия вкладок и заголовки
 * окон — обычный текст. Под именем — итоги, вкладки групп и панель активной вкладки
 * со списком операций; в конце содержимого — кнопка «Добавить операцию».
 *
 * Активная вкладка — состояние адреса, а не компонента: параметр `group` (`purchased`,
 * `planned`, `candidate`); отсутствующее или негодное значение открывает «Куплено». Нажатие
 * вкладки заменяет запись истории (`replace`): адрес отражает вкладку — прямая ссылка
 * и перезагрузка открывают ту же, — а «назад» ведёт к списку счетов, а не перебирает вкладки.
 *
 * Переходы одним нажатием — кнопки перехода в строках списка: нажатие такой кнопки и «Повторить»
 * идут через один `mutate` (`useTransitionOperation`) — один переход за раз: пока он в полёте,
 * кнопки перехода всех строк недоступны; сбой ответа показывает уведомление над списком.
 *
 * Окно операции (создание, изменение и удаление) открывается кнопкой «Добавить операцию»
 * и строкой операции; состояние окна — только состояние компонента.
 */
export function AccountScreen({ account }: { account: AccountResponse }) {
  const [params, setSearchParams] = useSearchParams();
  const requestedGroup = params.get('group');
  const group = isOperationGroup(requestedGroup) ? requestedGroup : DEFAULT_GROUP;

  // Доступ отозван при открытом экране: операции или итоги счёта отвечают 404 — счёт стал
  // недоступен, как и несуществующий. Ответ 404 объявляет список счетов недействительным:
  // обновлённый ответ без счёта показывает `AccountPage` «Счёт не найден», и экран
  // размонтируется. Запросы итогов и операций здесь те же, что читают `AccountHeader`
  // и `OperationsList` (один ключ кэша): новых обращений к сети они не добавляют.
  const queryClient = useQueryClient();
  const balances = useAccountBalances(account.id);
  const operations = useAccountOperations(account.id, group);
  useEffect(() => {
    if (!isApiError(operations.error, 404) && !isApiError(balances.error, 404)) return;
    void queryClient.invalidateQueries({ queryKey: getGetAccountsQueryKey() });
  }, [operations.error, balances.error, queryClient]);

  // Сбой перехода — уведомление над списком (`OperationsList` получает его слотом). Начало любого
  // перехода (в том числе повтора), успех и смена вкладки сбрасывают его: пока запрос в полёте,
  // уведомления на экране нет, новый переход закрывает сообщение прежнего сбоя, а смена вкладки
  // начинает другое действие — строка операции, к которой относилось уведомление, на новой
  // вкладке может отсутствовать; ошибка ответа ставит уведомление заново.
  //
  // Колбэки изменения получают только ошибку (состав `MutationHooks`), а «Повторить» нужен ушедший
  // запрос — операция и цель. Поэтому нажатие запоминает запрос в ссылке: она читается в момент
  // отказа и не зависит от того, каким рендером создан колбэк.
  const [transitionFailure, setTransitionFailure] = useState<TransitionFailure | null>(null);
  const transitionAttempt = useRef<TransitionAttempt | null>(null);
  const transition = useTransitionOperation(account.id, {
    onMutate: () => setTransitionFailure(null),
    onSuccess: () => setTransitionFailure(null),
    onError: (error: unknown) => {
      const attempt = transitionAttempt.current;
      if (attempt !== null) setTransitionFailure({ ...attempt, error });
    },
  });

  // Предохранитель от повторной отправки: работает сразу после первого вызова, не дожидаясь
  // повторного рендера с заблокированной кнопкой (двойной клик). Через него идут и кнопка
  // строки, и «Повторить» — обе отправляют тот же переход. Пока переход в полёте, кнопки
  // перехода всех строк недоступны (`transitionsBlocked` списка): предохранитель остаётся
  // страховкой на время до повторного рендера.
  const transitioning = useRef(false);

  /** Переход операции в цель `to` — кнопкой строки или повтором после сбоя. */
  const runTransition = (operationId: string, to: OperationTransitionRequest['to']): void => {
    if (transitioning.current) return;
    transitioning.current = true;
    transitionAttempt.current = { operationId, to };
    transition.mutate(
      { operationId, data: { to } },
      {
        onSettled: () => {
          transitioning.current = false;
        },
      },
    );
  };

  // Окно операции: открыто — `dialog` с открывшим элементом. Операция окна переживает закрытие:
  // пока окно закрывается анимацией, его содержимое остаётся прежним (заголовок и вид не меняются
  // на создание, содержимое не читает отсутствующую операцию), а не сменяется на другой режим.
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [dialogOperation, setDialogOperation] = useState<OperationResponse | null>(null);
  const focusTarget = useRef<FocusTarget | null>(null);

  // Закрытие окна: запоминается цель возврата фокуса, а сам фокус ставит эффект ниже —
  // после коммита закрытия. Синхронный `.focus()` в обработчике запрещён: в браузере окно
  // держит ловушку фокуса, и она вернула бы фокус в закрывающееся окно — там он и потерялся бы.
  const closeDialog = (toCreate = false): void => {
    focusTarget.current = { trigger: dialog?.trigger ?? null, toCreate };
    setDialog(null);
  };

  // После коммита закрытия ловушка фокуса уже не активна: фокус — на открывший элемент, а если
  // его просят заменить или он уже удалён из документа (строка после удаления, перехода,
  // обновления), — на кнопку «Добавить операцию». Цель вычисляется в момент возврата, а не
  // нажатия. Замену просят после удаления, после окончательного отказа (404) и после изменения,
  // которое уводит строку в другую вкладку: обновление списка размонтирует кнопку строки.
  useEffect(() => {
    if (dialog !== null) return;
    const target = focusTarget.current;
    if (target === null) return;
    focusTarget.current = null;
    const trigger = target.trigger;
    const element =
      target.toCreate || trigger === null || !trigger.isConnected ? addButtonRef.current : trigger;
    element?.focus();
  }, [dialog]);

  /**
   * Операция сохранена из окна (создана или изменена): уведомление о сбое перехода сбрасывается
   * успешным сохранением — списки вот-вот покажут актуальные строки. Созданная операция видна
   * только во вкладке своей группы: если группа отличается от активной, вкладка переключается
   * на неё (той же заменой адреса, что и нажатие вкладки).
   *
   * Изменённая операция другой группы уходит из активной вкладки: кнопка её строки исчезнет
   * с ответом обновления списка, поэтому фокус после закрытия — на «Добавить операцию».
   */
  const savedFromDialog = (saved: OperationResponse): void => {
    setTransitionFailure(null);
    const movesToAnotherTab = saved.group !== group;
    if (dialog?.kind === 'create' && movesToAnotherTab) {
      setSearchParams({ group: saved.group }, { replace: true });
    }
    closeDialog(dialog?.kind === 'edit' && movesToAnotherTab);
  };

  /**
   * Операция удалена из окна: уведомление о сбое перехода сбрасывается, как после любого
   * успешного сохранения. Фокус — на «Добавить операцию»: строки, открывшей окно, больше нет.
   */
  const deletedFromDialog = (): void => {
    setTransitionFailure(null);
    closeDialog(true);
  };

  // 401 собственного сообщения не имеет: токен удаляет точка отправки, экран вот-вот заменит
  // защита маршрутов. Текст и наличие «Повторить» — по таблице отказов (`getOperationFailure`).
  const transitionFailureInfo =
    transitionFailure === null ? null : getOperationFailure(transitionFailure.error, 'transition');
  const transitionNotice =
    transitionFailure !== null && transitionFailureInfo !== null ? (
      <Alert
        type="error"
        role="alert"
        showIcon
        icon={ERROR_ALERT_ICON}
        className="operation-transition-alert"
        title={TRANSITION_FAILED_TITLE}
        description={transitionFailureInfo.text}
        action={
          // «Повторить» — только для сбоя, который устраняется повтором того же запроса (нет
          // связи, 5xx). После 404 и 422 списки уже обновлены — повторять нечего, уведомление
          // закрывает «Закрыть».
          transitionFailureInfo.retry ? (
            <Button
              onClick={() => {
                const { operationId, to } = transitionFailure;
                runTransition(operationId, to);
              }}
              disabled={transition.isPending}
            >
              {RETRY_LABEL}
            </Button>
          ) : (
            <Button onClick={() => setTransitionFailure(null)}>{CLOSE_ACTION}</Button>
          )
        }
        classNames={ALERT_CLASS_NAMES}
      />
    ) : null;

  return (
    <section aria-labelledby="account-title">
      {/* Назад — обычная ссылка, не кнопка: это навигация, она открывается и удержанием, и в новой вкладке. */}
      <Link to="/accounts" className="account-back">
        {BACK_TO_ACCOUNTS}
      </Link>
      <PageTitle id="account-title">{account.name}</PageTitle>
      <AccountHeader account={account} />
      <GroupTabs
        active={group}
        onChange={(next) => {
          // Смена вкладки начинает другое действие: уведомление о сбое перехода относится
          // к списку прежней вкладки.
          setTransitionFailure(null);
          setSearchParams({ group: next }, { replace: true });
        }}
      />
      <div role="tabpanel" id={OPERATIONS_PANEL_ID} aria-labelledby={operationTabId(group)}>
        {/* Нажатие строки передаёт операцию и саму кнопку строки (открывший элемент окна):
            окно изменения открывается с полями этой операции. */}
        <OperationsList
          account={account}
          group={group}
          onEdit={(operation, trigger) => {
            setDialogOperation(operation);
            setDialog({ kind: 'edit', trigger });
          }}
          notice={transitionNotice}
          onTransition={(operation, to) => runTransition(operation.id, to)}
          // Ход перехода — только в строке ушедшей операции (индикатор); пока переход в полёте,
          // недоступны кнопки перехода всех строк — один переход за раз.
          isTransitionPending={(operation) =>
            transition.isPending && transition.variables?.operationId === operation.id
          }
          transitionsBlocked={transition.isPending}
        />
      </div>
      {/*
        Кнопка создания — один и тот же элемент во всех состояниях вкладки (загрузка, ошибка,
        пусто, список), в конце содержимого, в зоне большого пальца: окно блокирует страницу,
        вкладку при открытом окне не переключить, поэтому цель возврата фокуса всегда существует.
      */}
      <Button
        ref={addButtonRef}
        type="dashed"
        block
        className="account-add-operation"
        onClick={(event) => {
          setDialogOperation(null);
          setDialog({ kind: 'create', trigger: event.currentTarget });
        }}
      >
        {ADD_OPERATION_ACTION}
      </Button>
      <OperationDialog
        open={dialog !== null}
        account={account}
        group={group}
        operation={dialogOperation}
        onCancel={() => closeDialog()}
        onSubmitted={savedFromDialog}
        onDeleted={deletedFromDialog}
        onUnavailable={() => closeDialog(true)}
      />
    </section>
  );
}
