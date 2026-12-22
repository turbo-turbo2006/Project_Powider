import crypto from 'node:crypto';
import { and, desc, eq, ilike, lt, or, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  allocationState,
  appSettings,
  leadAssignments,
  leads,
  paymentWebhookEvents,
  providers,
  providerServices,
  services,
  subscriptionPayments,
} from './schema.ts';
import {
  SEED_PROVIDER_SERVICES,
  SEED_SERVICES,
  getCurrentQuotaPeriod,
  normalizeMobileNumber,
  selectProvidersForLead,
} from '../lib/allocation.ts';
import { hashWebhookPayload, verifyWebhookSignature } from '../lib/webhook.ts';

const GLOBAL_ALLOCATION_LOCK_ID = 777001;
const PASSCODE_SETTING_KEY = 'admin_passcode_hash';

// Seed check runs lazily on first request (never eager pool.connect() at module load)
let seedCompleted = false;
let seedPromise: Promise<void> | null = null;

export async function ensureSeeded(): Promise<void> {
  if (seedCompleted) return;
  if (seedPromise) return seedPromise;

  seedPromise = (async () => {
    const currentPeriod = getCurrentQuotaPeriod();
    await db.transaction(async (tx) => {
      for (const svc of SEED_SERVICES) {
        await tx
          .insert(services)
          .values({
            id: svc.id,
            code: svc.code,
            name: svc.name,
            description: svc.description,
            mandatoryProviderIds: svc.mandatoryProviderIds,
            poolProviderIds: svc.poolProviderIds,
          })
          .onConflictDoNothing({ target: services.id });

        await tx
          .insert(allocationState)
          .values({
            serviceId: svc.id,
            lastRotatedProviderId: null,
            rotationCursor: 0,
          })
          .onConflictDoNothing({ target: allocationState.serviceId });
      }

      for (const entry of SEED_PROVIDER_SERVICES) {
        await tx
          .insert(providers)
          .values({
            id: entry.providerId,
            name: `Provider ${entry.providerId}`,
            email: `provider${entry.providerId}@prowider.example`,
            monthlyQuota: 10,
            leadsUsed: 0,
            quotaPeriod: currentPeriod,
            isActive: true,
            subscriptionStatus: 'active',
          })
          .onConflictDoNothing({ target: providers.id });

        for (const serviceId of entry.serviceIds) {
          await tx
            .insert(providerServices)
            .values({
              providerId: entry.providerId,
              serviceId,
            })
            .onConflictDoNothing({
              target: [providerServices.providerId, providerServices.serviceId],
            });
        }
      }
    });
    seedCompleted = true;
  })().catch((err) => {
    seedPromise = null;
    console.error('Database seed failed:', err);
    throw new Error('Failed to initialize database records.', { cause: err });
  });

  return seedPromise;
}

export async function getAdminPasscodeHash(): Promise<string | null> {
  await ensureSeeded();
  const rows = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, PASSCODE_SETTING_KEY))
    .limit(1);
  return rows[0]?.value ?? null;
}

export async function claimAdminPasscode(passcodeHash: string): Promise<boolean> {
  await ensureSeeded();
  const inserted = await db
    .insert(appSettings)
    .values({
      key: PASSCODE_SETTING_KEY,
      value: passcodeHash,
    })
    .onConflictDoNothing({ target: appSettings.key })
    .returning();
  return inserted.length > 0;
}

export interface CreateLeadInput {
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceId: number;
  description: string;
  simulateNotificationFailure?: boolean;
}

export interface CreateLeadResult {
  duplicate?: boolean;
  lead?: {
    id: number;
    customerName: string;
    mobileNumber: string;
    city: string;
    serviceId: number;
    serviceName: string;
    description: string;
    status: string;
    pendingReason: string | null;
    createdAt: Date;
  };
  assignments: Array<{
    id: number;
    providerId: number;
    providerName: string;
    role: string;
    notificationStatus: string;
    notificationError: string | null;
  }>;
}

