"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import {
  AuthError,
  AuthUser,
  fetchMe,
  getStoredUser,
  getToken,
  login,
  register,
  removeStoredUser,
  removeToken,
  setStoredUser,
  setToken,
} from "@/lib/auth";

interface AuthContextType {
  user: AuthUser | null;
  token: string | null;
  isAuthenticated: boolean;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string) => Promise<void>;
  setSession: (token: string, user: AuthUser) => void;
  logout: () => void;
  handleUnauthorized: () => void;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setTokenState] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const clearSessionAndRedirect = useCallback(() => {
    removeToken();
    removeStoredUser();
    setTokenState(null);
    setUser(null);
    router.replace("/login");
  }, [router]);

  useEffect(() => {
    let active = true;
    const init = async () => {
      await Promise.resolve();
      if (!active) return;
      const t = getToken();
      if (!t) {
        setLoading(false);
        return;
      }

      setTokenState(t);
      const cachedUser = getStoredUser();
      if (cachedUser) {
        setUser(cachedUser);
      }

      try {
        const { user: u } = await fetchMe(t);
        if (!active) return;
        setUser(u);
        setStoredUser(u);
      } catch (err) {
        if (!active) return;
        if (err instanceof AuthError && err.status === 401) {
          removeToken();
          removeStoredUser();
          setTokenState(null);
          setUser(null);
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    void init();

    return () => {
      active = false;
    };
  }, []);

  const doLogin = useCallback(async (email: string, password: string) => {
    const res = await login(email, password);
    setToken(res.token);
    setStoredUser(res.user);
    setTokenState(res.token);
    setUser(res.user);
  }, []);

  const doRegister = useCallback(async (email: string, password: string) => {
    const res = await register(email, password);
    setToken(res.token);
    setStoredUser(res.user);
    setTokenState(res.token);
    setUser(res.user);
  }, []);

  const doSetSession = useCallback((newToken: string, newUser: AuthUser) => {
    setToken(newToken);
    setStoredUser(newUser);
    setTokenState(newToken);
    setUser(newUser);
  }, []);

  const doLogout = useCallback(() => {
    clearSessionAndRedirect();
  }, [clearSessionAndRedirect]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated: !!token,
        loading,
        login: doLogin,
        register: doRegister,
        setSession: doSetSession,
        logout: doLogout,
        handleUnauthorized: clearSessionAndRedirect,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
