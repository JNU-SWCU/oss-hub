import { useQuery } from '@tanstack/react-query';
import { featureKey } from '@/lib/query-keys';
import { getSignupContext } from './api';

export function useSignupContextQuery(enabled: boolean) {
  return useQuery({
    queryKey: featureKey('signup'),
    queryFn: ({ signal }) => getSignupContext(signal),
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
