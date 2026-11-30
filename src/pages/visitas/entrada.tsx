import { createRoot } from 'react-dom/client';
import '@/index.css';
import '@/styles/management-workspace.css';
import { installStaleBundleRecovery } from '@/utils/staleBundleRecovery';
import VisitasApp from './VisitasApp';

installStaleBundleRecovery(window, {
  reload: () => window.location.reload(),
  storage: window.sessionStorage,
});

createRoot(document.getElementById('root')!).render(<VisitasApp />);
