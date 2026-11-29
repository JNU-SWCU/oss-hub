import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { featureKey } from '@/lib/query-keys';
import {
  fetchMyStaffAccessRequest,
  requestStaffRole,
} from './staff-request-api';

export function useStaffAccessRequestQuery(subject: string | null) {
  return useQuery({
    queryKey: featureKey('role-requests', 'me', subject),
    queryFn: fetchMyStaffAccessRequest,
    enabled: subject !== null,
  });
}

export function useStaffRoleRequestMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: requestStaffRole,
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: featureKey('role-requests') }),
        client.invalidateQueries({
          queryKey: featureKey('admin-access', 'list'),
        }),
      ]);
    },
  });
}
