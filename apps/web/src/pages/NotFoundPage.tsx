import { Button, Result } from 'antd';
import { useNavigate } from 'react-router';

/** Страница 404: открывается внутри оболочки, поэтому навигация остаётся доступной. */
export function NotFoundPage() {
  const navigate = useNavigate();

  return (
    <Result
      status="404"
      title="404"
      subTitle="Страница не найдена"
      extra={
        <Button type="primary" onClick={() => navigate('/')}>
          На главную
        </Button>
      }
    />
  );
}
