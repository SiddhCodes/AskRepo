import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import type { User } from '@askrepo/shared';
import {
  fetchAuthSession,
  loginUser,
  logoutUser,
  registerUser,
} from './api';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  githubOAuthEnabled: boolean;
  refreshSession: () => Promise<void>;
  login: (input: { email: string; password: string }) => Promise<User>;
  register: (input: {
    email: string;
    name: string;
    password: string;
  }) => Promise<User>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [githubOAuthEnabled, setGithubOAuthEnabled] = useState(false);

  const refreshSession = useCallback(async () => {
    try {
      const session = await fetchAuthSession();
      setUser(session.user);
      setGithubOAuthEnabled(session.providers.github);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const login = useCallback(
    async (input: { email: string; password: string }) => {
      const signedInUser = await loginUser(input);
      setUser(signedInUser);
      return signedInUser;
    },
    [],
  );

  const register = useCallback(
    async (input: { email: string; name: string; password: string }) => {
      const createdUser = await registerUser(input);
      setUser(createdUser);
      return createdUser;
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      await logoutUser();
    } finally {
      setUser(null);
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        githubOAuthEnabled,
        refreshSession,
        login,
        register,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
