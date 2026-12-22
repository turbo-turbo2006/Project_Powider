import { useCallback, useEffect, useState } from 'react';
import { TopNav } from './components/TopNav.tsx';
import { RequestServicePage } from './components/RequestServicePage.tsx';
import { DashboardPage } from './components/DashboardPage.tsx';
import { TestToolsPage } from './components/TestToolsPage.tsx';

function getNormalizedPath(): string {
  const raw = window.location.pathname.replace(/\/+$/, '') || '/';
  if (raw === '/dashboard' || raw === '/test-tools' || raw === '/request-service') {
    return raw;
  }
  return '/request-service';
}

export default function App() {
  const [path, setPath] = useState<string>(() => getNormalizedPath());

  const navigate = useCallback((nextPath: string) => {
    const clean = nextPath === '/' ? '/request-service' : nextPath;
    if (window.location.pathname !== clean) {
      window.history.pushState({}, '', clean);
    }
    setPath(clean);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  useEffect(() => {
    const handlePop = () => {
      setPath(getNormalizedPath());
    };
    window.addEventListener('popstate', handlePop);
    return () => window.removeEventListener('popstate', handlePop);
  }, []);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <TopNav currentPath={path} onNavigate={navigate} />
      <div className="flex-1">
        {path === '/dashboard' ? (
          <DashboardPage />
        ) : path === '/test-tools' ? (
          <TestToolsPage />
        ) : (
          <RequestServicePage onNavigate={navigate} />
        )}
      </div>
      <footer className="border-t border-slate-200 bg-white mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
          <span>Prowider · Automated Lead Distribution</span>
          <div className="flex items-center gap-4">
            <a
              href="/request-service"
              onClick={(e) => {
                e.preventDefault();
                navigate('/request-service');
              }}
              className="hover:text-slate-800"
            >
              Request Service
            </a>
            <a
              href="/dashboard"
              onClick={(e) => {
                e.preventDefault();
                navigate('/dashboard');
              }}
              className="hover:text-slate-800"
            >
              Dashboard
            </a>
            <a
              href="/test-tools"
              onClick={(e) => {
                e.preventDefault();
                navigate('/test-tools');
              }}
              className="hover:text-slate-800"
            >
              Test Tools
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
