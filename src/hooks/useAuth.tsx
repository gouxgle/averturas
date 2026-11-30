import { useState, useEffect, createContext, useContext } from 'react';
import { api, tokenStorage } from '@/lib/api';

export interface AuthUser {
  id: string;
  nombre: string;
  email: string;
  rol: string;
}

interface AuthContextType {
  user: AuthUser | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<{ error: string | null; desafio?: string }>;
  signIn2fa: (desafio: string, codigo: string) => Promise<{ error: string | null }>;
  signOut: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Verificar token guardado al arrancar
    const token = tokenStorage.get();
    if (!token) { setLoading(false); return; }

    api.get<{ user: AuthUser }>('/auth/me')
      .then(({ user }) => setUser(user))
      .catch(() => tokenStorage.clear())
      .finally(() => setLoading(false));
  }, []);

  async function signIn(email: string, password: string) {
    try {
      const r = await api.post<{ token?: string; user?: AuthUser; requiere_2fa?: boolean; desafio?: string }>(
        '/auth/login', { email, password }, { silent: true }
      );
      // Usuario con segundo factor: todavía no hay sesión, falta el código
      if (r.requiere_2fa && r.desafio) return { error: null, desafio: r.desafio };
      const { token, user } = r as { token: string; user: AuthUser };
      tokenStorage.set(token);
      setUser(user);
      return { error: null };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }

  async function signIn2fa(desafio: string, codigo: string) {
    try {
      const { token, user } = await api.post<{ token: string; user: AuthUser }>(
        '/auth/login/2fa', { desafio, codigo }, { silent: true }
      );
      tokenStorage.set(token);
      setUser(user);
      return { error: null };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }

  function signOut() {
    tokenStorage.clear();
    setUser(null);
    window.location.href = '/login';
  }

  return (
    <AuthContext.Provider value={{ user, loading, signIn, signIn2fa, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth debe usarse dentro de AuthProvider');
  return ctx;
}
