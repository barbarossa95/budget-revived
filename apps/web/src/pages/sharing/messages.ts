import { getErrorMessage, isApiError, isServerFailure } from '../../shared/api/errors';
import {
  ACCOUNT_UNAVAILABLE_MESSAGE,
  type DialogFailure,
  membersActionLabel,
} from '../accounts/messages';

/*
 * Тексты окна «Участники счёта «…»». Буквальные строки заданы спецификацией: приложение
 * на русском, технические строки наружу не передаются. Общие кнопки («Отмена», «Удалить»,
 * «Повторить») и сообщение о недоступном счёте — те же, что у остальных окон раздела «Счета»;
 * общие сообщения об ошибках запроса — из `shared/api/errors`.
 */

/** Заголовок окна совпадает с доступным именем действия, которое его открывает. */
export const membersDialogTitle = (name: string): string => membersActionLabel(name);

/** Список участников. */
export const MEMBERS_LOADING_MESSAGE = 'Загружаем участников…';
export const OWNER_LABEL = 'Владелец';
export const MEMBER_LABEL = 'Участник';
/** Доступное имя действия включает имя участника (имена могут совпадать). */
export const removeMemberActionLabel = (name: string): string => `Удалить участника «${name}»`;

/** Подтверждение удаления участника. */
export const REMOVE_MEMBER_TITLE = 'Удалить участника';
export const removeMemberConfirmation = (name: string): string =>
  `Удалить участника «${name}»? Доступ к счёту будет закрыт.`;
/** Добавляется к тексту подтверждения, когда у счёта есть активные приглашения. */
export const REMOVE_MEMBER_REVOKES_INVITES_MESSAGE =
  'Действующие приглашения счёта будут отозваны — тем, кто ещё не присоединился по ссылке, понадобятся новые ссылки.';
export const MEMBER_ALREADY_REMOVED_MESSAGE = 'Этот участник уже удалён из счёта.';
export const OWNER_ONLY_MESSAGE = 'Управлять участниками счёта может только его владелец.';

/** Создание приглашения и вид ссылки. */
export const CREATE_INVITE_ACTION = 'Пригласить по ссылке';
export const INVITES_LIMIT_MESSAGE =
  'Слишком много активных приглашений. Отзовите одно из существующих.';
export const INVITE_LINK_TITLE = 'Ссылка приглашения';
export const INVITE_LINK_WARNING =
  'Ссылка показывается только один раз. Скопируйте её сейчас: позже показать её снова будет нельзя.';
export const inviteValidUntil = (moment: string): string => `Ссылка действует до ${moment}`;
export const COPY_LINK_ACTION = 'Скопировать';
export const LINK_COPIED_MESSAGE = 'Ссылка скопирована';
export const COPY_FAILED_MESSAGE =
  'Не удалось скопировать ссылку. Выделите её и скопируйте вручную.';
export const DONE_BUTTON = 'Готово';

/** Список активных приглашений. */
export const INVITES_LOADING_MESSAGE = 'Загружаем приглашения…';
export const INVITES_HEADING = 'Приглашения';
export const inviteCreatedAt = (moment: string): string => `Создано ${moment}`;
export const inviteExpiresAt = (moment: string): string => `Действует до ${moment}`;
export const NO_INVITES_MESSAGE = 'Активных приглашений нет.';
/** Доступное имя действия включает момент создания: в списке нет ни имён, ни ссылок. */
export const revokeInviteActionLabel = (moment: string): string =>
  `Отозвать приглашение, созданное ${moment}`;
export const INVITE_ALREADY_REVOKED_MESSAGE = 'Это приглашение уже отозвано или истекло.';

export const CLOSE_BUTTON = 'Закрыть';

/** Запрос, который окно отправило, когда ответ был отклонён. */
export type SharingAction =
  'load-members' | 'load-invites' | 'create-invite' | 'revoke-invite' | 'remove-member';

/** Сообщение об отказе в окне: текст, поведение кнопок и блокировка действий владельца. */
export interface SharingFailure extends DialogFailure {
  /**
   * Действия владельца в окне недоступны до закрытия: счёт больше недоступен, право
   * управления потеряно.
   */
  ownerBlocked: boolean;
}

/**
 * Как показать в окне отказ запроса.
 *
 * Сетевой сбой (в том числе истёкшее время ожидания) и ответ 5xx — общее сообщение
 * с «Повторить». Иначе — по действию: чтение списка и создание приглашения: 404 — счёт больше
 * недоступен; создание: 409 — предел активных приглашений; отзыв: 404 — приглашение уже
 * отозвано или истекло; удаление участника: 404 — участник уже удалён (окончательный отказ
 * для «Удалить»). 403 — право управления потеряно: окончательный отказ для любого изменения,
 * действия владельца блокируются. 401 — `null`: токен удаляет точка отправки, окно вот-вот
 * заменит экран входа. Прочее — запасное сообщение. Код состояния и `detail` наружу
 * не передаются.
 */
export const getSharingFailure = (error: unknown, action: SharingAction): SharingFailure | null => {
  if (isApiError(error, 401)) return null;
  if (isApiError(error, 403)) {
    return { text: OWNER_ONLY_MESSAGE, retry: false, final: true, ownerBlocked: true };
  }
  if (isApiError(error, 404)) {
    switch (action) {
      case 'create-invite':
        return { text: ACCOUNT_UNAVAILABLE_MESSAGE, retry: false, final: true, ownerBlocked: true };
      case 'revoke-invite':
        return {
          text: INVITE_ALREADY_REVOKED_MESSAGE,
          retry: false,
          final: false,
          ownerBlocked: false,
        };
      case 'remove-member':
        return {
          text: MEMBER_ALREADY_REMOVED_MESSAGE,
          retry: false,
          final: true,
          ownerBlocked: false,
        };
      default:
        return {
          text: ACCOUNT_UNAVAILABLE_MESSAGE,
          retry: false,
          final: false,
          ownerBlocked: false,
        };
    }
  }
  if (isApiError(error, 409) && action === 'create-invite') {
    return { text: INVITES_LIMIT_MESSAGE, retry: false, final: false, ownerBlocked: false };
  }
  return {
    text: getErrorMessage(error),
    retry: isServerFailure(error),
    final: false,
    ownerBlocked: false,
  };
};
