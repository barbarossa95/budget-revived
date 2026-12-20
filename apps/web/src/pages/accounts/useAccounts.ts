import { useQueryClient } from '@tanstack/react-query';

import {
  type DeleteAccountsByAccountIdMutationResult,
  type PatchAccountsByAccountIdMutationResult,
  type PostAccountsMutationResult,
  getGetAccountsQueryKey,
  useDeleteAccountsByAccountId,
  useGetAccounts,
  usePatchAccountsByAccountId,
  usePostAccounts,
} from '../../shared/api/generated';
import { isApiError } from '../../shared/api/errors';

/**
 * Список счетов раздела «Счета»: единственный владелец списка — кэш запросов по ключу
 * `['/api/accounts']`. Запрос — без опций: умолчания приложения и TanStack Query считают
 * данные устаревшими сразу, поэтому повторный заход в раздел и возврат в приложение
 * обновляют список, пока показаны ранее полученные строки.
 */
export const useAccounts = () => useGetAccounts();

/**
 * Колбэки вызывающего кода изменения (окна раздела) — свои действия до и после запроса
 * рядом с обновлением списка: сброс сообщения окна в начале отправки, сообщение об отказе,
 * закрытие окна после успеха.
 */
export interface MutationHooks<Data> {
  /** Начало каждой отправки, в том числе повтора. */
  onMutate?: () => void;
  onSuccess?: (data: Data) => void;
  onError?: (error: unknown) => void;
}

/**
 * Обновление списка — недействительность записи кэша: активный запрос перезапускается,
 * показанные строки на время обновления остаются. Ручной правки кэша нет: состав и порядок
 * списка знает только сервер. Результат не выбрасывается: неудачное обновление —
 * состояние запроса списка (`error` с прежними `data`), а не отказ мутации.
 */
const useRefreshHooks = <Data>(hooks: MutationHooks<Data>) => {
  const queryClient = useQueryClient();
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: getGetAccountsQueryKey() });
  };
  // Счёт, на который ушло изменение, больше не доступен пользователю — строка устарела.
  const refreshOnNotFound = (error: unknown): void => {
    if (isApiError(error, 404)) refresh();
  };
  return {
    onMutate: (): void => hooks.onMutate?.(),
    onSuccess: (data: Data): void => {
      refresh();
      hooks.onSuccess?.(data);
    },
    onError: (error: unknown): void => {
      refreshOnNotFound(error);
      hooks.onError?.(error);
    },
  };
};

/** Создание счёта; после ответа 201 список запрашивается заново. */
export const useCreateAccount = (hooks: MutationHooks<PostAccountsMutationResult> = {}) =>
  usePostAccounts({ mutation: useRefreshHooks(hooks) });

/** Переименование счёта (только владелец); после ответа 200 список запрашивается заново. */
export const useRenameAccount = (
  hooks: MutationHooks<PatchAccountsByAccountIdMutationResult> = {},
) => usePatchAccountsByAccountId({ mutation: useRefreshHooks(hooks) });

/** Удаление счёта (только владелец); после ответа 204 список запрашивается заново. */
export const useDeleteAccount = (
  hooks: MutationHooks<DeleteAccountsByAccountIdMutationResult> = {},
) => useDeleteAccountsByAccountId({ mutation: useRefreshHooks(hooks) });
