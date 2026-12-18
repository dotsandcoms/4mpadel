import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import AdminModuleRecovery from './components/admin/AdminModuleRecovery.jsx';
import HostedAdminReview from './HostedAdminReview.jsx';
import './index.css';

function renderAdminError(error) {
  // Browser import failures and Vite's stylesheet preload failure.
  if (/^(Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS for )/i.test(error?.message)) {
    return <AdminModuleRecovery />;
  }
  return null;
}

// Dedicated entry: no legacy public App, SEO writer, analytics or service worker.
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary renderFallback={renderAdminError}>
      <HelmetProvider><BrowserRouter><HostedAdminReview /></BrowserRouter></HelmetProvider>
    </ErrorBoundary>
  </StrictMode>,
);
