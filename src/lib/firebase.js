import { initializeApp } from 'firebase/app'
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from 'firebase/auth'
import { getFirestore, enableIndexedDbPersistence } from 'firebase/firestore'

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
}

export const firebaseReady = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId)

export const app = firebaseReady ? initializeApp(firebaseConfig) : null
export const auth = app ? getAuth(app) : null
export const db = app ? getFirestore(app) : null

if (db) {
  enableIndexedDbPersistence(db).catch((error) => {
    // Multiple open tabs are fine — the second tab simply uses the network.
    if (error && error.code !== 'failed-precondition' && error.code !== 'unimplemented') {
      console.warn('[firebase] offline persistence:', error.message)
    }
  })
}

export function watchAuth(callback) {
  if (!auth) {
    callback(null)
    return () => {}
  }
  return onAuthStateChanged(auth, callback)
}

export function waitForAuth() {
  return new Promise((resolve) => {
    if (!auth || auth.currentUser) {
      resolve(auth?.currentUser || null)
      return
    }
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      unsubscribe()
      resolve(user)
    })
  })
}

export async function signInWithGoogle() {
  if (!auth) throw new Error('Firebase не настроен.')
  const provider = new GoogleAuthProvider()
  provider.setCustomParameters({ prompt: 'select_account' })

  // Popup is smoother on desktop; mobile browsers often block it, so use
  // a full-page redirect there.
  const isTouch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
  if (isTouch) {
    await signInWithRedirect(auth, provider)
    return
  }

  try {
    await signInWithPopup(auth, provider)
  } catch (error) {
    if (error?.code === 'auth/popup-blocked' || error?.code === 'auth/internal-error') {
      await signInWithRedirect(auth, provider)
      return
    }
    throw error
  }
}

export async function resolveGoogleRedirect() {
  if (!auth) return null
  return getRedirectResult(auth)
}

export async function signOutUser() {
  if (auth) await signOut(auth)
}
