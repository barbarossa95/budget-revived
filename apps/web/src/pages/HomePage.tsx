import { CheckCircleFilled, ExclamationCircleFilled } from '@ant-design/icons';
import { Alert, Button, Spin } from 'antd';
import type { ReactNode } from 'react';

import { ALERT_CLASS_NAMES, ERROR_ALERT_ICON } from '../app/feedback';
import { PageTitle } from '../app/PageTitle';
import { useGetHealth } from '../shared/api/generated';
import type { HealthDegradedResponse } from '../shared/api/generated/model';
import { UNEXPECTED_RESPONSE_MESSAGE, getErrorMessage } from '../shared/api/errors';
import type { ErrorType } from '../shared/api/mutator';

const DEGRADED_MESSAGE = 'API отвечает, но база данных недоступна';
const AVAILABLE_MESSAGE = 'API доступен';
const CHECKING_MESSAGE = 'Проверяем связь с сервером…';

/*
 * Значки antd подписаны по-английски для скринридеров (`aria-label="exclamation-circle"`).
 * Состояние уже названо текстом уведомления, поэтому значки скрыты от вспомогательных технологий.
 * Значок ошибки и классы уведомления — общие для приложения (`app/feedback`).
 */
const ALERT_ICONS = {
  success: <CheckCircleFilled aria-hidden />,
  warning: <ExclamationCircleFilled aria-hidden />,
  error: ERROR_ALERT_ICON,
} as const;

/**
 * 503 с телом `status: "degraded"` — единственный особый случай: контракт объявляет
 * этот ответ с осмысленным телом («API жив, база недоступна»). Прочие ошибки подчиняются
 * общему правилу.
 */
const isDatabaseUnavailable = (error: ErrorType<HealthDegradedResponse>): boolean =>
  error.kind === 'http' && error.status === 503 && error.body?.status === 'degraded';

/**
 * Главная страница: состояние API через сгенерированный хук `useGetHealth`.
 * Повтор при возврате в окно выключен: статус не должен сам меняться при каждом
 * возвращении в приложение — обновляет кнопка «Повторить».
 */
export function HomePage() {
  const { data, error, isPending, isFetching, refetch } = useGetHealth({
    query: { refetchOnWindowFocus: false },
  });

  const retryButton = (
    <Button onClick={() => void refetch()} loading={isFetching}>
      Повторить
    </Button>
  );

  let state: ReactNode;
  if (isPending) {
    state = (
      <Spin description={CHECKING_MESSAGE}>
        <div className="app-state-placeholder" />
      </Spin>
    );
  } else if (error !== null) {
    state = isDatabaseUnavailable(error) ? (
      <Alert
        type="warning"
        showIcon
        icon={ALERT_ICONS.warning}
        title={DEGRADED_MESSAGE}
        action={retryButton}
        classNames={ALERT_CLASS_NAMES}
      />
    ) : (
      // Ответ 5xx (с телом или пустой — как от сервера разработки при остановленном API)
      // и сетевой сбой: общее русское сообщение, без технических строк.
      <Alert
        type="error"
        showIcon
        icon={ALERT_ICONS.error}
        title={getErrorMessage(error)}
        action={retryButton}
        classNames={ALERT_CLASS_NAMES}
      />
    );
  } else if (data?.data?.status === 'ok') {
    state = <Alert type="success" showIcon icon={ALERT_ICONS.success} title={AVAILABLE_MESSAGE} />;
  } else {
    state = (
      <Alert
        type="error"
        showIcon
        icon={ALERT_ICONS.error}
        title={UNEXPECTED_RESPONSE_MESSAGE}
        action={retryButton}
        classNames={ALERT_CLASS_NAMES}
      />
    );
  }

  return (
    <section aria-labelledby="home-title">
      <PageTitle id="home-title">Главная</PageTitle>
      {state}
    </section>
  );
}
