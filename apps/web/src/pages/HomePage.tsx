import { Alert, Button, Spin, Typography } from 'antd';
import type { ReactNode } from 'react';

import { useGetHealth } from '../shared/api/generated';
import type { HealthDegradedResponse } from '../shared/api/generated/model';
import { getErrorMessage } from '../shared/api/errors';
import type { ErrorType } from '../shared/api/mutator';

const DEGRADED_MESSAGE = 'API отвечает, но база данных недоступна';
const AVAILABLE_MESSAGE = 'API доступен';
const CHECKING_MESSAGE = 'Проверяем связь с сервером…';

/**
 * 503 с телом `status: "degraded"` — единственный особый случай: контракт объявляет
 * этот ответ с осмысленным телом («API жив, база недоступна»). Прочие ошибки подчиняются
 * общему правилу.
 */
const isDatabaseUnavailable = (error: ErrorType<HealthDegradedResponse>): boolean =>
  error.kind === 'http' && error.status === 503 && error.body?.status === 'degraded';

/** Главная страница: состояние API через сгенерированный хук `useGetHealth`. */
export function HomePage() {
  const { data, error, isPending, isFetching, refetch } = useGetHealth();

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
      <Alert type="warning" showIcon title={DEGRADED_MESSAGE} action={retryButton} />
    ) : (
      // Ответ 5xx (с телом или пустой — как от сервера разработки при остановленном API)
      // и сетевой сбой: общее русское сообщение, без технических строк.
      <Alert type="error" showIcon title={getErrorMessage(error)} action={retryButton} />
    );
  } else if (data?.data.status === 'ok') {
    state = <Alert type="success" showIcon title={AVAILABLE_MESSAGE} />;
  } else {
    // Ответ получен, но не соответствует контракту: «доступен» показывать нельзя.
    state = <Alert type="error" showIcon title={getErrorMessage(undefined)} action={retryButton} />;
  }

  return (
    <section aria-labelledby="home-title">
      <Typography.Title level={4} id="home-title">
        Главная
      </Typography.Title>
      {state}
    </section>
  );
}
