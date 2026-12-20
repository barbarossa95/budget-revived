import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import { UNEXPECTED_RESPONSE_MESSAGE, getErrorMessage, isApiError } from '../../shared/api/errors';
import { getGetAccountsQueryKey, postInvitesJoin } from '../../shared/api/generated';
import type { AccountResponse } from '../../shared/api/generated/model';

/**
 * Состояние присоединения: `joining` — запрос в полёте; `joined` — счёт получен (выполнен
 * переход на раздел «Счета»); `invalid` — 404 или 422; `own` — 409; `failed` — сеть, 5xx,
 * истёкшее время ожидания, иной код или ответ не по контракту (общий текст в `message`);
 * `retrying` — повтор в полёте: экран отказа остаётся, «Повторить» недоступна.
 */
export type JoinState =
  | { status: 'joining' }
  | { status: 'joined'; account: AccountResponse }
  | { status: 'invalid' }
  | { status: 'own' }
  | { status: 'failed'; message: string; retrying: boolean };

/** Состояние маршрута после присоединения: раздел «Счета» показывает уведомление с именем счёта. */
export interface JoinedLocationState {
  joinedAccount: { name: string };
}

/** Имя счёта из состояния маршрута (после присоединения) либо `null` — состояние иного вида. */
export const joinedAccountName = (state: unknown): string | null => {
  if (typeof state !== 'object' || state === null) return null;
  const name = (state as Partial<JoinedLocationState>).joinedAccount?.name;
  return typeof name === 'string' ? name : null;
};

/** Тело ответа 200 по контракту — счёт; иначе (`undefined`, не объект, без имени) — не читаемо. */
const asAccount = (data: unknown): AccountResponse | null => {
  if (typeof data !== 'object' || data === null) return null;
  const { id, name } = data as Partial<AccountResponse>;
  return typeof id === 'string' && typeof name === 'string' ? (data as AccountResponse) : null;
};

const failureState = (error: unknown): JoinState => {
  // 404 и 422 — негодный, отозванный или истёкший токен: экран «Ссылка недействительна или отозвана».
  if (isApiError(error, 404) || isApiError(error, 422)) return { status: 'invalid' };
  if (isApiError(error, 409)) return { status: 'own' };
  // 401 сюда попадает лишь запасным поведением: токен уже удалён точкой отправки, и экран
  // вот-вот заменит защита маршрутов. Прочее — общий текст без технических строк.
  return { status: 'failed', message: getErrorMessage(error), retrying: false };
};

/**
 * Поток присоединения по токену приглашения: один `POST /api/invites/join` на открытие маршрута
 * и ещё один на каждое нажатие «Повторить».
 *
 * Запрос — функция сгенерированного клиента из эффекта монтирования, а не запрос и не мутация
 * TanStack Query: запрос повторялся бы по политике повторов и обновлялся бы при возврате в
 * приложение, а колбэки мутации терялись бы при повторном монтировании в `StrictMode`.
 * Предохранитель `useRef` закрывает двойной вызов эффекта в `StrictMode` и двойное нажатие
 * «Повторить»; результат лежит в `useState`, поэтому повторное монтирование его не теряет.
 *
 * Успех: список счетов становится недействительным (всегда — присоединение состоялось, даже если
 * экран уже покинули) и открывается `/accounts` с именем счёта в состоянии маршрута; `replace`
 * убирает адрес с токеном из истории. Токен передаётся только телом запроса: на экране
 * и в консоли его нет.
 */
export function useInviteJoin(token: string): { state: JoinState; retry: () => void } {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [state, setState] = useState<JoinState>({ status: 'joining' });
  const inFlight = useRef(false);

  // Обработка ответа 200 — общая для первого запроса и повтора; состояние меняется только
  // в колбэках цепочки, поэтому эффект монтирования сам по себе рендеров не каскадирует.
  const onResponse = useCallback(
    (response: Awaited<ReturnType<typeof postInvitesJoin>>): void => {
      const account = asAccount(response.data);
      if (account === null) {
        setState({ status: 'failed', message: UNEXPECTED_RESPONSE_MESSAGE, retrying: false });
        return;
      }
      void queryClient.invalidateQueries({ queryKey: getGetAccountsQueryKey() });
      navigate('/accounts', { replace: true, state: { joinedAccount: { name: account.name } } });
      setState({ status: 'joined', account });
    },
    [queryClient, navigate],
  );

  // `queryClient` и `navigate` стабильны, поэтому отправка зависит только от токена: эффект
  // ниже выполняется один раз на каждый токен адреса.
  const send = useCallback((): void => {
    if (inFlight.current) return;
    inFlight.current = true;
    postInvitesJoin({ token })
      .then(onResponse, (error: unknown) => setState(failureState(error)))
      .finally(() => {
        inFlight.current = false;
      });
  }, [token, onResponse]);

  useEffect(() => {
    send();
  }, [send]);

  // Повтор: экран отказа остаётся на месте с недоступной «Повторить» — одно нажатие, один запрос.
  const retry = (): void => {
    if (inFlight.current || state.status !== 'failed') return;
    setState({ ...state, retrying: true });
    send();
  };

  return { state, retry };
}
