import { createRoot } from 'react-dom/client';
import App from './App';
import { SitesProvider } from './sites';
import { initLogger } from './logger';
import './styles.css';

initLogger();
const root = document.getElementById('root');
if (!root) throw new Error('#root 不存在');
createRoot(root).render(
  <SitesProvider>
    <App />
  </SitesProvider>,
);
