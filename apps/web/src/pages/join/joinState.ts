/*
 * Состояние маршрута после присоединения — контракт между потоком присоединения
 * (`useInviteJoin`: открывает `/accounts` с именем счёта в состоянии маршрута) и разделом
 * «Счета» (`AccountsPage`: один раз показывает уведомление и заменяет запись истории),
 * а также признак самого маршрута присоединения (нужен оболочке — уход нижней навигацией).
 * Нейтральный модуль: раздел не импортирует поток, поток — раздел.
 */

/** Состояние маршрута, с которым открывается раздел «Счета» после присоединения. */
interface JoinedLocationState {
  joinedAccount: { name: string };
}

/** Состояние маршрута после присоединения к счёту с данным именем. */
export const joinedLocationState = (name: string): JoinedLocationState => ({
  joinedAccount: { name },
});

/** Имя счёта из состояния маршрута (после присоединения) либо `null` — состояние иного вида. */
export const joinedAccountName = (state: unknown): string | null => {
  if (typeof state !== 'object' || state === null) return null;
  const name = (state as Partial<JoinedLocationState>).joinedAccount?.name;
  return typeof name === 'string' ? name : null;
};

/** Начало адреса маршрута присоединения (`/join/<токен>`). */
const JOIN_PATH_PREFIX = '/join/';

/** Открыт ли маршрут присоединения по ссылке (экран ожидания или исхода). */
export const isJoinPath = (pathname: string): boolean => pathname.startsWith(JOIN_PATH_PREFIX);
