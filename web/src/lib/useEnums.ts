import { useQuery } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';

/** Formats per media type, from GET /enums. */
export function useEnums() {
  return useQuery({
    queryKey: ['enums'],
    queryFn: () => unwrap(api.GET('/api/v1/enums')),
    staleTime: Infinity,
  });
}
