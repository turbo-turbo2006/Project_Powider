import { useCallback, useEffect, useRef, useState } from 'react';
import { Search, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { fetchDashboard } from '../lib/api.ts';
import type { DashboardResponse } from '../types.ts';

function formatReceivedDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function DashboardPage() {
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [serviceFilter, setServiceFilter] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 5;

  const [streamConnected, setStreamConnected] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);

  const queryRef = useRef({ search: '', serviceFilter: '', page: 1 });
  queryRef.current = { search, serviceFilter, page };

  const loadDashboard = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoading(true);
      setError(null);
      try {
        const res = await fetchDashboard({
          search: queryRef.current.search,
          serviceId: queryRef.current.serviceFilter,
          page: queryRef.current.page,
          pageSize,
        });
        setData(res);
        setLastUpdated(
          new Date().toLocaleTimeString('en-IN', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
      } finally {
        if (!opts?.silent) setLoading(false);
      }
    },
    [],
  );

  // Reload whenever filters or pagination change
  useEffect(() => {
    loadDashboard();
  }, [search, serviceFilter, page, loadDashboard]);

  // Real-time Server-Sent Events subscription for automatic updates across tabs
  useEffect(() => {
    const source = new EventSource('/api/events');

    const handleRealtimeEvent = () => {
      loadDashboard({ silent: true });
    };

    source.addEventListener('connected', () => {
      setStreamConnected(true);
    });
    source.addEventListener('lead:created', handleRealtimeEvent);
    source.addEventListener('lead:retried', handleRealtimeEvent);
    source.addEventListener('provider:updated', handleRealtimeEvent);
    source.addEventListener('payment:updated', handleRealtimeEvent);
    source.addEventListener('webhook:received', handleRealtimeEvent);
    source.addEventListener('notification:retried', handleRealtimeEvent);

    source.onerror = () => {
      setStreamConnected(false);
    };

    return () => {
      source.close();
      setStreamConnected(false);
    };
  }, [loadDashboard]);

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const maxTotalPages = data
    ? Math.max(1, ...data.providers.map((p) => p.totalPages))
    : 1;

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8 sm:py-10">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Provider Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            All eight service providers updating live from PostgreSQL via server-sent events.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span
              className={`w-2 h-2 rounded-full ${
                streamConnected ? 'bg-emerald-600' : 'bg-amber-500'
              }`}
              aria-hidden="true"
            />
            {streamConnected ? 'Live stream connected' : 'Reconnecting stream'}
          </span>
          {lastUpdated && (
            <span className="font-mono tabular-nums text-slate-500 whitespace-nowrap">
              Updated {lastUpdated}
            </span>
          )}
          <button
            type="button"
            onClick={() => loadDashboard()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border border-slate-300 bg-white rounded-md text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* Summary metrics strip */}
      <section
        aria-label="Dashboard summary"
        className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 border border-slate-200 rounded-lg overflow-hidden mb-6"
      >
        <div className="p-4 sm:p-5 bg-white">
          <p className="text-xs font-medium text-slate-500">Total Leads</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {data ? data.summary.totalLeads : '—'}
          </p>
        </div>
        <div className="p-4 sm:p-5 bg-white">
          <p className="text-xs font-medium text-slate-500">Remaining Quota</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {data ? data.summary.totalRemainingQuota : '—'}
          </p>
        </div>
        <div className="p-4 sm:p-5 bg-white">
          <p className="text-xs font-medium text-slate-500">Pending Allocations</p>
          <p
            className={`mt-1 text-2xl font-bold font-mono tabular-nums ${
              data && data.summary.pendingAllocations > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {data ? data.summary.pendingAllocations : '—'}
          </p>
        </div>
        <div className="p-4 sm:p-5 bg-white">
          <p className="text-xs font-medium text-slate-500">Failed Notifications</p>
          <p
            className={`mt-1 text-2xl font-bold font-mono tabular-nums ${
              data && data.summary.failedNotifications > 0 ? 'text-rose-700' : 'text-slate-900'
            }`}
          >
            {data ? data.summary.failedNotifications : '—'}
          </p>
        </div>
      </section>

      {/* Filters toolbar */}
      <section className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
        <div className="relative w-full md:max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <label htmlFor="dashboard-search" className="sr-only">
            Search received leads
          </label>
          <input
            id="dashboard-search"
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search customer, mobile, city..."
            className="w-full h-10 pl-9 pr-3 text-sm bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div
            role="group"
            aria-label="Filter by service"
            className="inline-flex items-center p-1 bg-slate-200/70 rounded-md gap-1"
          >
            {[
              { value: '', label: 'All Services' },
              { value: '1', label: 'Service 1' },
              { value: '2', label: 'Service 2' },
              { value: '3', label: 'Service 3' },
            ].map((tab) => {
              const active = serviceFilter === tab.value;
              return (
                <button
                  key={tab.label}
                  type="button"
                  onClick={() => {
                    setServiceFilter(tab.value);
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 text-xs text-slate-600">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              aria-label="Previous page"
              className="h-9 w-9 inline-flex items-center justify-center bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="font-mono tabular-nums px-1.5 whitespace-nowrap">
              Page {page} / {maxTotalPages}
            </span>
            <button
              type="button"
              disabled={page >= maxTotalPages}
              onClick={() => setPage((p) => p + 1)}
              aria-label="Next page"
              className="h-9 w-9 inline-flex items-center justify-center bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="mb-6 p-4 bg-rose-50 border border-rose-200 rounded-md text-sm text-rose-900"
        >
          {error}
        </div>
      )}

      {data && data.pendingLeads.length > 0 && (
        <section className="mb-6 bg-amber-50 border border-amber-200 rounded-lg p-5">
          <h2 className="text-sm font-semibold text-amber-950">
            Pending Allocations ({data.pendingLeads.length})
          </h2>
          <p className="mt-0.5 text-xs text-amber-900">
            These leads were preserved without violating mandatory allocation rules. Retry from Test Tools after activating or replenishing the blocked provider.
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-amber-200 text-amber-900">
                  <th className="py-2 pr-4 font-semibold">Lead</th>
                  <th className="py-2 pr-4 font-semibold">Customer</th>
                  <th className="py-2 pr-4 font-semibold">Service</th>
                  <th className="py-2 font-semibold">Recorded Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-amber-200/70">
                {data.pendingLeads.map((lead) => (
                  <tr key={lead.id}>
                    <td className="py-2 pr-4 font-mono tabular-nums">#{lead.id}</td>
                    <td className="py-2 pr-4">
                      {lead.customerName} · {lead.mobileNumber}
                    </td>
                    <td className="py-2 pr-4 whitespace-nowrap">{lead.serviceName}</td>
                    <td className="py-2 text-amber-950">{lead.pendingReason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Provider sections */}
      {loading && !data ? (
        <div className="space-y-4">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-36 bg-white border border-slate-200 rounded-lg animate-pulse"
            />
          ))}
        </div>
      ) : (
        <div className="space-y-5">
          {data?.providers.map((provider) => {
            const pct = Math.min(
              100,
              Math.round((provider.leadsUsed / Math.max(1, provider.monthlyQuota)) * 100),
            );
            return (
              <section
                key={provider.id}
                data-testid={`provider-section-${provider.id}`}
                className="bg-white border border-slate-200 rounded-lg overflow-hidden"
              >
                <div className="p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <h2 className="text-base font-semibold text-slate-900">
                        {provider.name}
                      </h2>
                      <span className="text-xs text-slate-500">
                        {provider.servicesOffered.map((s) => s.name).join(' · ')}
                      </span>
                      <span className="text-xs text-slate-400" aria-hidden="true">
                        /
                      </span>
                      <span
                        className={`text-xs font-medium ${
                          provider.isActive ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {provider.isActive ? 'Active' : 'Inactive'}
                      </span>
                      <span className="text-xs text-slate-400" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-xs text-slate-600 capitalize">
                        Subscription {provider.subscriptionStatus.replace('_', ' ')}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-6 shrink-0">
                    <div className="text-left lg:text-right">
                      <p className="text-[11px] text-slate-500">Monthly Quota</p>
                      <p className="text-sm font-semibold font-mono tabular-nums text-slate-900">
                        {provider.monthlyQuota}
                      </p>
                    </div>
                    <div className="text-left lg:text-right">
                      <p className="text-[11px] text-slate-500">Received</p>
                      <p className="text-sm font-semibold font-mono tabular-nums text-slate-900">
                        {provider.leadsUsed}
                      </p>
                    </div>
                    <div className="text-left lg:text-right">
                      <p className="text-[11px] text-slate-500">Remaining</p>
                      <p
                        className={`text-sm font-semibold font-mono tabular-nums ${
                          provider.remainingQuota === 0
                            ? 'text-rose-700'
                            : provider.remainingQuota <= 2
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {provider.remainingQuota}
                      </p>
                    </div>
                    <div className="w-28 hidden sm:block">
                      <div className="h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all ${
                            pct >= 100
                              ? 'bg-rose-600'
                              : pct >= 80
                                ? 'bg-amber-500'
                                : 'bg-slate-900'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <p className="mt-1 text-[11px] font-mono tabular-nums text-slate-500 text-right">
                        {pct}% used
                      </p>
                    </div>
                  </div>
                </div>

                {provider.leads.length === 0 ? (
                  <div className="px-5 py-6 text-sm text-slate-500">
                    {search || serviceFilter
                      ? 'No received leads match your active filter.'
                      : 'No leads received yet.'}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr className="bg-slate-50/70 border-b border-slate-200 text-xs text-slate-500">
                          <th className="py-2.5 px-5 font-medium">Customer</th>
                          <th className="py-2.5 px-3 font-medium">Mobile</th>
                          <th className="py-2.5 px-3 font-medium">City</th>
                          <th className="py-2.5 px-3 font-medium">Service</th>
                          <th className="py-2.5 px-3 font-medium">Description</th>
                          <th className="py-2.5 px-3 font-medium">Notification</th>
                          <th className="py-2.5 px-5 font-medium text-right">Date Received</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {provider.leads.map((lead) => (
                          <tr
                            key={lead.assignmentId}
                            className="hover:bg-slate-50/80 transition-colors"
                          >
                            <td className="py-3 px-5 whitespace-nowrap">
                              <div className="font-medium text-slate-900">{lead.customerName}</div>
                              <div className="text-[11px] text-slate-500 capitalize">
                                Lead #{lead.leadId} · {lead.role}
                              </div>
                            </td>
                            <td className="py-3 px-3 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                              {lead.mobileNumber}
                            </td>
                            <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                              {lead.city}
                            </td>
                            <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                              {lead.serviceName}
                            </td>
                            <td className="py-3 px-3 text-slate-600 max-w-xs truncate">
                              {lead.description}
                            </td>
                            <td className="py-3 px-3 whitespace-nowrap">
                              <span
                                className={`text-xs font-medium capitalize ${
                                  lead.notificationStatus === 'sent'
                                    ? 'text-emerald-700'
                                    : 'text-rose-700'
                                }`}
                              >
                                {lead.notificationStatus}
                              </span>
                            </td>
                            <td className="py-3 px-5 font-mono tabular-nums text-xs text-slate-500 text-right whitespace-nowrap">
                              {formatReceivedDate(lead.receivedAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {provider.totalFilteredLeads > pageSize && (
                  <div className="px-5 py-2.5 border-t border-slate-100 bg-slate-50/50 text-xs text-slate-500 font-mono tabular-nums">
                    Showing {provider.leads.length} of {provider.totalFilteredLeads} matching leads
                    (page {provider.page} of {provider.totalPages})
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </main>
  );
}
