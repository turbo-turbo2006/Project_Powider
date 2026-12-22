import type { Request, Response, NextFunction } from 'express';
import { adminAuth } from '../lib/firebase-admin.ts';
import { verifyAdminSessionToken } from '../lib/auth-crypto.ts';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';
import { eq } from 'drizzle-orm';

export interface AuthRequest extends Request {
  adminSubject?: string;
  authMethod?: 'firebase' | 'passcode';
}

export async function resolveAdminToken(authHeader: string | undefined): Promise<{
  subject: string;
  method: 'firebase' | 'passcode';
} | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;

  // Check HMAC passcode session token first
  const passcodeSession = verifyAdminSessionToken(token);
  if (passcodeSession) {
    return { subject: passcodeSession.sub, method: 'passcode' };
  }

  // Fallback to Firebase ID token verification
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const email = (decoded.email ?? '').toLowerCase();
    const configuredAdminEmail = (process.env['ADMIN_EMAIL'] ?? '').trim().toLowerCase();

    if (configuredAdminEmail && email !== configuredAdminEmail) {
      return null;
    }

    const existing = await db
      .select()
      .from(users)
      .where(eq(users.uid, decoded.uid))
      .limit(1);

    if (existing.length > 0) {
      if (existing[0].role === 'admin' || !configuredAdminEmail || email === configuredAdminEmail) {
        return { subject: email || decoded.uid, method: 'firebase' };
      }
      return null;
    }

    // Upsert user record; assign admin role when matching configured ADMIN_EMAIL or when first user signs in
    const allAdmins = await db.select().from(users).where(eq(users.role, 'admin')).limit(1);
    const shouldBeAdmin = configuredAdminEmail
      ? email === configuredAdminEmail
      : allAdmins.length === 0;

    if (!shouldBeAdmin) {
      return null;
    }

    await db
      .insert(users)
      .values({
        uid: decoded.uid,
        email: email || `${decoded.uid}@firebase.local`,
        role: 'admin',
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email: email || `${decoded.uid}@firebase.local` },
      });

    return { subject: email || decoded.uid, method: 'firebase' };
  } catch {
    return null;
  }
}

export const requireAdmin = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const resolved = await resolveAdminToken(req.headers.authorization);
  if (!resolved) {
    res.status(401).json({ error: 'Unauthorized. Sign in as administrator to use testing tools.' });
    return;
  }
  req.adminSubject = resolved.subject;
  req.authMethod = resolved.method;
  next();
};
