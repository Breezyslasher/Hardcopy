import { useQuery } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';

export function useCollections() {
  return useQuery({
    queryKey: ['collections'],
    queryFn: () => unwrap(api.GET('/api/v1/collections', { params: { query: { pageSize: 200 } } })),
  });
}
