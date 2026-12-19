import { FileSearchOutlined } from '@ant-design/icons';
import { Button, Result } from 'antd';
import { useNavigate } from 'react-router';

/**
 * Страница 404: открывается внутри оболочки, поэтому навигация остаётся доступной.
 *
 * Вместо встроенной иллюстрации «404» — собственный значок, скрытый от вспомогательных
 * технологий: внутри SVG-иллюстрации antd есть английский заголовок «No Found», который
 * скринридеры читают вслух. Заголовок страницы для скринридеров — `h1`.
 */
export function NotFoundPage() {
  const navigate = useNavigate();

  return (
    <section>
      <h1 className="app-visually-hidden">Страница не найдена</h1>
      <Result
        icon={<FileSearchOutlined aria-hidden />}
        title="404"
        subTitle="Страница не найдена"
        extra={
          <Button type="primary" onClick={() => navigate('/')}>
            На главную
          </Button>
        }
      />
    </section>
  );
}
