import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';

const CLOCK_SKEW_MS = 60_000;

@Injectable()
export class MailPreviewService {
  version(value: Readonly<Record<string, unknown>>): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
  }

  legacyIsCurrent(previewedAt: Date, now: Date, ttlMs: number): boolean {
    return (
      Number.isFinite(previewedAt.getTime()) &&
      previewedAt.getTime() <= now.getTime() + CLOCK_SKEW_MS &&
      now.getTime() <= previewedAt.getTime() + ttlMs
    );
  }
}
