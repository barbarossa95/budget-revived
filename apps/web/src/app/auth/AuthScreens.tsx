import { LoadingOutlined } from '@ant-design/icons';
import { Button, Result, Spin } from 'antd';
import { useEffect, useId, useRef, type ReactNode } from 'react';

import { LOGIN_FAILED_HEADING, LOGIN_HEADING, RETRY_LABEL, SIGNING_IN_MESSAGE } from './messages';

interface ActionProps {
  /**
   * Запрос в полёте: действие заблокировано, повторный клик не отправляет второй запрос.
   * Без индикатора antd `loading`: его значок подписан по-английски для скринридеров.
   */
  pending?: boolean;
}

interface AuthScreenProps {
  title: string;
  /**
   * Переводит фокус на заголовок при каждом изменении значения (и при появлении экрана
   * с заданным значением). Экран перестраивается после действия пользователя (выход,
   * «Отмена», «Войти через Telegram»), а кнопка, на которой был фокус, исчезает или
   * блокируется — без явного перевода фокус теряется, и скринридер не сообщает, где
   * пользователь. Не задан — фокус не трогается (исходный экран входа).
   */
  focusOn?: number;
  children: ReactNode;
}

/**
 * Рамка экрана входа: единственный `h1` — заголовок экрана. На экранах с иллюстрацией antd
 * `Result` он скрытый, а видимый заголовок рисует `Result` (не элемент заголовка) — как на
 * странице 404 оболочки.
 */
export function AuthScreen({ title, focusOn, children }: AuthScreenProps) {
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusOn !== undefined) titleRef.current?.focus();
  }, [focusOn]);
  return (
    <section className="app-auth-screen" aria-labelledby={titleId}>
      {/* `tabIndex={-1}` делает заголовок программируемо фокусируемым, не добавляя его в порядок Tab. */}
      <h1
        id={titleId}
        className="app-visually-hidden"
        tabIndex={focusOn === undefined ? undefined : -1}
        ref={titleRef}
      >
        {title}
      </h1>
      {children}
    </section>
  );
}

/** Экран «Выполняется вход…»: пока вход не завершён. Текст — статус для скринридеров. */
export function AuthSplash() {
  return (
    <AuthScreen title={LOGIN_HEADING}>
      {/* Типы antd не принимают `role` на самом `Spin` — статус объявляет обёртка с текстом. */}
      <div className="app-auth-splash" role="status">
        {/* Значок antd подписан по-английски — скрыт от вспомогательных технологий, состояние названо текстом. */}
        <Spin description={SIGNING_IN_MESSAGE} indicator={<LoadingOutlined aria-hidden spin />} />
      </div>
    </AuthScreen>
  );
}

interface LoginFailureProps extends ActionProps {
  /** Текст причины отказа. */
  message: string;
  onRetry: () => void;
}

/**
 * Экран «Не удалось войти»: причина отказа и кнопка «Повторить». Результат — живая область
 * `alert`: экран появляется без действия пользователя (ответ API), и скринридер должен
 * объявить отказ сам, а не ждать обхода страницы.
 */
export function LoginFailure({ message, pending = false, onRetry }: LoginFailureProps) {
  return (
    <AuthScreen title={LOGIN_FAILED_HEADING}>
      <Result
        role="alert"
        icon={null}
        title={LOGIN_FAILED_HEADING}
        subTitle={message}
        extra={
          <Button type="primary" block disabled={pending} onClick={onRetry}>
            {RETRY_LABEL}
          </Button>
        }
      />
    </AuthScreen>
  );
}
