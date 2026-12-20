/**
 * Ссылки-приглашения составляет клиент: сервер знает только токен. Токен подставляется
 * в адрес с кодированием — значение параметра запуска Telegram может быть любым.
 */

/** Веб-ссылка: `<origin>/join/<токен>` — маршрут присоединения в браузере. */
export const webInviteLink = (origin: string, token: string): string =>
  `${origin}/join/${encodeURIComponent(token)}`;

/** Прямая ссылка на Mini App: `https://t.me/<бот>/app?startapp=<токен>`. */
export const telegramInviteLink = (botUsername: string, token: string): string =>
  `https://t.me/${botUsername}/app?startapp=${encodeURIComponent(token)}`;

export interface InviteLinkOptions {
  /** Имя бота без `@`; `null` — веб-ссылка. */
  botUsername: string | null;
  /** Источник, с которого открыто приложение (`window.location.origin`). */
  origin: string;
}

/**
 * Единственная показываемая ссылка: Telegram-ссылка, когда задано имя бота, иначе веб-ссылка.
 */
export const inviteLinkFor = (token: string, { botUsername, origin }: InviteLinkOptions): string =>
  botUsername === null ? webInviteLink(origin, token) : telegramInviteLink(botUsername, token);
