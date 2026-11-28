import './fx/liteInit';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import './cards/css/base.css';
import './cards/css/cards2.css';
import './cards/css/versions.css';
import './cards/css/special.css';
import './cards/css/joker-talia.css';
import './cards/css/ufo.css';
import './cards/css/santa.css';
import './cards/css/avatars.css';
import './fx/css/stage.css';
import './fx/css/fx.css';
import './fx/css/reveal.css';
import './fx/css/viewer.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/theme-y2k.css';
import './styles/theme-deep.css';
import './styles/theme-aero.css';
import './styles/theme-warm.css';
import './styles/theme-independence.css';
import './styles/theme-vapor.css';
import './styles/theme-cyber.css';
import './styles/lite.css';

import { App } from './app/App';
import { startI18n } from './i18n/i18n';
import { applyTheme } from './styles/theme';

const queries = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 15_000 } } });

applyTheme();
void startI18n();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queries}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>
);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
