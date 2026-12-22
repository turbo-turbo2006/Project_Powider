import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import {
  claimAdminPasscode,
  createAndAllocateLead,
  createSubscriptionPayment,
  getAdminPasscodeHash,
  getDashboardData,
  getPaymentAndWebhookHistory,
  getServicesWithState,
  processPaymentWebhook,
  retryFailedNotification,
  retryPendingLeadAllocation,
  toggleProviderActive,
} from './src/db/repository.ts';
import {
  hashPasscode,
  signAdminSessionToken,
  verifyPasscode,
} from './src/lib/auth-crypto.ts';
import { normalizeMobileNumber } from './src/lib/allocation.ts';
import { computeWebhookSignature } from './src/lib/webhook.ts';
import { addSseClient, broadcastEvent } from './src/lib/sse.ts';
import {
  requireAdmin,
  resolveAdminToken,
  type AuthRequest,
} from './src/middleware/auth.ts';

interface RawBodyRequest extends Request {
  rawBody?: string;
}

const EPHEMERAL_WEBHOOK_SECRET = crypto.randomBytes(32).toString('hex');
function getWebhookSecret(): string {
  const configured = (process.env['PAYMENT_WEBHOOK_SECRET'] ?? '').trim();
  return configured.length > 0 ? configured : EPHEMERAL_WEBHOOK_SECRET;
}

const enquirySchema = z.object({
  customerName: z.string().trim().min(2, 'Customer name must be at least 2 characters').max(120),
  mobileNumber: z
    .string()
    .trim()
    .transform((v) => normalizeMobileNumber(v))
    .refine((v) => v.length >= 10 && v.length <= 15, {
      message: 'Mobile number must contain 10 to 15 digits',
    }),
  city: z.string().trim().min(2, 'City must be at least 2 characters').max(80),
  serviceId: z.coerce.number().int().min(1).max(3),
  description: z.string().trim().min(5, 'Description must be at least 5 characters').max(1000),
  simulateNotificationFailure: z.boolean().optional(),
});

const webhookPayloadSchema = z.object({
  eventId: z.string().trim().min(3).max(120),
  eventType: z.enum(['payment.succeeded', 'payment.failed']).default('payment.succeeded'),
  paymentRef: z.string().trim().min(3).max(120),
});

const subscribeSchema = z.object({
  providerId: z.coerce.number().int().min(1).max(8),
});

const generateLeadsSchema = z.object({
  count: z.union([z.literal(1), z.literal(10), z.literal(20)]),
  serviceId: z.union([z.coerce.number().int().min(1).max(3), z.literal('mixed')]).default('mixed'),
  simulateNotificationFailure: z.boolean().optional().default(false),
});

const simulateWebhookSchema = z.object({
  mode: z.enum(['success', 'failed', 'duplicate', 'invalid_signature']),
  paymentRef: z.string().trim().min(3).max(120),
  eventId: z.string().trim().min(3).max(120).optional(),
});

