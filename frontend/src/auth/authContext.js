import { createContext } from 'react';

// value: { status: 'loading' | 'authenticated' | 'anonymous', user, setUser, logout }
export const AuthContext = createContext(null);
