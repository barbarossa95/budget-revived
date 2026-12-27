/**
 * Ссылки-приглашения составляет клиент: сервер знает только токен. Приложение — обычное
 * веб-приложение, поэтому ссылка всегда ведёт на источник, с которого оно открыто: она
 * работает в любом браузере, включая встроенный браузер Telegram.
 */

/**
 * Веб-ссылка: `<origin>/join/<токен>` — маршрут присоединения в браузере. Токен кодируется:
 * по контракту служебных символов URL в нём нет, и кодирование ничего не меняет, — но адрес
 * остаётся корректным и при любом ином значении ответа.
 */
export const webInviteLink = (origin: string, token: string): string =>
  `${origin}/join/${encodeURIComponent(token)}`;

export interface InviteLinkOptions {
  /** Источник, с которого открыто приложение (`window.location.origin`). */
  origin: string;
}

/** Единственная показываемая ссылка — веб-адрес источника. */
export const inviteLinkFor = (token: string, { origin }: InviteLinkOptions): string =>
  webInviteLink(origin, token);
