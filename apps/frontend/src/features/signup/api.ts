import { apiClient } from '@/lib/api-client';
import type { SignupContext, SignupRequest, SignupResult } from './types';

export function getSignupContext(signal?: AbortSignal): Promise<SignupContext> {
  return apiClient<SignupContext>('auth/signup', { cache: 'no-store', signal });
}

export function createSignup(request: SignupRequest): Promise<SignupResult> {
  return apiClient<SignupResult>('auth/signup', {
    method: 'POST',
    body: JSON.stringify(request),
  });
}
