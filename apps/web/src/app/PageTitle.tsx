import { Typography } from 'antd';
import type { ReactNode } from 'react';

interface PageTitleProps {
  /** `id`, если на заголовок ссылаются через `aria-labelledby`. */
  id?: string;
  children: ReactNode;
}

/**
 * Заголовок страницы — единственный `h1` на экране (название приложения в шапке
 * заголовком не является). Компактный размер задаёт класс `app-page-title`.
 */
export function PageTitle({ id, children }: PageTitleProps) {
  return (
    <Typography.Title level={1} id={id} className="app-page-title">
      {children}
    </Typography.Title>
  );
}
