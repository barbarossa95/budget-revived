import { render, screen } from '@testing-library/react';
import { Button } from 'antd';

describe('окружение тестов', () => {
  it('выполняется в jsdom и рендерит кнопку antd по тексту', () => {
    expect(typeof document).toBe('object');
    expect(typeof window.matchMedia).toBe('function');

    render(<Button>Нажми меня</Button>);

    expect(screen.getByRole('button', { name: 'Нажми меня' })).toBeInTheDocument();
  });
});
