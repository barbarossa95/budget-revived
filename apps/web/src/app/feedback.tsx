import { CloseCircleFilled, ExclamationCircleFilled, LoadingOutlined } from '@ant-design/icons';

/*
 * Общие элементы обратной связи для экранов и диалогов приложения. Значки antd подписаны
 * по-английски для скринридеров (`aria-label="close-circle"`, `"loading"`) и скрыты от
 * вспомогательных технологий: состояние уже названо текстом — уведомлением или кнопкой.
 */

/** Значок уведомления об ошибке: `Alert type="error"` со свойством `showIcon`. */
export const ERROR_ALERT_ICON = <CloseCircleFilled aria-hidden />;

/** Значок предупреждающего уведомления: `Alert type="warning"` со свойством `showIcon`. */
export const WARNING_ALERT_ICON = <ExclamationCircleFilled aria-hidden />;

/**
 * Классы уведомления с действием («Повторить»). На широком экране действие стоит справа от текста,
 * на узком (все мобильные) переносится под текст отдельной строкой во всю ширину:
 * иначе текст сжимается до 3–4 строк рядом с кнопкой.
 */
export const ALERT_CLASS_NAMES = { root: 'app-alert', actions: 'app-alert__actions' } as const;

/**
 * Кнопка в состоянии «запрос в полёте» — значение свойства `loading` кнопки antd с заменённым
 * значком (у штатного английская подпись). Кнопка остаётся и `disabled`: индикатор показывает
 * ход запроса, а от повторного клика защищает блокировка.
 */
export const PENDING_LOADING = { icon: <LoadingOutlined aria-hidden /> };
