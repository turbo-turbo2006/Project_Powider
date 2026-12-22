import {
  boolean,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  role: text('role').notNull().default('user'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const services = pgTable('services', {
  id: integer('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  mandatoryProviderIds: jsonb('mandatory_provider_ids').$type<number[]>().notNull(),
  poolProviderIds: jsonb('pool_provider_ids').$type<number[]>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const providers = pgTable('providers', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  monthlyQuota: integer('monthly_quota').notNull().default(10),
  leadsUsed: integer('leads_used').notNull().default(0),
  quotaPeriod: text('quota_period').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  subscriptionStatus: text('subscription_status').notNull().default('active'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const providerServices = pgTable(
  'provider_services',
  {
    id: serial('id').primaryKey(),
    providerId: integer('provider_id')
      .notNull()
      .references(() => providers.id, { onDelete: 'cascade' }),
    serviceId: integer('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
  },
  (table) => [
    uniqueIndex('provider_services_provider_service_unique').on(
      table.providerId,
      table.serviceId,
    ),
  ],
);

export const allocationState = pgTable('allocation_state', {
  serviceId: integer('service_id')
    .primaryKey()
    .references(() => services.id, { onDelete: 'cascade' }),
  lastRotatedProviderId: integer('last_rotated_provider_id'),
  rotationCursor: integer('rotation_cursor').notNull().default(0),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const leads = pgTable(
  'leads',
  {
    id: serial('id').primaryKey(),
    customerName: text('customer_name').notNull(),
    mobileNumber: text('mobile_number').notNull(),
    city: text('city').notNull(),
    serviceId: integer('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'restrict' }),
    description: text('description').notNull(),
    status: text('status').notNull().default('pending_allocation'),
    pendingReason: text('pending_reason'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('leads_mobile_service_unique').on(table.mobileNumber, table.serviceId),
  ],
);

export const leadAssignments = pgTable(
  'lead_assignments',
  {
    id: serial('id').primaryKey(),
    leadId: integer('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    providerId: integer('provider_id')
      .notNull()
      .references(() => providers.id, { onDelete: 'restrict' }),
    role: text('role').notNull(),
    notificationStatus: text('notification_status').notNull().default('sent'),
    notificationError: text('notification_error'),
    notificationAttempts: integer('notification_attempts').notNull().default(1),
    lastNotifiedAt: timestamp('last_notified_at'),
    assignedAt: timestamp('assigned_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('lead_assignments_lead_provider_unique').on(table.leadId, table.providerId),
  ],
);

export const subscriptionPayments = pgTable('subscription_payments', {
  id: serial('id').primaryKey(),
  providerId: integer('provider_id')
    .notNull()
    .references(() => providers.id, { onDelete: 'restrict' }),
  paymentRef: text('payment_ref').notNull().unique(),
  amountCents: integer('amount_cents').notNull().default(4900),
  currency: text('currency').notNull().default('USD'),
  status: text('status').notNull().default('pending'),
  quotaResetApplied: boolean('quota_reset_applied').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const paymentWebhookEvents = pgTable('payment_webhook_events', {
  id: serial('id').primaryKey(),
  eventId: text('event_id').notNull().unique(),
  paymentRef: text('payment_ref'),
  eventType: text('event_type').notNull(),
  signatureValid: boolean('signature_valid').notNull(),
  processingStatus: text('processing_status').notNull(),
  message: text('message').notNull(),
  payloadHash: text('payload_hash').notNull(),
  receivedAt: timestamp('received_at').defaultNow().notNull(),
});
