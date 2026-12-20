import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { isApiError } from '../../shared/api/errors';
import {
  type DeleteAccountsByAccountIdInvitesByInviteIdMutationResult,
  type DeleteAccountsByAccountIdMembersByUserIdMutationResult,
  type PostAccountsByAccountIdInvitesMutationResult,
  getGetAccountsByAccountIdInvitesQueryKey,
  getGetAccountsByAccountIdMembersQueryKey,
  getGetAccountsQueryKey,
  usePostAccountsByAccountIdInvites,
  useDeleteAccountsByAccountIdInvitesByInviteId,
  useDeleteAccountsByAccountIdMembersByUserId,
  useGetAccountsByAccountIdInvites,
  useGetAccountsByAccountIdMembers,
} from '../../shared/api/generated';
import { ApiError } from '../../shared/api/mutator';

/**
 * Запросы и изменения окна «Участники счёта «…»». Списки — записи кэша по ключам
 * сгенерированного клиента (`['/api/accounts/<id>/members']`, `['/api/accounts/<id>/invites']`);
 * правки кэша по ответам нет — состав и порядок списков знает только сервер.
 */

interface SharingQueryOptions {
  accountId: string;
  /** Запрос отправляется только при открытом окне. */
  enabled: boolean;
}

/**
 * Участники счёта — владельцу и участнику. Если счёт больше недоступен (404) или право
 * потеряно (403), список счетов обновляется: строка счёта устарела.
 */
export const useAccountMembers = ({ accountId, enabled }: SharingQueryOptions) => {
  const queryClient = useQueryClient();
  const members = useGetAccountsByAccountIdMembers(accountId, { query: { enabled } });
  const { error } = members;
  useEffect(() => {
    if (isApiError(error, 404) || isApiError(error, 403)) {
      void queryClient.invalidateQueries({ queryKey: getGetAccountsQueryKey() });
    }
  }, [error, queryClient]);
  return members;
};

/** Активные приглашения — только владельцу (участнику сервер ответил бы 403). */
export const useAccountInvites = ({ accountId, enabled }: SharingQueryOptions) =>
  useGetAccountsByAccountIdInvites(accountId, { query: { enabled } });

/** Колбэки изменения окна: вызывающий код сбрасывает сообщение, закрывает окно или показывает отказ. */
export interface SharingMutationHooks<Data, Variables> {
  /** Начало каждой отправки, в том числе повтора. */
  onMutate?: () => void;
  onSuccess?: (data: Data) => void;
  /** Отказ с параметрами отправленного запроса — их же повторит «Повторить». */
  onError?: (error: unknown, variables: Variables) => void;
}

/**
 * Списки после ответа сервера запрашиваются заново:
 *
 * | Действие | Списки после успеха |
 * | --- | --- |
 * | создание приглашения (201) | приглашения |
 * | отзыв приглашения (204) | приглашения |
 * | удаление участника (204) | участники и приглашения — сервер отзывает все действующие приглашения |
 *
 * После отказа сервера (ответ с кодом) списки того же действия обновляются тоже: они могли
 * измениться (409 — предел достигнут, 404 — счёт, приглашение или участник недоступны).
 * После 404 и 403 обновляется ещё и список счетов: счёт или участник больше недоступны,
 * право управления потеряно. Сетевой сбой ничего не меняет — обновлять нечего.
 */
const useSharingHooks = <Data, Variables>(
  hooks: SharingMutationHooks<Data, Variables>,
  refreshLists: () => void,
) => {
  const queryClient = useQueryClient();
  const refreshAccounts = (): void => {
    void queryClient.invalidateQueries({ queryKey: getGetAccountsQueryKey() });
  };
  return {
    onMutate: (): void => hooks.onMutate?.(),
    onSuccess: (data: Data): void => {
      refreshLists();
      hooks.onSuccess?.(data);
    },
    onError: (error: unknown, variables: Variables): void => {
      if (error instanceof ApiError && error.kind === 'http') refreshLists();
      if (isApiError(error, 404) || isApiError(error, 403)) refreshAccounts();
      hooks.onError?.(error, variables);
    },
  };
};

const useRefresh = (queryKeys: readonly (readonly unknown[])[]) => {
  const queryClient = useQueryClient();
  return (): void => {
    for (const queryKey of queryKeys) {
      void queryClient.invalidateQueries({ queryKey: [...queryKey] });
    }
  };
};

type CreateInviteVariables = { accountId: string };
type RevokeInviteVariables = { accountId: string; inviteId: string };
type RemoveMemberVariables = { accountId: string; userId: string };

/**
 * Создание приглашения (только владелец); после ответа 201 список приглашений запрашивается
 * заново. `gcTime: 0`: ответ 201 — единственный, где есть токен, — не задерживается в кэше
 * мутаций после `reset()` (умолчание держало бы его 5 минут).
 */
export const useCreateInvite = (
  accountId: string,
  hooks: SharingMutationHooks<
    PostAccountsByAccountIdInvitesMutationResult,
    CreateInviteVariables
  > = {},
) => {
  const refresh = useRefresh([getGetAccountsByAccountIdInvitesQueryKey(accountId)]);
  return usePostAccountsByAccountIdInvites({
    mutation: { ...useSharingHooks(hooks, refresh), gcTime: 0 },
  });
};

/** Отзыв приглашения (только владелец); после ответа 204 список приглашений запрашивается заново. */
export const useRevokeInvite = (
  accountId: string,
  hooks: SharingMutationHooks<
    DeleteAccountsByAccountIdInvitesByInviteIdMutationResult,
    RevokeInviteVariables
  > = {},
) =>
  useDeleteAccountsByAccountIdInvitesByInviteId({
    mutation: useSharingHooks(
      hooks,
      useRefresh([getGetAccountsByAccountIdInvitesQueryKey(accountId)]),
    ),
  });

/** Удаление участника (только владелец); после ответа 204 обновляются оба списка. */
export const useRemoveMember = (
  accountId: string,
  hooks: SharingMutationHooks<
    DeleteAccountsByAccountIdMembersByUserIdMutationResult,
    RemoveMemberVariables
  > = {},
) =>
  useDeleteAccountsByAccountIdMembersByUserId({
    mutation: useSharingHooks(
      hooks,
      useRefresh([
        getGetAccountsByAccountIdMembersQueryKey(accountId),
        getGetAccountsByAccountIdInvitesQueryKey(accountId),
      ]),
    ),
  });