export async function createAndAllocateLead(input: CreateLeadInput): Promise<CreateLeadResult> {
  await ensureSeeded();
  const mobile = normalizeMobileNumber(input.mobileNumber);

  try {
    return await db.transaction(async (tx) => {
      // Serialize allocation decisions across concurrent requests to prevent quota oversell & rotation races
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${GLOBAL_ALLOCATION_LOCK_ID})`);

      const [serviceRow] = await tx
        .select()
        .from(services)
        .where(eq(services.id, input.serviceId))
        .limit(1);

      if (!serviceRow) {
        throw new Error('INVALID_SERVICE');
      }

      // Insert lead atomically; unique index (mobile_number, service_id) blocks simultaneous duplicates
      const inserted = await tx
        .insert(leads)
        .values({
          customerName: input.customerName.trim(),
          mobileNumber: mobile,
          city: input.city.trim(),
          serviceId: input.serviceId,
          description: input.description.trim(),
          status: 'pending_allocation',
          pendingReason: null,
        })
        .onConflictDoNothing({
          target: [leads.mobileNumber, leads.serviceId],
        })
        .returning();

      if (inserted.length === 0) {
        return { duplicate: true, assignments: [] };
      }

      const leadRow = inserted[0];

      // Read rotation state + all providers inside locked transaction
      const [allocRow] = await tx
        .select()
        .from(allocationState)
        .where(eq(allocationState.serviceId, serviceRow.id))
        .limit(1);

      const providerRows = await tx
        .select()
        .from(providers)
        .orderBy(providers.id);

      const plan = selectProvidersForLead({
        rule: {
          id: serviceRow.id,
          code: serviceRow.code,
          name: serviceRow.name,
          description: serviceRow.description,
          mandatoryProviderIds: serviceRow.mandatoryProviderIds,
          poolProviderIds: serviceRow.poolProviderIds,
        },
        providers: providerRows.map((p) => ({
          id: p.id,
          name: p.name,
          monthlyQuota: p.monthlyQuota,
          leadsUsed: p.leadsUsed,
          isActive: p.isActive,
        })),
        lastRotatedProviderId: allocRow?.lastRotatedProviderId ?? null,
      });

      if (plan.status === 'pending_allocation') {
        const [updatedLead] = await tx
          .update(leads)
          .set({
            status: 'pending_allocation',
            pendingReason: plan.reason,
            updatedAt: new Date(),
          })
          .where(eq(leads.id, leadRow.id))
          .returning();

        return {
          lead: {
            id: updatedLead.id,
            customerName: updatedLead.customerName,
            mobileNumber: updatedLead.mobileNumber,
            city: updatedLead.city,
            serviceId: updatedLead.serviceId,
            serviceName: serviceRow.name,
            description: updatedLead.description,
            status: updatedLead.status,
            pendingReason: updatedLead.pendingReason,
            createdAt: updatedLead.createdAt,
          },
          assignments: [],
        };
      }

      // Atomic quota increment with safety guard (leads_used < monthly_quota)
      const createdAssignments: CreateLeadResult['assignments'] = [];
      const providerById = new Map(providerRows.map((p) => [p.id, p]));

      for (let i = 0; i < plan.selected.length; i++) {
        const pick = plan.selected[i];
        const updatedProv = await tx
          .update(providers)
          .set({
            leadsUsed: sql`${providers.leadsUsed} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(providers.id, pick.providerId),
              eq(providers.isActive, true),
              lt(providers.leadsUsed, providers.monthlyQuota),
            ),
          )
          .returning();

        if (updatedProv.length === 0) {
          // Throwing rolls back entire transaction so no partial allocation can persist
          throw new Error(`QUOTA_RACE_GUARD_FAILED:${pick.providerId}`);
        }

        // Simulate optional email notification failure on the last rotated provider for testing recovery
        const shouldFailNotification =
          Boolean(input.simulateNotificationFailure) && i === plan.selected.length - 1;

        const [assignment] = await tx
          .insert(leadAssignments)
          .values({
            leadId: leadRow.id,
            providerId: pick.providerId,
            role: pick.role,
            notificationStatus: shouldFailNotification ? 'failed' : 'sent',
            notificationError: shouldFailNotification
              ? 'Simulated SMTP 550 timeout while delivering email notification'
              : null,
            notificationAttempts: 1,
            lastNotifiedAt: shouldFailNotification ? null : new Date(),
          })
          .returning();

        createdAssignments.push({
          id: assignment.id,
          providerId: pick.providerId,
          providerName: providerById.get(pick.providerId)?.name ?? `Provider ${pick.providerId}`,
          role: pick.role,
          notificationStatus: assignment.notificationStatus,
          notificationError: assignment.notificationError,
        });
      }

      // Persist updated rotation pointer so rules survive restarts
      await tx
        .update(allocationState)
        .set({
          lastRotatedProviderId: plan.nextLastRotatedProviderId,
          rotationCursor: sql`${allocationState.rotationCursor} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(allocationState.serviceId, serviceRow.id));

      const [updatedLead] = await tx
        .update(leads)
        .set({
          status: 'allocated',
          pendingReason: null,
          updatedAt: new Date(),
        })
        .where(eq(leads.id, leadRow.id))
        .returning();

      return {
        lead: {
          id: updatedLead.id,
          customerName: updatedLead.customerName,
          mobileNumber: updatedLead.mobileNumber,
          city: updatedLead.city,
          serviceId: updatedLead.serviceId,
          serviceName: serviceRow.name,
          description: updatedLead.description,
          status: updatedLead.status,
          pendingReason: updatedLead.pendingReason,
          createdAt: updatedLead.createdAt,
        },
        assignments: createdAssignments,
      };
    });
  } catch (err: unknown) {
    const pgCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (pgCode === '23505') {
      return { duplicate: true, assignments: [] };
    }
    if (err instanceof Error && err.message === 'INVALID_SERVICE') {
      throw err;
    }
    console.error('Lead creation/allocation failed:', err);
    throw new Error('Could not save and allocate enquiry. Please try again.', { cause: err });
  }
}

export async function retryPendingLeadAllocation(leadId: number) {
  await ensureSeeded();
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${GLOBAL_ALLOCATION_LOCK_ID})`);

      const [leadRow] = await tx.select().from(leads).where(eq(leads.id, leadId)).limit(1);
      if (!leadRow) {
        return { notFound: true as const };
      }

      if (leadRow.status === 'allocated') {
        return { alreadyAllocated: true as const, lead: leadRow };
      }

      const [serviceRow] = await tx
        .select()
        .from(services)
        .where(eq(services.id, leadRow.serviceId))
        .limit(1);

      if (!serviceRow) {
        throw new Error('Service missing for pending lead.');
      }

      const [allocRow] = await tx
        .select()
        .from(allocationState)
        .where(eq(allocationState.serviceId, serviceRow.id))
        .limit(1);

      const providerRows = await tx.select().from(providers).orderBy(providers.id);
      const plan = selectProvidersForLead({
        rule: {
          id: serviceRow.id,
          code: serviceRow.code,
          name: serviceRow.name,
          description: serviceRow.description,
          mandatoryProviderIds: serviceRow.mandatoryProviderIds,
          poolProviderIds: serviceRow.poolProviderIds,
        },
        providers: providerRows.map((p) => ({
          id: p.id,
          name: p.name,
          monthlyQuota: p.monthlyQuota,
          leadsUsed: p.leadsUsed,
          isActive: p.isActive,
        })),
        lastRotatedProviderId: allocRow?.lastRotatedProviderId ?? null,
      });

      if (plan.status === 'pending_allocation') {
        const [updated] = await tx
          .update(leads)
          .set({ pendingReason: plan.reason, updatedAt: new Date() })
          .where(eq(leads.id, leadId))
          .returning();
        return { allocated: false as const, lead: updated, reason: plan.reason };
      }

      for (const pick of plan.selected) {
        const updatedProv = await tx
          .update(providers)
          .set({ leadsUsed: sql`${providers.leadsUsed} + 1`, updatedAt: new Date() })
          .where(
            and(
              eq(providers.id, pick.providerId),
              eq(providers.isActive, true),
              lt(providers.leadsUsed, providers.monthlyQuota),
            ),
          )
          .returning();

        if (updatedProv.length === 0) {
          throw new Error(`QUOTA_RACE_GUARD_FAILED:${pick.providerId}`);
        }

        await tx
          .insert(leadAssignments)
          .values({
            leadId,
            providerId: pick.providerId,
            role: pick.role,
            notificationStatus: 'sent',
            notificationError: null,
            notificationAttempts: 1,
            lastNotifiedAt: new Date(),
          })
          .onConflictDoNothing({
            target: [leadAssignments.leadId, leadAssignments.providerId],
          });
      }

      await tx
        .update(allocationState)
        .set({
          lastRotatedProviderId: plan.nextLastRotatedProviderId,
          rotationCursor: sql`${allocationState.rotationCursor} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(allocationState.serviceId, serviceRow.id));

      const [updated] = await tx
        .update(leads)
        .set({ status: 'allocated', pendingReason: null, updatedAt: new Date() })
        .where(eq(leads.id, leadId))
        .returning();

      return { allocated: true as const, lead: updated, selected: plan.selected };
    });
  } catch (err) {
    console.error('Retry allocation failed:', err);
    throw new Error('Failed to retry pending lead allocation.', { cause: err });
  }
}

export async function retryFailedNotification(assignmentId: number) {
  await ensureSeeded();
  try {
    const [existing] = await db
      .select()
      .from(leadAssignments)
      .where(eq(leadAssignments.id, assignmentId))
      .limit(1);

    if (!existing) return { notFound: true as const };

    // Retrying updates notification metadata only — never creates a duplicate lead assignment
    const [updated] = await db
      .update(leadAssignments)
      .set({
        notificationStatus: 'sent',
        notificationError: null,
        notificationAttempts: sql`${leadAssignments.notificationAttempts} + 1`,
        lastNotifiedAt: new Date(),
      })
      .where(eq(leadAssignments.id, assignmentId))
      .returning();

    return { notFound: false as const, assignment: updated };
  } catch (err) {
    console.error('Notification retry failed:', err);
    throw new Error('Failed to retry provider notification.', { cause: err });
  }
}

export async function getServicesWithState() {
  await ensureSeeded();
  const serviceRows = await db.select().from(services).orderBy(services.id);
  const stateRows = await db.select().from(allocationState);
  const stateMap = new Map(stateRows.map((s) => [s.serviceId, s]));

  return serviceRows.map((s) => ({
    id: s.id,
    code: s.code,
    name: s.name,
    description: s.description,
    mandatoryProviderIds: s.mandatoryProviderIds,
    poolProviderIds: s.poolProviderIds,
    lastRotatedProviderId: stateMap.get(s.id)?.lastRotatedProviderId ?? null,
    rotationCursor: stateMap.get(s.id)?.rotationCursor ?? 0,
  }));
}

export async function getDashboardData(params: {
  search?: string;
  serviceId?: number | null;
  page?: number;
  pageSize?: number;
}) {
  await ensureSeeded();
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(50, Math.max(1, params.pageSize ?? 10));
  const search = (params.search ?? '').trim();

  const [providerRows, svcRows, psRows, stateRows] = await Promise.all([
    db.select().from(providers).orderBy(providers.id),
    db.select().from(services).orderBy(services.id),
    db.select().from(providerServices),
    db.select().from(allocationState),
  ]);

  const svcMap = new Map(svcRows.map((s) => [s.id, s]));
  const stateMap = new Map(stateRows.map((s) => [s.serviceId, s]));

  // Build filtered assignments per provider from PostgreSQL
  const conditions = [];
  if (params.serviceId) {
    conditions.push(eq(leads.serviceId, params.serviceId));
  }
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(
      or(
        ilike(leads.customerName, pattern),
        ilike(leads.mobileNumber, pattern),
        ilike(leads.city, pattern),
        ilike(leads.description, pattern),
      ),
    );
  }

  const assignmentRows = await db
    .select({
      assignmentId: leadAssignments.id,
      leadId: leads.id,
      providerId: leadAssignments.providerId,
      role: leadAssignments.role,
      notificationStatus: leadAssignments.notificationStatus,
      notificationError: leadAssignments.notificationError,
      notificationAttempts: leadAssignments.notificationAttempts,
      assignedAt: leadAssignments.assignedAt,
      customerName: leads.customerName,
      mobileNumber: leads.mobileNumber,
      city: leads.city,
      serviceId: leads.serviceId,
      description: leads.description,
    })
    .from(leadAssignments)
    .innerJoin(leads, eq(leadAssignments.leadId, leads.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(leadAssignments.assignedAt), desc(leadAssignments.id));

  const assignmentsByProvider = new Map<number, typeof assignmentRows>();
  for (const row of assignmentRows) {
    const list = assignmentsByProvider.get(row.providerId) ?? [];
    list.push(row);
    assignmentsByProvider.set(row.providerId, list);
  }

  const [pendingLeads, failedNotifications] = await Promise.all([
    db
      .select({
        id: leads.id,
        customerName: leads.customerName,
        mobileNumber: leads.mobileNumber,
        city: leads.city,
        serviceId: leads.serviceId,
        description: leads.description,
        pendingReason: leads.pendingReason,
        createdAt: leads.createdAt,
      })
      .from(leads)
      .where(eq(leads.status, 'pending_allocation'))
      .orderBy(desc(leads.createdAt)),
    db
      .select({
        assignmentId: leadAssignments.id,
        leadId: leadAssignments.leadId,
        providerId: leadAssignments.providerId,
        notificationError: leadAssignments.notificationError,
        notificationAttempts: leadAssignments.notificationAttempts,
        customerName: leads.customerName,
        serviceId: leads.serviceId,
      })
      .from(leadAssignments)
      .innerJoin(leads, eq(leadAssignments.leadId, leads.id))
      .where(eq(leadAssignments.notificationStatus, 'failed'))
      .orderBy(desc(leadAssignments.assignedAt)),
  ]);

  const totalLeadsRes = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(leads);

  const providersPayload = providerRows.map((p) => {
    const offeredIds = psRows
      .filter((ps) => ps.providerId === p.id)
      .map((ps) => ps.serviceId)
      .sort((a, b) => a - b);

    const allLeadsForProvider = assignmentsByProvider.get(p.id) ?? [];
    const totalFiltered = allLeadsForProvider.length;
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
    const safePage = Math.min(page, totalPages);
    const slice = allLeadsForProvider.slice((safePage - 1) * pageSize, safePage * pageSize);

    return {
      id: p.id,
      name: p.name,
      email: p.email,
      servicesOffered: offeredIds.map((id) => ({
        id,
        name: svcMap.get(id)?.name ?? `Service ${id}`,
      })),
      monthlyQuota: p.monthlyQuota,
      leadsUsed: p.leadsUsed,
      remainingQuota: Math.max(0, p.monthlyQuota - p.leadsUsed),
      quotaPeriod: p.quotaPeriod,
      isActive: p.isActive,
      subscriptionStatus: p.subscriptionStatus,
      totalFilteredLeads: totalFiltered,
      page: safePage,
      totalPages,
      leads: slice.map((item) => ({
        assignmentId: item.assignmentId,
        leadId: item.leadId,
        role: item.role,
        customerName: item.customerName,
        mobileNumber: item.mobileNumber,
        city: item.city,
        serviceId: item.serviceId,
        serviceName: svcMap.get(item.serviceId)?.name ?? `Service ${item.serviceId}`,
        description: item.description,
        notificationStatus: item.notificationStatus,
        notificationError: item.notificationError,
        notificationAttempts: item.notificationAttempts,
        receivedAt: item.assignedAt,
      })),
    };
  });

  return {
    summary: {
      totalLeads: totalLeadsRes[0]?.count ?? 0,
      pendingAllocations: pendingLeads.length,
      failedNotifications: failedNotifications.length,
      totalRemainingQuota: providerRows.reduce(
        (sum, p) => sum + Math.max(0, p.monthlyQuota - p.leadsUsed),
        0,
      ),
      activeProviders: providerRows.filter((p) => p.isActive).length,
    },
    services: svcRows.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      mandatoryProviderIds: s.mandatoryProviderIds,
      poolProviderIds: s.poolProviderIds,
      lastRotatedProviderId: stateMap.get(s.id)?.lastRotatedProviderId ?? null,
      rotationCursor: stateMap.get(s.id)?.rotationCursor ?? 0,
    })),
    providers: providersPayload,
    pendingLeads: pendingLeads.map((l) => ({
      ...l,
      serviceName: svcMap.get(l.serviceId)?.name ?? `Service ${l.serviceId}`,
    })),
    failedNotifications: failedNotifications.map((f) => ({
      ...f,
      providerName: providerRows.find((p) => p.id === f.providerId)?.name ?? `Provider ${f.providerId}`,
      serviceName: svcMap.get(f.serviceId)?.name ?? `Service ${f.serviceId}`,
    })),
  };
}

export async function toggleProviderActive(providerId: number, isActive: boolean) {
  await ensureSeeded();
  const [updated] = await db
    .update(providers)
    .set({ isActive, updatedAt: new Date() })
    .where(eq(providers.id, providerId))
    .returning();
  return updated ?? null;
}

export async function createSubscriptionPayment(providerId: number) {
  await ensureSeeded();
  const [provider] = await db
    .select()
    .from(providers)
    .where(eq(providers.id, providerId))
    .limit(1);

  if (!provider) return null;

  const paymentRef = `pay_${providerId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

  return await db.transaction(async (tx) => {
    const [payment] = await tx
      .insert(subscriptionPayments)
      .values({
        providerId,
        paymentRef,
        amountCents: 4900,
        currency: 'USD',
        status: 'pending',
        quotaResetApplied: false,
      })
      .returning();

    // Mark subscription as pending — NEVER activate subscription until signed webhook confirms payment
    await tx
      .update(providers)
      .set({ subscriptionStatus: 'pending', updatedAt: new Date() })
      .where(eq(providers.id, providerId));

    return payment;
  });
}

export async function processPaymentWebhook(params: {
  rawBody: string;
  signatureHeader: string | undefined;
  webhookSecret: string;
  eventId: string;
  eventType: 'payment.succeeded' | 'payment.failed';
  paymentRef: string;
}) {
  await ensureSeeded();
  const payloadHash = hashWebhookPayload(params.rawBody);
  const signatureValid = verifyWebhookSignature(
    params.rawBody,
    params.signatureHeader,
    params.webhookSecret,
  );

  if (!signatureValid) {
    // Log rejected invalid signature with a unique suffix so real eventId is not poisoned
    const auditId = `${params.eventId}_bad_sig_${crypto.randomBytes(4).toString('hex')}`;
    await db.insert(paymentWebhookEvents).values({
      eventId: auditId,
      paymentRef: params.paymentRef,
      eventType: params.eventType,
      signatureValid: false,
      processingStatus: 'invalid_signature',
      message: 'Webhook rejected: HMAC-SHA256 signature verification failed.',
      payloadHash,
    });
    return {
      httpStatus: 401,
      status: 'invalid_signature',
      message: 'Invalid webhook signature.',
    };
  }

  return await db.transaction(async (tx) => {
    // Lock against concurrent duplicate deliveries of the same eventId
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${GLOBAL_ALLOCATION_LOCK_ID + 1})`);

    const existingEvent = await tx
      .select()
      .from(paymentWebhookEvents)
      .where(eq(paymentWebhookEvents.eventId, params.eventId))
      .limit(1);

    if (existingEvent.length > 0) {
      return {
        httpStatus: 200,
        status: 'duplicate_ignored',
        message: `Duplicate event "${params.eventId}" ignored. Quota was not reset again.`,
        event: existingEvent[0],
      };
    }

    const [payment] = await tx
      .select()
      .from(subscriptionPayments)
      .where(eq(subscriptionPayments.paymentRef, params.paymentRef))
      .limit(1);

    if (!payment) {
      const [ev] = await tx
        .insert(paymentWebhookEvents)
        .values({
          eventId: params.eventId,
          paymentRef: params.paymentRef,
          eventType: params.eventType,
          signatureValid: true,
          processingStatus: 'payment_not_found',
          message: `Payment reference "${params.paymentRef}" not found.`,
          payloadHash,
        })
        .returning();
      return {
        httpStatus: 404,
        status: 'payment_not_found',
        message: `Payment reference "${params.paymentRef}" not found.`,
        event: ev,
      };
    }

    if (params.eventType === 'payment.failed') {
      await tx
        .update(subscriptionPayments)
        .set({ status: 'failed', updatedAt: new Date() })
        .where(eq(subscriptionPayments.id, payment.id));

      await tx
        .update(providers)
        .set({ subscriptionStatus: 'past_due', updatedAt: new Date() })
        .where(eq(providers.id, payment.providerId));

      const [ev] = await tx
        .insert(paymentWebhookEvents)
        .values({
          eventId: params.eventId,
          paymentRef: params.paymentRef,
          eventType: params.eventType,
          signatureValid: true,
          processingStatus: 'failed',
          message: `Payment failed for Provider ${payment.providerId}. Subscription not activated and quota unchanged.`,
          payloadHash,
        })
        .returning();

      return {
        httpStatus: 200,
        status: 'failed',
        message: `Payment failure recorded for Provider ${payment.providerId}. Quota unchanged.`,
        event: ev,
        providerId: payment.providerId,
      };
    }

    // Double-guard: even with a DIFFERENT eventId, never reset quota twice for the SAME paymentRef
    if (payment.quotaResetApplied) {
      const [ev] = await tx
        .insert(paymentWebhookEvents)
        .values({
          eventId: params.eventId,
          paymentRef: params.paymentRef,
          eventType: params.eventType,
          signatureValid: true,
          processingStatus: 'duplicate_ignored',
          message: `Payment "${params.paymentRef}" already applied quota reset. Repeated call ignored.`,
          payloadHash,
        })
        .returning();
      return {
        httpStatus: 200,
        status: 'duplicate_ignored',
        message: `Payment "${params.paymentRef}" already processed. Quota was not reset again.`,
        event: ev,
      };
    }

    await tx
      .update(subscriptionPayments)
      .set({
        status: 'succeeded',
        quotaResetApplied: true,
        updatedAt: new Date(),
      })
      .where(eq(subscriptionPayments.id, payment.id));

    await tx
      .update(providers)
      .set({
        subscriptionStatus: 'active',
        isActive: true,
        monthlyQuota: 10,
        leadsUsed: 0,
        quotaPeriod: getCurrentQuotaPeriod(),
        updatedAt: new Date(),
      })
      .where(eq(providers.id, payment.providerId));

    const [ev] = await tx
      .insert(paymentWebhookEvents)
      .values({
        eventId: params.eventId,
        paymentRef: params.paymentRef,
        eventType: params.eventType,
        signatureValid: true,
        processingStatus: 'processed',
        message: `Payment confirmed for Provider ${payment.providerId}. Subscription active and monthly quota reset to 10.`,
        payloadHash,
      })
      .returning();

    return {
      httpStatus: 200,
      status: 'processed',
      message: `Subscription activated for Provider ${payment.providerId} and monthly quota reset to 10.`,
      event: ev,
      providerId: payment.providerId,
    };
  });
}

export async function getPaymentAndWebhookHistory() {
  await ensureSeeded();
  const [payments, events] = await Promise.all([
    db
      .select()
      .from(subscriptionPayments)
      .orderBy(desc(subscriptionPayments.createdAt))
      .limit(30),
    db
      .select()
      .from(paymentWebhookEvents)
      .orderBy(desc(paymentWebhookEvents.receivedAt))
      .limit(40),
  ]);

  return { payments, events };
}
