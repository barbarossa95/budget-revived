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
import { ApiError } from '../../shared/api/mutator';

/**
 * Запросы и изменения экрана счёта. Операции вкладок и итоги — записи кэша по ключам
 * сгенерированного клиента (`['/api/accounts/<id>/operations', { group }]`,
 * `['/api/accounts/<id>/balances']`); правок кэша по ответам изменений нет — порядок списков
 * и суммы итогов знает только сервер, поэтому после каждого ответа они запрашиваются заново.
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
  /** Коды ответа, после которых обновляется ещё и список счетов. */
  refreshAccountsOn: readonly number[];
}

/**
 * Колбэки изменения — строительный блок обёрток ниже; компоненты экрана вызывают их.
 *
 * | Ответ | Что запрашивается заново |
 * | --- | --- |
 * | успех (201, 200, 204) | списки всех вкладок — ключ без параметра группы — и итоги |
 * | отказ сервера (есть код ответа) | списки всех вкладок и итоги: операция могла измениться или исчезнуть |
 * | код из `refreshAccountsOn` (404 любого действия) | то же плюс список счетов: счёт или операция больше недоступны |
 *
 * Список счетов после успеха не обновляется — операции не меняют состав счетов. Список счетов
 * не пересекается с операциями и итогами: первые элементы ключей различны. Сетевой сбой ничего
 * не обновляет — сервер не ответил, изменять нечего.
 */
export const useOperationHooks = <Data>(
  accountId: string,
  hooks: MutationHooks<Data>,
  { refreshAccountsOn }: RefreshOptions,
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
      if (error instanceof ApiError && error.kind === 'http') refreshOperations();
      // 422 перехода список счетов не трогает: смена группы операции состав счетов
      // изменить не может.
      if (refreshAccountsOn.some((status) => isApiError(error, status))) refreshAccounts();
      hooks.onError?.(error);
    },
  };
};

/** Создание операции; после ответа 201 списки всех вкладок и итоги запрашиваются заново. */
export const useCreateOperation = (
  accountId: string,
  hooks: MutationHooks<PostAccountsByAccountIdOperationsMutationResult> = {},
) =>
  usePostAccountsByAccountIdOperations({
    mutation: useOperationHooks(accountId, hooks, { refreshAccountsOn: [404] }),
  });

/** Изменение операции; после ответа 200 списки всех вкладок и итоги запрашиваются заново. */
export const useUpdateOperation = (
  accountId: string,
  hooks: MutationHooks<PatchOperationsByOperationIdMutationResult> = {},
) =>
  usePatchOperationsByOperationId({
    mutation: useOperationHooks(accountId, hooks, { refreshAccountsOn: [404] }),
  });

/** Удаление операции; после ответа 204 списки всех вкладок и итоги запрашиваются заново. */
export const useDeleteOperation = (
  accountId: string,
  hooks: MutationHooks<DeleteOperationsByOperationIdMutationResult> = {},
) =>
  useDeleteOperationsByOperationId({
    mutation: useOperationHooks(accountId, hooks, { refreshAccountsOn: [404] }),
  });

/** Переход операции в следующую группу; после ответа 200 — то же, что у остальных действий. */
export const useTransitionOperation = (
  accountId: string,
  hooks: MutationHooks<PostOperationsByOperationIdTransitionMutationResult> = {},
) =>
  usePostOperationsByOperationIdTransition({
    mutation: useOperationHooks(accountId, hooks, { refreshAccountsOn: [404] }),
  });
