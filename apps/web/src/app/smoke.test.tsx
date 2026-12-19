import { render, screen } from '@testing-library/react';
import { Button } from 'antd';

describe('окружение тестов', () => {
  it('выполняется в jsdom и рендерит кнопку antd по тексту', () => {
    expect(typeof document).toBe('object');
    expect(typeof window.matchMedia).toBe('function');

    render(<Button>Нажми меня</Button>);

    expect(screen.getByRole('button', { name: 'Нажми меня' })).toBeInTheDocument();
  });

  it('заглушка ResizeObserver: компоненты antd, следящие за размерами, могут смонтироваться', () => {
    // В jsdom ResizeObserver нет — без заглушки Grid, List, Table, Drawer и формы падают при рендере.
    expect(typeof window.ResizeObserver).toBe('function');
    expect(typeof ResizeObserver).toBe('function');
    expect(window.ResizeObserver).toBe(ResizeObserver);

    const observer = new ResizeObserver(() => {});
    expect(() => {
      observer.observe(document.body);
      observer.unobserve(document.body);
      observer.disconnect();
    }).not.toThrow();
  });
});
