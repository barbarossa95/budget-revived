import { Button, Result } from 'antd';
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/**
 * Защита от падения: ошибка рендера в любом разделе показывает запасную страницу
 * вместо пустого экрана. Класс-компонент: встроенной границы ошибок в React 19 нет,
 * а `errorElement` недоступен в декларативном режиме роутера.
 *
 * Граница стоит внутри провайдеров и роутера, поэтому при падении они остаются
 * смонтированными; возврат к работе — перезагрузка страницы.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Причина остаётся в консоли разработчика; пользователю показывается только общая страница.
    console.error('Ошибка рендера в разделе приложения:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <Result
          status="error"
          title="Что-то пошло не так"
          subTitle="Попробуйте обновить страницу."
          extra={
            <Button type="primary" onClick={() => location.reload()}>
              Обновить
            </Button>
          }
        />
      );
    }
    return this.props.children;
  }
}
