interface TopNavProps {
  currentPath: string;
  onNavigate: (path: string) => void;
}

const NAV_ITEMS = [
  { path: '/request-service', label: 'Request Service' },
  { path: '/dashboard', label: 'Dashboard' },
  { path: '/test-tools', label: 'Test Tools' },
];

export function TopNav({ currentPath, onNavigate }: TopNavProps) {
  const normalized = currentPath === '/' ? '/request-service' : currentPath;
  const isDashboard = normalized === '/dashboard';

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3 sm:gap-8">
        <a
          href="/request-service"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('/request-service');
          }}
          className="font-display text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          Prowider
        </a>

        <nav
          aria-label="Primary navigation"
          className="flex items-center gap-3 sm:gap-7"
        >
          {NAV_ITEMS.map((item) => {
            const active = normalized === item.path;
            return (
              <a
                key={item.path}
                href={item.path}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(item.path);
                }}
                aria-current={active ? 'page' : undefined}
                className={`text-[13px] sm:text-sm font-medium whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                  active
                    ? 'text-slate-900 border-slate-900'
                    : 'text-slate-600 border-transparent hover:text-slate-900 hover:border-slate-300'
                }`}
              >
                {item.label}
              </a>
            );
          })}
        </nav>

        <div className="hidden sm:flex items-center shrink-0">
          <a
            href={isDashboard ? '/request-service' : '/dashboard'}
            onClick={(e) => {
              e.preventDefault();
              onNavigate(isDashboard ? '/request-service' : '/dashboard');
            }}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            {isDashboard ? 'New Enquiry' : 'Open Dashboard'}
          </a>
        </div>
      </div>
    </header>
  );
}
