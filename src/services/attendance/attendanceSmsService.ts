import { canonicalDb as db } from '../../db/canonicalClient';
import type { AttendanceStudioSettings, MessageQueueRecord } from '../../types';
import { generateId } from '../../utils/generateId';
import { getLocalDateString } from './attendanceRulesEngine';

export interface AttendanceSmsCandidate {
  category: 'attendance_in' | 'attendance_out' | 'attendance_absent';
  personType: 'student' | 'staff';
  personId: string;
  personName: string;
  contactNumber: string;
  attendanceDate: string;
  timeLabel?: string;
  institutionName: string;
  isHistoricalSync?: boolean;
}

function sanitizePhone(raw: string | undefined): string {
  if (!raw) return '';
  return raw.replace(/[^\d+]/g, '').trim();
}

function renderTemplate(
  template: string,
  vars: { name: string; time: string; date: string; institution: string }
): string {
  return template
    .replace(/\{name\}/g, vars.name)
    .replace(/\{time\}/g, vars.time)
    .replace(/\{date\}/g, vars.date)
    .replace(/\{institution\}/g, vars.institution);
}

/**
 * Enqueues a deduplicated guardian attendance SMS into the durable `messageQueue` outbox.
 * SAFETY INVARIANTS:
 * - Strictly disabled when `settings.smsEnabled !== true` (default OFF).
 * - Strictly refuses historical SMS (`isHistoricalSync` or `attendanceDate !== today`).
 * - Never sends biometric templates or unnecessary personal fields.
 * - Deduplicates by `idempotencyKey` (`att_sms|category|personId|date`).
 */
export async function enqueueAttendanceSmsIfEligible(
  candidate: AttendanceSmsCandidate,
  settings: AttendanceStudioSettings,
  now: Date = new Date()
): Promise<MessageQueueRecord | null> {
  if (!settings.smsEnabled) return null;
  if (settings.smsProviderType === 'disabled') return null;

  // Trigger checks
  if (candidate.category === 'attendance_in' && !settings.smsTriggerOnIn) return null;
  if (candidate.category === 'attendance_out' && !settings.smsTriggerOnOut) return null;
  if (candidate.category === 'attendance_absent' && !settings.smsTriggerOnAbsent) return null;

  // NEVER send historical SMS (catch-up logs or past dates)
  const todayStr = getLocalDateString(now);
  if (candidate.isHistoricalSync || candidate.attendanceDate !== todayStr) {
    return null;
  }

  const phone = sanitizePhone(candidate.contactNumber);
  if (!phone || phone.length < 10) return null;

  const idempotencyKey = `att_sms|${candidate.category}|${candidate.personId}|${candidate.attendanceDate}`;
  const existing = await db.messageQueue
    .where('idempotencyKey')
    .equals(idempotencyKey)
    .toArray();
  if (existing.length > 0) {
    return null; // Already queued/sent for this event today
  }

  const template =
    candidate.category === 'attendance_in'
      ? settings.smsTemplateInBn
      : candidate.category === 'attendance_out'
      ? settings.smsTemplateOutBn
      : settings.smsTemplateAbsentBn;

  const messageText = renderTemplate(template, {
    name: candidate.personName,
    time: candidate.timeLabel || '',
    date: candidate.attendanceDate,
    institution: candidate.institutionName,
  });

  const record: MessageQueueRecord = {
    id: generateId('sms_'),
    recipientId: candidate.personId,
    contactNumber: phone,
    messageText,
    templateId: candidate.category,
    status: 'queued',
    idempotencyKey,
    category: candidate.category,
    personType: candidate.personType,
    personId: candidate.personId,
    attendanceDate: candidate.attendanceDate,
    retryCount: 0,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };

  await db.messageQueue.put(record);
  return record;
}

