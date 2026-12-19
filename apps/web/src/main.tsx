import { QueryClient } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app/App';
import { AppProviders } from './app/AppProviders';
import { queryClientConfig } from './app/queryClient';

const queryClient = new QueryClient(queryClientConfig);

const root = document.getElementById('root');
if (root === null) {
  throw new Error('Не найден элемент #root в index.html');
}

createRoot(root).render(
  <StrictMode>
    <AppProviders queryClient={queryClient} router={{ type: 'browser' }}>
      <App />
    </AppProviders>
  </StrictMode>,
);
