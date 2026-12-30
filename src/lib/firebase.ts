import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import type { Auth } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

let cachedAuth: Auth | null = null;
let cachedProvider: GoogleAuthProvider | null = null;

function getFirebaseAuth(): Auth {
  if (cachedAuth) return cachedAuth;
  const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
  cachedAuth = getAuth(app);
  return cachedAuth;
}

function getGoogleProvider(): GoogleAuthProvider {
  if (!cachedProvider) {
    cachedProvider = new GoogleAuthProvider();
  }
  return cachedProvider;
}

export const auth: Auth | null = (() => {
  try {
    return getFirebaseAuth();
  } catch (err) {
    console.warn('Firebase Auth unavailable during startup:', err);
    return null;
  }
})();

export const googleAuthProvider: GoogleAuthProvider | null = (() => {
  try {
    return getGoogleProvider();
  } catch {
    return null;
  }
})();

export const signInWithGoogle = () => {
  const a = getFirebaseAuth();
  return signInWithPopup(a, getGoogleProvider());
};

export const logOut = () => signOut(getFirebaseAuth());

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const a = getFirebaseAuth();
  await a.authStateReady();
  const user = a.currentUser;
  if (!user) {
    throw new Error('User must be signed in.');
  }
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}