function isValidHttpsSmsEndpoint(urlStr: string | undefined): boolean {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Processes queued/retryable attendance SMS messages in the durable outbox.
 * Never makes real outbound SMS calls when `smsProviderType` is `'disabled'` or `'test_stub'`,
 * or during automated tests. Enforces HTTPS-only external endpoints and 24h expiration.
 */
export async function processAttendanceSmsOutbox(
  settings: AttendanceStudioSettings,
  options?: { allowNetwork?: boolean; now?: Date }
): Promise<{ processed: number; succeeded: number; failed: number; skippedOffline: number; expired: number }> {
  const now = options?.now || new Date();
  if (!settings.smsEnabled || settings.smsProviderType === 'disabled') {
    return { processed: 0, succeeded: 0, failed: 0, skippedOffline: 0, expired: 0 };
  }

  const all = await db.messageQueue.where('status').anyOf(['queued', 'failed']).toArray();
  const maxRetries = Math.max(1, settings.smsMaxRetries || 3);
  const due = all.filter((m) => {
    if (!m.category || !m.category.startsWith('attendance_')) return false;
    if (m.status === 'queued') return true;
    if (m.status === 'failed' && (m.retryCount || 0) < maxRetries) {
      return !m.nextRetryAt || m.nextRetryAt <= now.toISOString();
    }
    return false;
  });

  let succeeded = 0;
  let failed = 0;
  let skippedOffline = 0;
  let expired = 0;

  for (const msg of due) {
    // 24-hour expiration policy: never send stale attendance SMS days later
    const createdMs = new Date(msg.createdAt).getTime();
    if (Number.isFinite(createdMs) && now.getTime() - createdMs > 24 * 60 * 60_000) {
      await db.messageQueue.put({
        ...msg,
        status: 'failed',
        retryCount: maxRetries,
        lastError: 'Expired after 24h attendance alert window.',
        updatedAt: now.toISOString(),
      });
      expired++;
      continue;
    }

    if (settings.smsProviderType === 'test_stub') {
      const updated: MessageQueueRecord = {
        ...msg,
        status: 'provider-accepted',
        providerResponse: 'TEST_STUB_ACCEPTED_NO_REAL_SMS',
        updatedAt: now.toISOString(),
      };
      await db.messageQueue.put(updated);
      succeeded++;
      continue;
    }

    if (settings.smsProviderType === 'webhook_http') {
      const isTestEnv = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
      if (isTestEnv || !options?.allowNetwork || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
        skippedOffline++;
        continue;
      }
      if (!isValidHttpsSmsEndpoint(settings.smsEndpointUrl)) {
        await db.messageQueue.put({
          ...msg,
          status: 'failed',
          retryCount: maxRetries,
          lastError: 'SMS gateway URL must be a valid public HTTPS endpoint.',
          updatedAt: now.toISOString(),
        });
        failed++;
        continue;
      }

      // Atomic claim: transition queued -> submitted before outbound HTTP call
      await db.messageQueue.put({
        ...msg,
        status: 'submitted',
        updatedAt: now.toISOString(),
      });

      try {
        const resp = await fetch(settings.smsEndpointUrl!, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: msg.contactNumber,
            message: msg.messageText,
            senderId: settings.smsSenderId || undefined,
            idempotencyKey: msg.idempotencyKey,
          }),
        });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        await db.messageQueue.put({
          ...msg,
          status: 'provider-accepted',
          providerResponse: `HTTP_${resp.status}`,
          updatedAt: now.toISOString(),
        });
        succeeded++;
      } catch (err: any) {
        const retryCount = (msg.retryCount || 0) + 1;
        const backoffMs = Math.min(60 * 60_000, Math.pow(2, retryCount) * 60_000);
        await db.messageQueue.put({
          ...msg,
          status: 'failed',
          retryCount,
          lastError: err?.message || 'Network/provider error',
          nextRetryAt: new Date(now.getTime() + backoffMs).toISOString(),
          updatedAt: now.toISOString(),
        });
        failed++;
      }
    }
  }

  return { processed: due.length, succeeded, failed, skippedOffline, expired };
}

export async function getAttendanceSmsOutbox(limit = 100): Promise<MessageQueueRecord[]> {
  const all = await db.messageQueue.toArray();
  return all
    .filter((m) => m.category && m.category.startsWith('attendance_'))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}
