import type { AuthStatusResponse, DashboardResponse, ServiceInfo, SubscriptionPaymentRecord, WebhookEventRecord } from '../types.ts';

// Hold admin Bearer token strictly in memory (never in localStorage/sessionStorage)
let memoryAdminToken: string | null = null;

export function setAdminToken(token: string | null): void {
  memoryAdminToken = token;
}

export function getAdminToken(): string | null {
  return memoryAdminToken;
}

async function apiRequest<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (memoryAdminToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memoryAdminToken}`);
  }

  const res = await fetch(url, { ...init, headers });
  const contentType = res.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await res.json() : {};

  if (!res.ok) {
    const message =
      typeof data?.error === 'string'
        ? data.error
        : typeof data?.message === 'string'
          ? data.message
          : `Request failed (${res.status})`;
    const err = new Error(message) as Error & { status?: number; payload?: unknown };
    err.status = res.status;
    err.payload = data;
    throw err;
  }

  return data as T;
}

export function fetchServices() {
  return apiRequest<{ services: ServiceInfo[] }>('/api/services');
}

export function fetchDashboard(params: {
  search?: string;
  serviceId?: string;
  page?: number;
  pageSize?: number;
}) {
  const query = new URLSearchParams();
  if (params.search) query.set('search', params.search);
  if (params.serviceId) query.set('serviceId', params.serviceId);
  if (params.page) query.set('page', String(params.page));
  if (params.pageSize) query.set('pageSize', String(params.pageSize));
  return apiRequest<DashboardResponse>(`/api/dashboard?${query.toString()}`);
}

export function submitEnquiry(payload: {
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceId: number;
  description: string;
  simulateNotificationFailure?: boolean;
}) {
  return apiRequest<{
    message: string;
    lead: {
      id: number;
      customerName: string;
      mobileNumber: string;
      city: string;
      serviceId: number;
      serviceName: string;
      status: string;
      pendingReason: string | null;
    };
    assignments: Array<{
      id: number;
      providerId: number;
      providerName: string;
      role: string;
      notificationStatus: string;
      notificationError: string | null;
    }>;
  }>('/api/enquiries', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchAuthStatus() {
  return apiRequest<AuthStatusResponse>('/api/auth/status');
}

export function claimAdminPasscode(passcode: string) {
  return apiRequest<{ token: string; subject: string; message: string }>(
    '/api/auth/claim-passcode',
    {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    },
  );
}

export function loginWithPasscode(passcode: string) {
  return apiRequest<{ token: string; subject: string }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ passcode }),
  });
}

export function fetchTestHistory() {
  return apiRequest<{
    payments: SubscriptionPaymentRecord[];
    events: WebhookEventRecord[];
  }>('/api/test-tools/history');
}

export function createSubscription(providerId: number) {
  return apiRequest<{ message: string; payment: SubscriptionPaymentRecord }>(
    '/api/subscribe',
    {
      method: 'POST',
      body: JSON.stringify({ providerId }),
    },
  );
}

export function runBatchLeadGeneration(payload: {
  count: 1 | 10 | 20;
  serviceId: number | 'mixed';
  simulateNotificationFailure?: boolean;
}) {
  return apiRequest<{
    requested: number;
    allocated: number;
    pending: number;
    duplicates: number;
    failed: number;
    details: Array<Record<string, unknown>>;
  }>('/api/test-tools/generate-leads', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function simulateWebhook(payload: {
  mode: 'success' | 'failed' | 'duplicate' | 'invalid_signature';
  paymentRef: string;
  eventId?: string;
}) {
  return apiRequest<{ eventId: string; status: string; message: string }>(
    '/api/test-tools/simulate-webhook',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function toggleProviderStatus(providerId: number, isActive: boolean) {
  return apiRequest<{ message: string }>(`/api/test-tools/providers/${providerId}/toggle`, {
    method: 'POST',
    body: JSON.stringify({ isActive }),
  });
}

export function retryPendingLead(leadId: number) {
  return apiRequest<{ allocated: boolean; message: string }>(
    `/api/test-tools/leads/${leadId}/retry`,
    { method: 'POST' },
  );
}

export function retryNotification(assignmentId: number) {
  return apiRequest<{ message: string }>(
    `/api/test-tools/notifications/${assignmentId}/retry`,
    { method: 'POST' },
  );
}