const passcodeSchema = z.object({
  passcode: z.string().min(6, 'Passcode must be at least 6 characters').max(128),
});

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    express.json({
      limit: '256kb',
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = buf.toString('utf8');
      },
    }),
  );

  // --- Public Read & Real-Time Stream APIs ---

  app.get('/api/services', async (_req: Request, res: Response) => {
    try {
      const data = await getServicesWithState();
      res.json({ services: data });
    } catch (error) {
      console.error('GET /api/services failed:', error);
      res.status(500).json({ error: 'Unable to load services.' });
    }
  });

  app.get('/api/dashboard', async (req: Request, res: Response) => {
    try {
      const search = typeof req.query['search'] === 'string' ? req.query['search'] : '';
      const rawService = req.query['serviceId'];
      const serviceId =
        typeof rawService === 'string' && /^[1-3]$/.test(rawService)
          ? Number(rawService)
          : null;
      const page =
        typeof req.query['page'] === 'string' ? Math.max(1, Number(req.query['page']) || 1) : 1;
      const pageSize =
        typeof req.query['pageSize'] === 'string'
          ? Math.min(50, Math.max(1, Number(req.query['pageSize']) || 5))
          : 5;

      const data = await getDashboardData({ search, serviceId, page, pageSize });
      res.json(data);
    } catch (error) {
      console.error('GET /api/dashboard failed:', error);
      res.status(500).json({ error: 'Unable to load provider dashboard.' });
    }
  });

  app.get('/api/events', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    res.write(
      `event: connected\ndata: ${JSON.stringify({
        type: 'connected',
        timestamp: new Date().toISOString(),
        data: {},
      })}\n\n`,
    );

    const removeClient = addSseClient(res);
    const keepAlive = setInterval(() => {
      try {
        res.write(': keep-alive\n\n');
      } catch {
        clearInterval(keepAlive);
        removeClient();
      }
    }, 20000);

    req.on('close', () => {
      clearInterval(keepAlive);
      removeClient();
    });
  });

  // --- Public Customer Enquiry Endpoint ---

  app.post('/api/enquiries', async (req: Request, res: Response) => {
    const parsed = enquirySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid enquiry details.',
        issues: parsed.error.issues,
      });
      return;
    }

    try {
      const result = await createAndAllocateLead(parsed.data);

      if (result.duplicate) {
        res.status(409).json({
          error: `Duplicate enquiry blocked: mobile number ${parsed.data.mobileNumber} has already submitted an enquiry for Service ${parsed.data.serviceId}.`,
        });
        return;
      }

      broadcastEvent('lead:created', {
        leadId: result.lead?.id,
        serviceId: result.lead?.serviceId,
        status: result.lead?.status,
        providerIds: result.assignments.map((a) => a.providerId),
      });

      res.status(201).json({
        message:
          result.lead?.status === 'allocated'
            ? `Enquiry saved and distributed to ${result.assignments.length} providers.`
            : `Enquiry saved as pending allocation: ${result.lead?.pendingReason}`,
        lead: result.lead,
        assignments: result.assignments,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'INVALID_SERVICE') {
        res.status(400).json({ error: 'Selected service does not exist.' });
        return;
      }
      console.error('POST /api/enquiries failed:', error);
      res.status(500).json({ error: 'Failed to submit enquiry. Please try again.' });
    }
  });

  // --- Admin Auth Endpoints for /test-tools & Privileged Actions ---

  app.get('/api/auth/status', async (req: Request, res: Response) => {
    try {
      const envConfigured = Boolean((process.env['TEST_TOOLS_PASSCODE'] ?? '').trim());
      const dbHash = envConfigured ? null : await getAdminPasscodeHash();
      const caller = await resolveAdminToken(req.headers.authorization);

      res.json({
        authenticated: Boolean(caller),
        subject: caller?.subject ?? null,
        authMethod: caller?.method ?? null,
        passcodeMode: envConfigured ? 'env' : dbHash ? 'claimed' : 'unclaimed',
        webhookSecretSource: (process.env['PAYMENT_WEBHOOK_SECRET'] ?? '').trim()
          ? 'env'
          : 'session',
      });
    } catch (error) {
      console.error('GET /api/auth/status failed:', error);
      res.status(500).json({ error: 'Unable to check authentication status.' });
    }
  });

  app.post('/api/auth/claim-passcode', async (req: Request, res: Response) => {
    const envConfigured = Boolean((process.env['TEST_TOOLS_PASSCODE'] ?? '').trim());
    if (envConfigured) {
      res.status(409).json({
        error: 'An administrator passcode is already configured via environment variables.',
      });
      return;
    }

    const parsed = passcodeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid passcode.' });
      return;
    }

    try {
      const hash = hashPasscode(parsed.data.passcode);
      const claimed = await claimAdminPasscode(hash);
      if (!claimed) {
        res.status(409).json({
          error: 'Testing panel passcode has already been claimed. Please sign in instead.',
        });
        return;
      }

      const token = signAdminSessionToken('admin-passcode');
      res.status(201).json({
        message: 'Administrator passcode set and signed in.',
        token,
        subject: 'admin-passcode',
      });
    } catch (error) {
      console.error('POST /api/auth/claim-passcode failed:', error);
      res.status(500).json({ error: 'Unable to save administrator passcode.' });
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const parsed = passcodeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter your administrator passcode.' });
      return;
    }

    try {
      const envPasscode = (process.env['TEST_TOOLS_PASSCODE'] ?? '').trim();
      let valid = false;

      if (envPasscode) {
        const a = Buffer.from(parsed.data.passcode, 'utf8');
        const b = Buffer.from(envPasscode, 'utf8');
        valid = a.length === b.length && crypto.timingSafeEqual(a, b);
      } else {
        const dbHash = await getAdminPasscodeHash();
        if (!dbHash) {
          res.status(409).json({
            error: 'No passcode has been configured yet. Create one first.',
          });
          return;
        }
        valid = verifyPasscode(parsed.data.passcode, dbHash);
      }

      if (!valid) {
        res.status(401).json({ error: 'Incorrect passcode.' });
        return;
      }

      const token = signAdminSessionToken('admin-passcode');
      res.json({
        token,
        subject: 'admin-passcode',
      });
    } catch (error) {
      console.error('POST /api/auth/login failed:', error);
      res.status(500).json({ error: 'Unable to verify passcode.' });
    }
  });

  // --- Subscription Creation & Payment Webhook ---

  app.post('/api/subscribe', requireAdmin, async (req: AuthRequest, res: Response) => {
    const parsed = subscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Select a valid provider (1–8).' });
      return;
    }

    try {
      const payment = await createSubscriptionPayment(parsed.data.providerId);
      if (!payment) {
        res.status(404).json({ error: 'Provider not found.' });
        return;
      }

      broadcastEvent('payment:updated', {
        providerId: payment.providerId,
        paymentRef: payment.paymentRef,
        status: payment.status,
      });

      res.status(201).json({
        message: `Pending subscription payment created for Provider ${payment.providerId}. Subscription will activate only after verified webhook confirmation.`,
        payment,
      });
    } catch (error) {
      console.error('POST /api/subscribe failed:', error);
      res.status(500).json({ error: 'Failed to create pending subscription payment.' });
    }
  });

  app.post('/api/webhook/payment-success', async (req: RawBodyRequest, res: Response) => {
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    const signatureHeader =
      (req.headers['x-webhook-signature'] as string | undefined) ??
      (req.headers['x-signature'] as string | undefined);

    const parsed = webhookPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid webhook payload.',
      });
      return;
    }

    try {
      const outcome = await processPaymentWebhook({
        rawBody,
        signatureHeader,
        webhookSecret: getWebhookSecret(),
        eventId: parsed.data.eventId,
        eventType: parsed.data.eventType,
        paymentRef: parsed.data.paymentRef,
      });

      broadcastEvent('webhook:received', {
        eventId: parsed.data.eventId,
        status: outcome.status,
        paymentRef: parsed.data.paymentRef,
      });

      if (outcome.status === 'processed' || outcome.status === 'failed') {
        broadcastEvent('provider:updated', {
          providerId: 'providerId' in outcome ? outcome.providerId : undefined,
        });
      }

      res.status(outcome.httpStatus).json({
        status: outcome.status,
        message: outcome.message,
      });
    } catch (error) {
      console.error('POST /api/webhook/payment-success failed:', error);
      res.status(500).json({ error: 'Webhook processing error.' });
    }
  });

  // --- Protected Testing Panel Routes ---

  app.get('/api/test-tools/history', requireAdmin, async (_req: AuthRequest, res: Response) => {
    try {
      const data = await getPaymentAndWebhookHistory();
      res.json(data);
    } catch (error) {
      console.error('GET /api/test-tools/history failed:', error);
      res.status(500).json({ error: 'Unable to load payment and webhook history.' });
    }
  });

  app.post('/api/test-tools/generate-leads', requireAdmin, async (req: AuthRequest, res: Response) => {
    const parsed = generateLeadsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Choose 1, 10, or 20 test leads.' });
      return;
    }

    const cities = ['Mumbai', 'Bengaluru', 'Pune', 'Hyderabad', 'Delhi', 'Chennai'];
    const names = [
      'Aarav Mehta',
      'Priya Nair',
      'Rohan Kulkarni',
      'Ananya Iyer',
      'Vikram Desai',
      'Sneha Joshi',
      'Kabir Rao',
      'Meera Sharma',
    ];
    const batchBase = Date.now().toString().slice(-6);

    const jobs = Array.from({ length: parsed.data.count }, (_, idx) => {
      const serviceId =
        parsed.data.serviceId === 'mixed' ? ((idx % 3) + 1) : parsed.data.serviceId;
      const suffix = String(idx).padStart(2, '0');
      const mobileNumber = `9${batchBase}${suffix}${Math.floor(Math.random() * 9)}`;
      return createAndAllocateLead({
        customerName: `${names[idx % names.length]} #${idx + 1}`,
        mobileNumber,
        city: cities[idx % cities.length],
        serviceId,
        description: `Simultaneous test batch requirement for Service ${serviceId} (request ${idx + 1}/${parsed.data.count}).`,
        simulateNotificationFailure: parsed.data.simulateNotificationFailure && idx === 0,
      });
    });

    const settled = await Promise.allSettled(jobs);
    let allocated = 0;
    let pending = 0;
    let duplicates = 0;
    let failed = 0;
    const details: Array<Record<string, unknown>> = [];

    for (const item of settled) {
      if (item.status === 'fulfilled') {
        const value = item.value;
        if (value.duplicate) {
          duplicates++;
        } else if (value.lead?.status === 'allocated') {
          allocated++;
          details.push({
            leadId: value.lead.id,
            serviceId: value.lead.serviceId,
            status: 'allocated',
            providers: value.assignments.map((a) => `Provider ${a.providerId}`),
            failedNotification: value.assignments.some((a) => a.notificationStatus === 'failed'),
          });
        } else {
          pending++;
          details.push({
            leadId: value.lead?.id,
            serviceId: value.lead?.serviceId,
            status: 'pending_allocation',
            reason: value.lead?.pendingReason,
          });
        }
      } else {
        failed++;
      }
    }

    broadcastEvent('lead:created', {
      batchCount: parsed.data.count,
      allocated,
      pending,
    });

    res.json({
      requested: parsed.data.count,
      allocated,
      pending,
      duplicates,
      failed,
      details,
    });
  });

  app.post('/api/test-tools/simulate-webhook', requireAdmin, async (req: AuthRequest, res: Response) => {
    const parsed = simulateWebhookSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Select a valid payment reference and webhook mode.' });
      return;
    }

    const eventType =
      parsed.data.mode === 'failed' ? 'payment.failed' : 'payment.succeeded';
    const eventId =
      parsed.data.eventId ??
      `evt_${parsed.data.mode}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

    const bodyObj = {
      eventId,
      eventType,
      paymentRef: parsed.data.paymentRef,
    };
    const rawBody = JSON.stringify(bodyObj);
    const signature =
      parsed.data.mode === 'invalid_signature'
        ? 'deadbeef'.repeat(8)
        : computeWebhookSignature(rawBody, getWebhookSecret());

    try {
      const outcome = await processPaymentWebhook({
        rawBody,
        signatureHeader: `sha256=${signature}`,
        webhookSecret: getWebhookSecret(),
        eventId,
        eventType,
        paymentRef: parsed.data.paymentRef,
      });

      broadcastEvent('webhook:received', {
        eventId,
        status: outcome.status,
        paymentRef: parsed.data.paymentRef,
      });

      if (outcome.status === 'processed' || outcome.status === 'failed') {
        broadcastEvent('provider:updated', {
          providerId: 'providerId' in outcome ? outcome.providerId : undefined,
        });
      }

      res.status(outcome.httpStatus).json({
        eventId,
        status: outcome.status,
        message: outcome.message,
      });
    } catch (error) {
      console.error('POST /api/test-tools/simulate-webhook failed:', error);
      res.status(500).json({ error: 'Failed to execute webhook simulation.' });
    }
  });

  app.post(
    '/api/test-tools/providers/:id/toggle',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      const providerId = Number(req.params['id']);
      if (!Number.isInteger(providerId) || providerId < 1 || providerId > 8) {
        res.status(400).json({ error: 'Invalid provider ID.' });
        return;
      }
      const isActive = Boolean(req.body?.isActive);
      try {
        const updated = await toggleProviderActive(providerId, isActive);
        if (!updated) {
          res.status(404).json({ error: 'Provider not found.' });
          return;
        }
        broadcastEvent('provider:updated', { providerId, isActive });
        res.json({
          message: `${updated.name} marked ${isActive ? 'active' : 'inactive'}.`,
          provider: updated,
        });
      } catch (error) {
        console.error('Toggle provider failed:', error);
        res.status(500).json({ error: 'Failed to update provider status.' });
      }
    },
  );

  app.post(
    '/api/test-tools/leads/:id/retry',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      const leadId = Number(req.params['id']);
      if (!Number.isInteger(leadId) || leadId < 1) {
        res.status(400).json({ error: 'Invalid lead ID.' });
        return;
      }
      try {
        const outcome = await retryPendingLeadAllocation(leadId);
        if ('notFound' in outcome && outcome.notFound) {
          res.status(404).json({ error: 'Lead not found.' });
          return;
        }
        broadcastEvent('lead:retried', { leadId });
        if ('allocated' in outcome && outcome.allocated) {
          res.json({
            allocated: true,
            message: `Lead #${leadId} allocated to 3 providers.`,
          });
        } else {
          res.json({
            allocated: false,
            message:
              'reason' in outcome
                ? `Still pending: ${outcome.reason}`
                : 'Lead is already allocated.',
          });
        }
      } catch (error) {
        console.error('Retry allocation failed:', error);
        res.status(500).json({ error: 'Failed to retry lead allocation.' });
      }
    },
  );

  app.post(
    '/api/test-tools/notifications/:assignmentId/retry',
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      const assignmentId = Number(req.params['assignmentId']);
      if (!Number.isInteger(assignmentId) || assignmentId < 1) {
        res.status(400).json({ error: 'Invalid assignment ID.' });
        return;
      }
      try {
        const outcome = await retryFailedNotification(assignmentId);
        if (outcome.notFound) {
          res.status(404).json({ error: 'Lead assignment not found.' });
          return;
        }
        broadcastEvent('notification:retried', { assignmentId });
        res.json({
          message: `Notification resent for assignment #${assignmentId} without duplicating the lead.`,
          assignment: outcome.assignment,
        });
      } catch (error) {
        console.error('Retry notification failed:', error);
        res.status(500).json({ error: 'Failed to retry notification.' });
      }
    },
  );

  // --- Frontend Mounting (Vite middleware in dev, dist/ in production) ---
  const isProd = process.env['NODE_ENV'] === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  const port = Number(process.env['PORT'] ?? 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Prowider server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Prowider server:', err);
  process.exit(1);
});
