/**
 * Память об обработанном параметре запуска: значение последнего параметра, по которому уже
 * выполнен переход на маршрут присоединения. Хранится в `sessionStorage` — живёт, пока живёт
 * окно WebView Telegram (перезагрузки его сохраняют), а новое открытие Mini App начинает
 * новую сессию.
 *
 * Запись выполняется в момент перехода — до запроса, поэтому перезагрузка и повторный рендер
 * не выполняют присоединение повторно. Недоступность хранилища не падает: значение держится
 * в памяти модуля до перезагрузки страницы, после неё обработка параметра повторяется.
 */

export const HANDLED_START_PARAM_KEY = 'budgen.handled_start_param';

/**
 * Запас в памяти — пока `sessionStorage` недоступен; после успешной записи снимается.
 * Читается прежде хранилища: если запись не удалась, в хранилище осталось старое значение,
 * а актуальное — здесь.
 */
let memoryFallback: string | null = null;

/** Обработанный параметр запуска или `null`, если его не было. */
export const handledStartParam = (): string | null => {
  if (memoryFallback !== null) return memoryFallback;
  try {
    return window.sessionStorage.getItem(HANDLED_START_PARAM_KEY);
  } catch {
    return null;
  }
};

/** Запоминает обработанный параметр, заменяя прежний. */
export const rememberStartParam = (token: string): void => {
  memoryFallback = token;
  try {
    window.sessionStorage.setItem(HANDLED_START_PARAM_KEY, token);
    memoryFallback = null;
  } catch {
    // Хранилище недоступно (запрет хранения, переполнение): значение держим в памяти.
  }
};
