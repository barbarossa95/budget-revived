import {
  expandViewport,
  init,
  isTMA,
  miniApp,
  retrieveLaunchParams,
  retrieveRawInitData,
} from '@telegram-apps/sdk';

/**
 * Единственный модуль приложения, который обращается к среде Telegram через официальный
 * SDK `@telegram-apps/sdk`; импорт пакетов SDK в остальном коде запрещён линтером
 * (см. `eslint.config.js`). Вне Telegram все функции возвращают «пусто» (`null` или ничего).
 *
 * Любое исключение SDK гасится здесь: мост не обязателен для работы приложения, и его
 * ошибка не должна уводить приложение в границу ошибок.
 */

/** Мост уже запущен в этом запуске приложения (повторный запуск ничего не добавляет). */
let initialised = false;

/**
 * Запускает мост, если приложение открыто в Telegram, и выполняет минимальный жизненный
 * цикл: `init` → `ready` (скрыть плейсхолдер Telegram) → `expand` (раскрыть окно на всю
 * высоту). Вне Telegram ничего не делает. Идемпотентна.
 */
export function initTelegramBridge(): void {
  if (initialised) return;
  try {
    if (!isTMA()) return;
    initialised = true;
    // Канал стилей Telegram — это тема оболочки, вне объёма приложения: стили не принимаются.
    init({ acceptCustomStyles: false });
    miniApp.ready.ifAvailable();
    expandViewport.ifAvailable();
  } catch {
    // Мост не обязателен для работы: приложение продолжит как без Telegram.
  }
}

/**
 * Сырые данные входа (`initData`) в том виде, в каком их передал Telegram, либо `null` —
 * вне Telegram, без данных или при ошибке моста. Строка не разбирается и не меняется:
 * подпись проверяет API.
 */
export function getTelegramInitData(): string | null {
  try {
    return isTMA() ? (retrieveRawInitData() ?? null) : null;
  } catch {
    return null;
  }
}

/**
 * Параметр запуска — токен приглашения из прямой ссылки `https://t.me/<бот>/app?startapp=<…>`,
 * с которой открыли Mini App, либо `null`: вне Telegram, без параметра или при ошибке моста.
 *
 * Не зависит от `init()`: параметры запуска читаются тем же способом, каким их находит
 * `isTMA()` (адрес, запись навигации, `sessionStorage`), поэтому значение доступно уже при
 * первом рендере. Основной источник — `tgWebAppStartParam`; если его нет — `start_param`
 * разобранных данных входа. Строка не меняется: негодный токен отвергает сервер.
 */
export function getTelegramStartParam(): string | null {
  try {
    if (!isTMA()) return null;
    const params = retrieveLaunchParams();
    // SDK типизирует разобранные данные входа обобщённо — строку отбираем в рантайме.
    const fromInitData: unknown = params.tgWebAppData?.startParam;
    if (params.tgWebAppStartParam) return params.tgWebAppStartParam;
    return typeof fromInitData === 'string' && fromInitData !== '' ? fromInitData : null;
  } catch {
    return null;
  }
}
