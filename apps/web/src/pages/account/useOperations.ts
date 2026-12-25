import { useQueryClient } from '@tanstack/react-query';

import { isApiError } from '../../shared/api/errors';
import {
  type DeleteOperationsByOperationIdMutationResult,
  type PatchOperationsByOperationIdMutationResult,
  type PostAccountsByAccountIdOperationsMutationResult,
  type PostOperationsByOperationIdTransitionMutationResult,
  getGetAccountsByAccountIdBalancesQueryKey,
  getGetAccountsByAccountIdOperationsQueryKey,
  getGetAccountsQueryKey,
  useDeleteOperationsByOperationId,
  useGetAccountsByAccountIdBalances,
  useGetAccountsByAccountIdOperations,
  usePatchOperationsByOperationId,
  usePostAccountsByAccountIdOperations,
  usePostOperationsByOperationIdTransition,
} from '../../shared/api/generated';
import type { OperationResponse } from '../../shared/api/generated/model';

/**
 * Запросы и изменения экрана счёта. Операции вкладок и итоги — записи кэша по ключам
 * сгенерированного клиента (`['/api/accounts/<id>/operations', { group }]`,
 * `['/api/accounts/<id>/balances']`); правок кэша по ответам изменений нет — порядок списков
 * и суммы итогов знает только сервер, поэтому после изменения операции они запрашиваются
 * заново (какие ответы ведут к обновлению — таблица `useOperationHooks`).
 */

/** Операции одной вкладки; у каждой группы своя запись кэша — ключ списка включает параметр. */
export const useAccountOperations = (accountId: string, group: OperationResponse['group']) =>
  useGetAccountsByAccountIdOperations(accountId, { group });

/** Итоги счёта — «Баланс» и «Прогноз»; суммы считает сервер. */
export const useAccountBalances = (accountId: string) =>
  useGetAccountsByAccountIdBalances(accountId);

/**
 * Колбэки вызывающего кода изменения (окно, строка) — свои действия до и после запроса
 * рядом с обновлением экрана: сброс уведомления в начале отправки, сообщение об отказе,
 * закрытие окна после успеха.
 */
export interface MutationHooks<Data> {
  /** Начало каждой отправки, в том числе повтора. */
  onMutate?: () => void;
  onSuccess?: (data: Data) => void;
  onError?: (error: unknown) => void;
}

interface RefreshOptions {
  /**
   * Коды отказа, после которых списки всех вкладок и итоги запрашиваются заново: 404 — у любого
   * действия, 422 — у перехода.
   */
  refreshOn: readonly number[];
}

/**
 * Колбэки изменения — строительный блок обёрток ниже; компоненты экрана вызывают их.
 *
 * | Ответ | Что запрашивается заново |
 * | --- | --- |
 * | успех (201, 200, 204) | списки всех вкладок — ключ без параметра группы — и итоги |
 * | отказ с кодом из `refreshOn` | то же: операция могла измениться или исчезнуть |
 * | отказ 404 | то же плюс список счетов: счёт или операция больше недоступны |
 * | прочий отказ (401, 413, 422 полей, 5xx, сетевой сбой) | ничего: сервер операцию не изменил |
 *
 * Список счетов после успеха не обновляется — операции не меняют состав счетов. Список счетов
 * не пересекается с операциями и итогами: первые элементы ключей различны. Обновление после
 * прочего отказа и не нужно: лишние запросы стояли бы за открытым окном с уведомлением,
 * а после 401 уходили бы в сеть непосредственно перед очисткой кэша.
 */
const useOperationHooks = <Data>(
  accountId: string,
  hooks: MutationHooks<Data>,
  { refreshOn }: RefreshOptions,
) => {
  const queryClient = useQueryClient();
  const refreshOperations = (): void => {
    // Префикс без параметра — все три вкладки: активная перезапрашивается сразу,
    // остальные помечаются устаревшими и читаются при открытии.
    void queryClient.invalidateQueries({
      queryKey: getGetAccountsByAccountIdOperationsQueryKey(accountId),
    });
    void queryClient.invalidateQueries({
      queryKey: getGetAccountsByAccountIdBalancesQueryKey(accountId),
    });
  };
  const refreshAccounts = (): void => {
    void queryClient.invalidateQueries({ queryKey: getGetAccountsQueryKey() });
  };
  return {
    onMutate: (): void => hooks.onMutate?.(),
    onSuccess: (data: Data): void => {
      refreshOperations();
      hooks.onSuccess?.(data);
    },
    onError: (error: unknown): void => {
      // Обновляют списки только отказы из `refreshOn`: операция могла измениться или исчезнуть.
      if (refreshOn.some((status) => isApiError(error, status))) refreshOperations();
      // Ответ 404 — счёт или операция больше недоступны: обновляется и список счетов. 422
      // перехода его не трогает: смена группы операции состав счетов изменить не может.
      if (isApiError(error, 404)) refreshAccounts();
      hooks.onError?.(error);
    },
  };
};

/**
 * Создание операции; после ответа 201 и после отказа 404 списки всех вкладок и итоги
 * запрашиваются заново, после 404 — ещё и список счетов.
 */
export const useCreateOperation = (
  accountId: string,
  hooks: MutationHooks<PostAccountsByAccountIdOperationsMutationResult> = {},
) =>
  usePostAccountsByAccountIdOperations({
    mutation: useOperationHooks(accountId, hooks, { refreshOn: [404] }),
  });

/**
 * Изменение операции; после ответа 200 и после отказа 404 списки всех вкладок и итоги
 * запрашиваются заново, после 404 — ещё и список счетов.
 */
export const useUpdateOperation = (
  accountId: string,
  hooks: MutationHooks<PatchOperationsByOperationIdMutationResult> = {},
) =>
  usePatchOperationsByOperationId({
    mutation: useOperationHooks(accountId, hooks, { refreshOn: [404] }),
  });

/**
 * Удаление операции; после ответа 204 и после отказа 404 списки всех вкладок и итоги
 * запрашиваются заново, после 404 — ещё и список счетов.
 */
export const useDeleteOperation = (
  accountId: string,
  hooks: MutationHooks<DeleteOperationsByOperationIdMutationResult> = {},
) =>
  useDeleteOperationsByOperationId({
    mutation: useOperationHooks(accountId, hooks, { refreshOn: [404] }),
  });

/**
 * Переход операции в следующую группу; после ответа 200 — то же, что у остальных действий.
 * После отказа 404 и 422 списки и итоги запрашиваются заново: операция исчезла либо её группа
 * уже изменилась; список счетов — только после 404.
 */
export const useTransitionOperation = (
  accountId: string,
  hooks: MutationHooks<PostOperationsByOperationIdTransitionMutationResult> = {},
) =>
  usePostOperationsByOperationIdTransition({
    mutation: useOperationHooks(accountId, hooks, { refreshOn: [404, 422] }),
  });
