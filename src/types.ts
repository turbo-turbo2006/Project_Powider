export interface ServiceInfo {
  id: number;
  code?: string;
  name: string;
  description: string;
  mandatoryProviderIds: number[];
  poolProviderIds: number[];
  lastRotatedProviderId: number | null;
  rotationCursor: number;
}

export interface ProviderLead {
  assignmentId: number;
  leadId: number;
  role: 'mandatory' | 'rotated' | string;
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceId: number;
  serviceName: string;
  description: string;
  notificationStatus: 'sent' | 'failed' | 'retrying' | string;
  notificationError: string | null;
  notificationAttempts: number;
  receivedAt: string;
}

export interface ProviderDashboardItem {
  id: number;
  name: string;
  email: string;
  servicesOffered: Array<{ id: number; name: string }>;
  monthlyQuota: number;
  leadsUsed: number;
  remainingQuota: number;
  quotaPeriod: string;
  isActive: boolean;
  subscriptionStatus: string;
  totalFilteredLeads: number;
  page: number;
  totalPages: number;
  leads: ProviderLead[];
}

export interface PendingLeadItem {
  id: number;
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceId: number;
  serviceName: string;
  description: string;
  pendingReason: string | null;
  createdAt: string;
}

export interface FailedNotificationItem {
  assignmentId: number;
  leadId: number;
  providerId: number;
  providerName: string;
  serviceId: number;
  serviceName: string;
  customerName: string;
  notificationError: string | null;
  notificationAttempts: number;
}

export interface DashboardResponse {
  summary: {
    totalLeads: number;
    pendingAllocations: number;
    failedNotifications: number;
    totalRemainingQuota: number;
    activeProviders: number;
  };
  services: ServiceInfo[];
  providers: ProviderDashboardItem[];
  pendingLeads: PendingLeadItem[];
  failedNotifications: FailedNotificationItem[];
}

export interface SubscriptionPaymentRecord {
  id: number;
  providerId: number;
  paymentRef: string;
  amountCents: number;
  currency: string;
  status: string;
  quotaResetApplied: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookEventRecord {
  id: number;
  eventId: string;
  paymentRef: string | null;
  eventType: string;
  signatureValid: boolean;
  processingStatus: string;
  message: string;
  payloadHash: string;
  receivedAt: string;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  subject: string | null;
  authMethod: 'firebase' | 'passcode' | null;
  passcodeMode: 'env' | 'claimed' | 'unclaimed';
  webhookSecretSource: 'env' | 'session';
}
