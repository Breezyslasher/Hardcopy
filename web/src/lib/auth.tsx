import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, createContext, useContext } from 'react';
import { ApiError, api, type User, unwrap } from '../api/client';
import { Spinner } from '../components/ui';
import { LoginPage, SetupPage } from '../pages/Auth';

const MeCtx = createContext<User | null>(null);
export const useMe = () => useContext(MeCtx)!;

/** Shows first-boot setup or login until there is a signed-in user. */
export function AuthGate({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const setup = useQuery({ queryKey: ['setup'], queryFn: () => unwrap(api.GET('/api/v1/setup')) });
  const me = useQuery({
    queryKey: ['me'],
    enabled: setup.data?.needsSetup === false,
    retry: false,
    queryFn: async () => {
      try {
        return await unwrap(api.GET('/api/v1/auth/me'));
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
  });
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['setup'] });
    void qc.invalidateQueries({ queryKey: ['me'] });
  };

  if (setup.isPending || (setup.data?.needsSetup === false && me.isPending)) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (setup.isError || me.isError) {
    return <div className="p-8 text-center text-red-300">Cannot reach the Hardcopy server.</div>;
  }
  if (setup.data?.needsSetup) return <SetupPage onDone={done} />;
  if (!me.data) return <LoginPage onDone={done} />;
  return <MeCtx.Provider value={me.data}>{children}</MeCtx.Provider>;
}
