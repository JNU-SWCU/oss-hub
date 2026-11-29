import { apiClient } from '@/lib/api-client';
import type { StaffAccessRequest } from './staff-request-types';

interface MyStaffAccessRequestResponse {
  readonly status: 'NONE' | StaffAccessRequest['status'];
  readonly request: StaffAccessRequest | null;
}

export async function fetchMyStaffAccessRequest(): Promise<StaffAccessRequest | null> {
  const body =
    await apiClient<MyStaffAccessRequestResponse>('me/role-requests');
  return body.request;
}

export function requestStaffRole(): Promise<StaffAccessRequest> {
  return apiClient<StaffAccessRequest>('me/role-requests', { method: 'POST' });
}
