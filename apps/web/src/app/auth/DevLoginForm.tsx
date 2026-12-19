import { CloseCircleFilled } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Form, Input, InputNumber } from 'antd';
import { useRef, useState } from 'react';

import { usePostAuthDev } from '../../shared/api/generated';
import type { DevLoginRequest } from '../../shared/api/generated/model';
import { getErrorMessage } from '../../shared/api/errors';
import { ApiError } from '../../shared/api/mutator';
import { startSession } from './AuthProvider';
import { AuthScreen } from './AuthScreens';
import { LOGIN_ACTION_LABEL, LOGIN_HEADING } from './messages';

/*
 * Форма входа для разработки: существует только в сборке с `VITE_DEV_AUTH_ENABLED=true`
 * (показывает её `RequireAuth`). Сообщения, которые нужны только этой форме, объявлены
 * здесь — вместе с ней они удаляются из production-сборки.
 */

const DEV_LOGIN_TITLE = 'Вход для разработки';

/** Форма включена у веб-клиента, а заглушка входа на API — нет (`APP_ENV=dev` и `DEV_AUTH_ENABLED=true`). */
const STUB_DISABLED_MESSAGE = 'Вход для разработки выключен на сервере';

/** Ответ 422: тело запроса не принято. */
const INVALID_FORM_MESSAGE = 'Проверьте правильность заполнения формы.';

const TELEGRAM_ID_LABEL = 'Идентификатор Telegram';
const NAME_LABEL = 'Имя';

const TELEGRAM_ID_REQUIRED_MESSAGE = 'Введите идентификатор Telegram.';
const TELEGRAM_ID_INVALID_MESSAGE = 'Идентификатор Telegram — целое положительное число.';

/** Положительное целое число (то же, что `min: 1` и `precision: 0`). */
const TELEGRAM_ID_RULES = [
  { required: true, message: TELEGRAM_ID_REQUIRED_MESSAGE },
  { type: 'integer' as const, min: 1, message: TELEGRAM_ID_INVALID_MESSAGE },
];

/*
 * Значки antd подписаны по-английски для скринридеров — скрыты от них; состояние названо текстом.
 * Классы уведомления — как на главной странице: перенос строк и действие во всю ширину на узком экране.
 */
const ERROR_ALERT_ICON = <CloseCircleFilled aria-hidden />;
const ALERT_CLASS_NAMES = { root: 'app-alert', actions: 'app-alert__actions' } as const;

interface DevLoginFormValues {
  telegram_id: number;
  name?: string;
}

const isApiError = (error: unknown, status: number): boolean =>
  error instanceof ApiError && error.kind === 'http' && error.status === status;

/** Сообщение об ошибке входа: 404 и 422 — свои тексты, остальное — общее правило ошибок. */
const getDevLoginErrorMessage = (error: unknown): string => {
  if (isApiError(error, 404)) return STUB_DISABLED_MESSAGE;
  if (isApiError(error, 422)) return INVALID_FORM_MESSAGE;
  return getErrorMessage(error);
};

/**
 * Форма входа без Telegram: идентификатор Telegram (положительное целое число, обязательно)
 * и имя (необязательно). Отправка вызывает `POST /api/auth/dev`; при ответе 200 токен
 * сохраняется, и приложение открывается по проверке сессии; при отказе форма остаётся
 * с сообщением. Пока запрос идёт, кнопка заблокирована — повторной отправки нет.
 */
export function DevLoginForm() {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<string | null>(null);

  const login = usePostAuthDev({
    mutation: {
      onMutate: () => setFailure(null),
      onSuccess: ({ data }) => startSession(queryClient, data.access_token),
      onError: (error) => setFailure(getDevLoginErrorMessage(error)),
    },
  });
  const pending = login.isPending;

  // Предохранитель от повторной отправки: работает сразу после первого вызова, не дожидаясь
  // повторного рендера с заблокированной кнопкой (двойной клик).
  const submitting = useRef(false);

  const submit = (values: DevLoginFormValues) => {
    if (submitting.current) return;
    submitting.current = true;
    const name = values.name?.trim();
    const body: DevLoginRequest =
      name === undefined || name === ''
        ? { telegram_id: values.telegram_id }
        : { telegram_id: values.telegram_id, name };
    login.mutate(
      { data: body },
      {
        onSettled: () => {
          submitting.current = false;
        },
      },
    );
  };

  return (
    <AuthScreen title={LOGIN_HEADING}>
      <p className="app-auth-heading">{DEV_LOGIN_TITLE}</p>
      {failure !== null && (
        <Alert
          className="app-auth-alert"
          type="error"
          showIcon
          icon={ERROR_ALERT_ICON}
          title={failure}
          classNames={ALERT_CLASS_NAMES}
        />
      )}
      <Form<DevLoginFormValues>
        layout="vertical"
        requiredMark={false}
        onFinish={submit}
        aria-busy={pending}
      >
        {/*
          Ограничения — в правилах формы, а не в `min`/`precision` поля: те сами исправляют
          ввод при потере фокуса (0 и −5 превращаются в 1, 1,5 — в 2), и неверное значение
          ушло бы на сервер вместо сообщения об ошибке.
        */}
        <Form.Item name="telegram_id" label={TELEGRAM_ID_LABEL} rules={TELEGRAM_ID_RULES}>
          <InputNumber
            style={{ width: '100%' }}
            controls={false}
            inputMode="numeric"
            autoComplete="off"
          />
        </Form.Item>
        <Form.Item name="name" label={NAME_LABEL}>
          <Input maxLength={255} autoComplete="off" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block disabled={pending}>
          {LOGIN_ACTION_LABEL}
        </Button>
      </Form>
    </AuthScreen>
  );
}
