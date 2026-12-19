import { LoadingOutlined } from '@ant-design/icons';
import { Button, Result, Spin } from 'antd';
import { useId, type ReactNode } from 'react';

import {
  LOGIN_ACTION_LABEL,
  LOGIN_FAILED_HEADING,
  LOGIN_HEADING,
  RETRY_LABEL,
  SIGNED_OUT_MESSAGE,
  SIGNING_IN_MESSAGE,
  TELEGRAM_REQUIRED_HEADING,
  TELEGRAM_REQUIRED_MESSAGE,
} from './messages';

interface ActionProps {
  /**
   * Запрос в полёте: действие заблокировано, повторный клик не отправляет второй запрос.
   * Без индикатора antd `loading`: его значок подписан по-английски для скринридеров.
   */
  pending?: boolean;
}

/**
 * Рамка экрана входа: единственный `h1` — заголовок экрана. На экранах с иллюстрацией antd
 * `Result` он скрытый, а видимый заголовок рисует `Result` (не элемент заголовка) — как на
 * странице 404 оболочки. Вне Telegram обёртка та же (форма для разработки).
 */
export function AuthScreen({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <section className="app-auth-screen" aria-labelledby={titleId}>
      <h1 id={titleId} className="app-visually-hidden">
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

/** Экран «Не удалось войти»: причина отказа и кнопка «Повторить». */
export function LoginFailure({ message, pending = false, onRetry }: LoginFailureProps) {
  return (
    <AuthScreen title={LOGIN_FAILED_HEADING}>
      <Result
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

/** Экран «Вход» в Telegram после «Выйти»: кнопка «Войти». */
export function SignedOut({ pending = false, onLogin }: ActionProps & { onLogin: () => void }) {
  return (
    <AuthScreen title={LOGIN_HEADING}>
      <Result
        icon={null}
        title={LOGIN_HEADING}
        subTitle={SIGNED_OUT_MESSAGE}
        extra={
          <Button type="primary" block disabled={pending} onClick={onLogin}>
            {LOGIN_ACTION_LABEL}
          </Button>
        }
      />
    </AuthScreen>
  );
}

/** Экран вне Telegram без флага разработки и без сохранённого токена: приложение — Mini App. */
export function TelegramRequired() {
  return (
    <AuthScreen title={TELEGRAM_REQUIRED_HEADING}>
      <Result icon={null} title={TELEGRAM_REQUIRED_HEADING} subTitle={TELEGRAM_REQUIRED_MESSAGE} />
    </AuthScreen>
  );
}
