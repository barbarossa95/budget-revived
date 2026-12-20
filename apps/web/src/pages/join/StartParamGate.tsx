import { useEffect, useRef, useState } from 'react';
import { Outlet, useNavigate } from 'react-router';

import { getTelegramStartParam } from '../../shared/telegram/telegramBridge';
import { handledStartParam, rememberStartParam } from './startParamMemory';

/** Адрес маршрута присоединения для токена: произвольное значение параметра кодируется. */
export const joinPath = (token: string): string => `/join/${encodeURIComponent(token)}`;

/**
 * Макет между защитой маршрутов и оболочкой: после подтверждения сессии один раз решает,
 * запущено ли Mini App с параметром прямой ссылки-приглашения (`startapp=<токен>`).
 *
 * Параметр читается при монтировании (он не зависит от `init()` моста) — макет монтируется
 * только с подтверждённой сессией, то есть обработка происходит «после входа». Нет параметра
 * или он уже записан в памяти (`handledStartParam`) — `<Outlet/>`. Иначе эффект под
 * предохранителем `useRef` (двойной вызов в `StrictMode`) сначала запоминает параметр
 * в `sessionStorage` — до запроса, поэтому перезагрузка и повторный рендер не выполняют
 * присоединение повторно, — затем заменяет адрес на `/join/<токен>`, где работает тот же
 * поток присоединения, что и по веб-ссылке.
 *
 * Пока параметр не записан в память (один кадр — до первого эффекта), макет рисует ничего:
 * экран «Выполняется вход…» вошедшему показывать нельзя, а мигать разделом под переходом
 * незачем. Запись и переход выполняются в одном эффекте, поэтому следующий рендер — уже
 * с новым адресом. Модули входа (`app/auth/*`) здесь не импортируются.
 */
export function StartParamGate() {
  const navigate = useNavigate();
  // Чтение параметра и памяти — только в инициализаторе состояния; при рендере ничего не записывается.
  const [startParam] = useState((): string | null => {
    const token = getTelegramStartParam();
    return token !== null && handledStartParam() !== token ? token : null;
  });
  const fired = useRef(false);

  useEffect(() => {
    if (startParam === null || fired.current) return;
    fired.current = true;
    rememberStartParam(startParam);
    navigate(joinPath(startParam), { replace: true });
  }, [startParam, navigate]);

  // Переход завершён, когда параметр записан в память: рендер после эффекта открывает содержимое.
  return startParam === null || handledStartParam() === startParam ? <Outlet /> : null;
}
