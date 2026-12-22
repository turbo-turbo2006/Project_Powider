import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Lock, LogOut, RefreshCw, AlertCircle, CheckCircle2 } from 'lucide-react';
import {
  claimAdminPasscode,
  createSubscription,
  fetchAuthStatus,
  fetchDashboard,
  fetchTestHistory,
  loginWithPasscode,
  retryNotification,
  retryPendingLead,
  runBatchLeadGeneration,
  setAdminToken,
  simulateWebhook,
  toggleProviderStatus,
} from '../lib/api.ts';
import { signInWithGoogle, logOut } from '../lib/firebase.ts';
import type {
  AuthStatusResponse,
  DashboardResponse,
  SubscriptionPaymentRecord,
  WebhookEventRecord,
} from '../types.ts';

interface OperationLog {
  kind: 'success' | 'error' | 'warning';
  title: string;
  detail: string;
  time: string;
}

export function TestToolsPage() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [passcode, setPasscode] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [payments, setPayments] = useState<SubscriptionPaymentRecord[]>([]);
  const [events, setEvents] = useState<WebhookEventRecord[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [batchService, setBatchService] = useState<'mixed' | '1' | '2' | '3'>('mixed');
  const [simulateNotifFail, setSimulateNotifFail] = useState(false);
  const [selectedProviderId, setSelectedProviderId] = useState('1');
  const [selectedPaymentRef, setSelectedPaymentRef] = useState('');
  const [lastEventId, setLastEventId] = useState('');

  const [logs, setLogs] = useState<OperationLog[]>([]);

  const pushLog = useCallback((kind: OperationLog['kind'], title: string, detail: string) => {
    setLogs((prev) => [
      {
        kind,
        title,
        detail,
        time: new Date().toLocaleTimeString('en-IN', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      },
      ...prev.slice(0, 14),
    ]);
  }, []);

  const refreshAuth = useCallback(async () => {
    setAuthLoading(true);
    try {
      const status = await fetchAuthStatus();
      setAuthStatus(status);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to check access status.');
    } finally {
      setAuthLoading(false);
    }
  }, []);

  const loadPanelData = useCallback(async () => {
    try {
      const [dash, history] = await Promise.all([
        fetchDashboard({ pageSize: 5 }),
        fetchTestHistory(),
      ]);
      setDashboard(dash);
      setPayments(history.payments);
      setEvents(history.events);
      if (!selectedPaymentRef && history.payments.length > 0) {
        setSelectedPaymentRef(history.payments[0].paymentRef);
      }
    } catch (err) {
      if ((err as { status?: number }).status === 401) {
        setAdminToken(null);
        refreshAuth();
      }
    }
  }, [refreshAuth, selectedPaymentRef]);

  useEffect(() => {
    refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    if (authStatus?.authenticated) {
      loadPanelData();
    }
  }, [authStatus?.authenticated, loadPanelData]);

  async function handlePasscodeSubmit(e: FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const isClaim = authStatus?.passcodeMode === 'unclaimed';
      const res = isClaim
        ? await claimAdminPasscode(passcode)
        : await loginWithPasscode(passcode);
      setAdminToken(res.token);
      setPasscode('');
      await refreshAuth();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleGoogleLogin() {
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const cred = await signInWithGoogle();
      const idToken = await cred.user.getIdToken();
      setAdminToken(idToken);
      const status = await fetchAuthStatus();
      if (!status.authenticated) {
        setAdminToken(null);
        setAuthError('This Google account is not authorized for Test Tools.');
      }
      setAuthStatus(status);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleSignOut() {
    setAdminToken(null);
    try {
      await logOut();
    } catch {
      // Ignore if signed in via passcode only
    }
    setDashboard(null);
    setPayments([]);
    setEvents([]);
    await refreshAuth();
  }

  async function handleGenerate(count: 1 | 10 | 20) {
    setBusyAction(`gen-${count}`);
    try {
      const res = await runBatchLeadGeneration({
        count,
        serviceId: batchService === 'mixed' ? 'mixed' : Number(batchService),
        simulateNotificationFailure: simulateNotifFail,
      });
      pushLog(
        res.failed > 0 ? 'error' : res.pending > 0 ? 'warning' : 'success',
        `Simultaneous batch (${res.requested}) finished`,
        `Allocated: ${res.allocated} · Pending: ${res.pending} · Duplicates blocked: ${res.duplicates} · Errors: ${res.failed}`,
      );
      await loadPanelData();
    } catch (err) {
      pushLog('error', 'Batch generation failed', err instanceof Error ? err.message : 'Error');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCreateSubscription() {
    setBusyAction('subscribe');
    try {
      const res = await createSubscription(Number(selectedProviderId));
      setSelectedPaymentRef(res.payment.paymentRef);
      setLastEventId('');
      pushLog('success', 'Pending payment created', `${res.payment.paymentRef} — ${res.message}`);
      await loadPanelData();
    } catch (err) {
      pushLog(
        'error',
        'Subscription request failed',
        err instanceof Error ? err.message : 'Error',
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleWebhookSim(
    mode: 'success' | 'failed' | 'duplicate' | 'invalid_signature',
  ) {
    if (!selectedPaymentRef) {
      pushLog('warning', 'Select a payment reference', 'Create a pending subscription first.');
      return;
    }
    setBusyAction(`wh-${mode}`);
    try {
      const res = await simulateWebhook({
        mode,
        paymentRef: selectedPaymentRef,
        eventId: mode === 'duplicate' && lastEventId ? lastEventId : undefined,
      });
      if (mode === 'success' || mode === 'failed') {
        setLastEventId(res.eventId);
      }
      pushLog(
        res.status === 'processed'
          ? 'success'
          : res.status === 'duplicate_ignored'
            ? 'warning'
            : 'error',
        `Webhook (${mode}) -> ${res.status}`,
        `${res.message} (Event: ${res.eventId})`,
      );
      await loadPanelData();
    } catch (err) {
      const status = (err as { status?: number }).status;
      pushLog(
        mode === 'invalid_signature' && status === 401 ? 'success' : 'error',
        `Webhook (${mode}) returned HTTP ${status ?? 'error'}`,
        err instanceof Error ? err.message : 'Request rejected',
      );
      await loadPanelData();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleToggleProvider(providerId: number, currentActive: boolean) {
    setBusyAction(`toggle-${providerId}`);
    try {
      const res = await toggleProviderStatus(providerId, !currentActive);
      pushLog('success', 'Provider updated', res.message);
      await loadPanelData();
    } catch (err) {
      pushLog('error', 'Update failed', err instanceof Error ? err.message : 'Error');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRetryLead(leadId: number) {
    setBusyAction(`retry-lead-${leadId}`);
    try {
      const res = await retryPendingLead(leadId);
      pushLog(
        res.allocated ? 'success' : 'warning',
        `Retry Lead #${leadId}`,
        res.message,
      );
      await loadPanelData();
    } catch (err) {
      pushLog('error', 'Retry failed', err instanceof Error ? err.message : 'Error');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRetryNotification(assignmentId: number) {
    setBusyAction(`retry-notif-${assignmentId}`);
    try {
      const res = await retryNotification(assignmentId);
      pushLog('success', `Notification retried`, res.message);
      await loadPanelData();
    } catch (err) {
      pushLog('error', 'Notification retry failed', err instanceof Error ? err.message : 'Error');
    } finally {
      setBusyAction(null);
    }
  }

  if (authLoading) {
    return (
      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-16">
        <p className="text-sm text-slate-600">Checking administrator access...</p>
      </main>
    );
  }

  if (!authStatus?.authenticated) {
    const isClaimMode = authStatus?.passcodeMode === 'unclaimed';
    return (
      <main className="max-w-md mx-auto px-4 py-16">
        <div className="bg-white border border-slate-200 rounded-lg p-6 sm:p-8">
          <div className="flex items-center gap-2.5 text-slate-900 mb-2">
            <Lock className="w-5 h-5" />
            <h1 className="text-xl font-bold tracking-tight">Protected Test Tools</h1>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed mb-6">
            {isClaimMode
              ? 'Create the administrator passcode to protect subscription, webhook, and load-testing actions. Once saved, it is stored hashed in PostgreSQL.'
              : 'Sign in with your administrator passcode or authorized Google account to run webhook and concurrency tests.'}
          </p>

          {authError && (
            <div
              role="alert"
              className="mb-4 p-3 bg-rose-50 border border-rose-200 rounded-md text-xs text-rose-900"
            >
              {authError}
            </div>
          )}

          <form onSubmit={handlePasscodeSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="admin-passcode"
                className="block text-sm font-medium text-slate-800 mb-1.5"
              >
                {isClaimMode ? 'Set Administrator Passcode' : 'Administrator Passcode'}
              </label>
              <input
                id="admin-passcode"
                type="password"
                required
                minLength={6}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Minimum 6 characters"
                className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={authSubmitting}
              className="w-full h-10 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer"
            >
              {authSubmitting
                ? 'Verifying...'
                : isClaimMode
                  ? 'Save Passcode & Unlock'
                  : 'Unlock Test Tools'}
            </button>
          </form>

          <div className="my-5 border-t border-slate-200" />

          <button
            type="button"
            disabled={authSubmitting}
            onClick={handleGoogleLogin}
            className="w-full h-10 text-sm font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer"
          >
            Sign in with Google
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Testing & Reliability Panel
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Signed in as <span className="font-medium text-slate-900">{authStatus.subject}</span>
            <span className="mx-1.5 text-slate-400">·</span>
            HMAC secret source: {authStatus.webhookSecretSource === 'env' ? 'Environment' : 'Session CSPRNG'}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={loadPanelData}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh State
          </button>
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </div>

      {/* Operation Results Log */}
      {logs.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-lg p-5">
          <h2 className="text-sm font-semibold text-slate-900 mb-3">Latest Operation Results</h2>
          <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
            {logs.map((entry, idx) => (
              <div key={idx} className="py-2 flex items-start gap-2.5 text-xs">
                {entry.kind === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      entry.kind === 'warning' ? 'text-amber-700' : 'text-rose-700'
                    }`}
                  />
                )}
                <div className="min-w-0 flex-1">
                  <span className="font-semibold text-slate-900">{entry.title}</span>
                  <span className="mx-1.5 text-slate-400">·</span>
                  <span className="text-slate-600">{entry.detail}</span>
                </div>
                <span className="font-mono tabular-nums text-slate-400 shrink-0">{entry.time}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Concurrency & Batch Lead Generator */}
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Simultaneous Lead Generator
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Fires concurrent PostgreSQL-transactional enquiries via Promise.allSettled to verify quota caps, round-robin fairness, and advisory locking.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="batch-service"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Target Service
              </label>
              <select
                id="batch-service"
                value={batchService}
                onChange={(e) => setBatchService(e.target.value as 'mixed' | '1' | '2' | '3')}
                className="w-full h-9 px-3 text-sm bg-white border border-slate-300 rounded-md text-slate-900"
              >
                <option value="mixed">Mixed (Services 1, 2, 3)</option>
                <option value="1">Service 1 only</option>
                <option value="2">Service 2 only</option>
                <option value="3">Service 3 only</option>
              </select>
            </div>
            <div className="flex items-end pb-1.5">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={simulateNotifFail}
                  onChange={(e) => setSimulateNotifFail(e.target.checked)}
                  className="rounded border-slate-300 text-slate-900"
                />
                Simulate email notification failure
              </label>
            </div>
          </div>

          <div className="flex flex-wrap gap-2.5">
            {([1, 10, 20] as const).map((count) => (
              <button
                key={count}
                type="button"
                disabled={busyAction !== null}
                onClick={() => handleGenerate(count)}
                className="h-9 px-4 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {busyAction === `gen-${count}`
                  ? `Running ${count}...`
                  : count === 1
                    ? 'Generate 1 Test Lead'
                    : `Generate ${count} Simultaneously`}
              </button>
            ))}
          </div>
        </section>

        {/* Subscription & Payment Webhook Simulator */}
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Subscription & Payment Webhooks
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Creates pending payment records via POST /api/subscribe. Subscriptions activate and reset quota to 10 only after HMAC-SHA256 webhook verification.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5">
            <label htmlFor="sub-provider" className="sr-only">
              Select provider for subscription
            </label>
            <select
              id="sub-provider"
              value={selectedProviderId}
              onChange={(e) => setSelectedProviderId(e.target.value)}
              className="h-9 px-3 text-sm bg-white border border-slate-300 rounded-md text-slate-900 flex-1"
            >
              {[1, 2, 3, 4, 5, 6, 7, 8].map((id) => (
                <option key={id} value={String(id)}>
                  Provider {id}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleCreateSubscription}
              className="h-9 px-4 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {busyAction === 'subscribe' ? 'Creating...' : 'Create Pending Subscription'}
            </button>
          </div>

          <div>
            <label
              htmlFor="payment-ref-select"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Payment Reference for Webhook Test
            </label>
            <select
              id="payment-ref-select"
              value={selectedPaymentRef}
              onChange={(e) => setSelectedPaymentRef(e.target.value)}
              className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-md text-slate-900"
            >
              <option value="">Select a payment record...</option>
              {payments.map((p) => (
                <option key={p.paymentRef} value={p.paymentRef}>
                  {p.paymentRef} (Provider {p.providerId} · {p.status})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={busyAction !== null || !selectedPaymentRef}
              onClick={() => handleWebhookSim('success')}
              className="h-9 px-3 text-xs font-medium bg-emerald-700 text-white rounded-md hover:bg-emerald-800 disabled:opacity-45 cursor-pointer"
            >
              Simulate Success
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !selectedPaymentRef}
              onClick={() => handleWebhookSim('failed')}
              className="h-9 px-3 text-xs font-medium bg-white border border-rose-300 text-rose-800 rounded-md hover:bg-rose-50 disabled:opacity-45 cursor-pointer"
            >
              Simulate Failed Payment
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !selectedPaymentRef}
              onClick={() => handleWebhookSim('duplicate')}
              className="h-9 px-3 text-xs font-medium bg-white border border-amber-300 text-amber-900 rounded-md hover:bg-amber-50 disabled:opacity-45 cursor-pointer"
            >
              Trigger Duplicate Webhook
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !selectedPaymentRef}
              onClick={() => handleWebhookSim('invalid_signature')}
              className="h-9 px-3 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 disabled:opacity-45 cursor-pointer"
            >
              Test Invalid Signature
            </button>
          </div>
        </section>
      </div>

      {/* Provider Quotas & Active Toggles */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">Provider Quotas & Controls</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                <th className="py-2.5 px-6 font-medium">Provider</th>
                <th className="py-2.5 px-3 font-medium">Services</th>
                <th className="py-2.5 px-3 font-medium">Quota Used</th>
                <th className="py-2.5 px-3 font-medium">Remaining</th>
                <th className="py-2.5 px-3 font-medium">Subscription</th>
                <th className="py-2.5 px-3 font-medium">Status</th>
                <th className="py-2.5 px-6 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {dashboard?.providers.map((p) => (
                <tr key={p.id}>
                  <td className="py-2.5 px-6 font-medium text-slate-900">{p.name}</td>
                  <td className="py-2.5 px-3 text-xs text-slate-600">
                    {p.servicesOffered.map((s) => s.name).join(' · ')}
                  </td>
                  <td className="py-2.5 px-3 font-mono tabular-nums text-slate-800">
                    {p.leadsUsed} / {p.monthlyQuota}
                  </td>
                  <td className="py-2.5 px-3 font-mono tabular-nums text-slate-800">
                    {p.remainingQuota}
                  </td>
                  <td className="py-2.5 px-3 text-xs capitalize text-slate-700">
                    {p.subscriptionStatus.replace('_', ' ')}
                  </td>
                  <td className="py-2.5 px-3 text-xs font-medium">
                    <span className={p.isActive ? 'text-emerald-700' : 'text-rose-700'}>
                      {p.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="py-2.5 px-6 text-right">
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => handleToggleProvider(p.id, p.isActive)}
                      className="px-3 py-1 text-xs font-medium border border-slate-300 bg-white rounded hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                    >
                      {p.isActive ? 'Pause' : 'Activate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Pending Allocations & Failed Notifications Recovery */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-lg p-6">
          <h2 className="text-base font-semibold text-slate-900">
            Pending Allocations ({dashboard?.pendingLeads.length ?? 0})
          </h2>
          {dashboard && dashboard.pendingLeads.length > 0 ? (
            <div className="mt-3 divide-y divide-slate-100">
              {dashboard.pendingLeads.map((lead) => (
                <div key={lead.id} className="py-3 flex items-start justify-between gap-4">
                  <div className="min-w-0 text-xs">
                    <p className="font-semibold text-slate-900">
                      Lead #{lead.id} · {lead.serviceName} · {lead.customerName}
                    </p>
                    <p className="mt-0.5 text-amber-800">{lead.pendingReason}</p>
                  </div>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => handleRetryLead(lead.id)}
                    className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded hover:bg-slate-800 shrink-0 cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-xs text-slate-500">No leads currently pending allocation.</p>
          )}
        </section>

        <section className="bg-white border border-slate-200 rounded-lg p-6">
          <h2 className="text-base font-semibold text-slate-900">
            Failed Notifications ({dashboard?.failedNotifications.length ?? 0})
          </h2>
          {dashboard && dashboard.failedNotifications.length > 0 ? (
            <div className="mt-3 divide-y divide-slate-100">
              {dashboard.failedNotifications.map((f) => (
                <div
                  key={f.assignmentId}
                  className="py-3 flex items-start justify-between gap-4"
                >
                  <div className="min-w-0 text-xs">
                    <p className="font-semibold text-slate-900">
                      {f.providerName} · Lead #{f.leadId} ({f.customerName})
                    </p>
                    <p className="mt-0.5 text-rose-700">{f.notificationError}</p>
                  </div>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => handleRetryNotification(f.assignmentId)}
                    className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded hover:bg-slate-800 shrink-0 cursor-pointer"
                  >
                    Retry Send
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-xs text-slate-500">No failed provider notifications.</p>
          )}
        </section>
      </div>

      {/* Webhook Audit History */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">
            Webhook Event History ({events.length})
          </h2>
        </div>
        {events.length === 0 ? (
          <p className="p-6 text-xs text-slate-500">No webhook events recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <th className="py-2.5 px-6 font-medium">Event ID</th>
                  <th className="py-2.5 px-3 font-medium">Payment Ref</th>
                  <th className="py-2.5 px-3 font-medium">Type</th>
                  <th className="py-2.5 px-3 font-medium">Signature</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-6 font-medium">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {events.map((ev) => (
                  <tr key={ev.id}>
                    <td className="py-2.5 px-6 font-mono text-slate-800 whitespace-nowrap">
                      {ev.eventId}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">
                      {ev.paymentRef ?? '—'}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">{ev.eventType}</td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className={ev.signatureValid ? 'text-emerald-700' : 'text-rose-700'}>
                        {ev.signatureValid ? 'Valid' : 'Invalid'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">
                      {ev.processingStatus.replace(/_/g, ' ')}
                    </td>
                    <td className="py-2.5 px-6 text-slate-600">{ev.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
