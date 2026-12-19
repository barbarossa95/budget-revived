import { CloseCircleFilled } from '@ant-design/icons';
import { Button, Result } from 'antd';
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
  /**
   * Признак «места» в приложении (запись истории роутера). Когда он меняется, упавшая
   * граница сбрасывается и дети рисуются заново — возврат к работе без перезагрузки.
   * Без ключа после падения возвращается только перезагрузка страницы.
   */
  resetKey?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  /** Значение `resetKey`, при котором граница находится сейчас. */
  resetKey: string | undefined;
}

/**
 * Защита от падения: ошибка рендера в любом разделе показывает запасную страницу
 * вместо пустого экрана. Класс-компонент: встроенной границы ошибок в React 19 нет,
 * а `errorElement` недоступен в декларативном режиме роутера.
 *
 * Граница стоит внутри провайдеров и роутера, поэтому при падении они остаются
 * смонтированными; смена адреса (`resetKey`) сбрасывает её.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, resetKey: this.props.resetKey };

  static getDerivedStateFromProps(
    props: ErrorBoundaryProps,
    state: ErrorBoundaryState,
  ): Partial<ErrorBoundaryState> | null {
    if (state.resetKey === props.resetKey) return null;
    return { hasError: false, resetKey: props.resetKey };
  }

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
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
          // Встроенный значок antd подписан по-английски для скринридеров — скрыт от них.
          icon={<CloseCircleFilled aria-hidden />}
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
