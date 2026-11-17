import { useEffect, useState } from 'react'
import { BrandIcon } from './Icons.jsx'
import { firebaseReady, resolveGoogleRedirect, signInWithGoogle, watchAuth } from '../lib/firebase.js'
import { isWeb } from '../pwa/setup.js'

function authErrorMessage(error) {
  if (error?.code === 'auth/unauthorized-domain') {
    return `Домен ${window.location.host} не добавлен в Firebase: Authentication → Settings → Authorized domains.`
  }
  return error?.message || 'Не удалось войти через Google.'
}

export default function AuthGate({ children }) {
  const [user, setUser] = useState(isWeb && firebaseReady ? undefined : null)
  const [checkingRedirect, setCheckingRedirect] = useState(isWeb && firebaseReady)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!isWeb || !firebaseReady) return undefined
    const unsubscribe = watchAuth(setUser)
    resolveGoogleRedirect()
      .catch((redirectError) => setError(authErrorMessage(redirectError)))
      .finally(() => setCheckingRedirect(false))
    return unsubscribe
  }, [])

  // Desktop build and builds without Firebase config keep the old behaviour.
  if (!isWeb || !firebaseReady || user) return children

  if (checkingRedirect || user === undefined) {
    return (
      <div className="boot">
        <div className="boot-mark">
          <BrandIcon size={30} />
        </div>
        <span>Загружаю Mathters…</span>
      </div>
    )
  }

  async function handleSignIn() {
    setBusy(true)
    setError('')
    try {
      await signInWithGoogle()
    } catch (signInError) {
      setError(authErrorMessage(signInError))
      setBusy(false)
    }
  }

  return (
    <div className="gate auth-gate">
      <div className="gate-card">
        <div className="gate-icon">
          <BrandIcon size={26} />
        </div>
        <h1>Добро пожаловать в Mathters</h1>
        <p className="gate-lead">
          Войдите через Google, чтобы избранное и импорт из Spotify синхронизировались между телефоном
          и компьютером. Треки остаются в кэше на устройстве.
        </p>

        {error && <div className="gate-error">{error}</div>}

        <button type="button" className="btn-primary wide" onClick={handleSignIn} disabled={busy}>
          {busy ? 'Открываю вход…' : 'Войти через Google'}
        </button>

        <p className="gate-hint">
          Используется только ваш Google-аккаунт Firebase. Пароль приложения не создаётся.
        </p>
      </div>
    </div>
  )
}
