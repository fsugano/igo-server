import { FormEvent, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorText } from '../api';
import { useAuth } from '../auth';

/** "Forgot your password?" (/forgot): mails a link to the confirmed address. */
export function ForgotPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api.forgotPassword(email);
      setSent(true);
    } catch (err) {
      setError(errorText((err as Error).message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card narrow">
      <h2>パスワードの再設定</h2>
      {sent ? (
        <>
          <p>
            <strong>{email}</strong> が登録されていれば、再設定のリンクを送りました。1時間以内にメールのリンクを開いてください。
          </p>
          <p className="meta">届かないときは、迷惑メールのフォルダも確認してください。確認済みのメールアドレスにだけ送ります。</p>
          <p>
            <Link to="/login">ログインへ戻る</Link>
          </p>
        </>
      ) : (
        <form className="form" onSubmit={submit}>
          <p className="meta">登録したメールアドレスを入力してください。パスワードを再設定するリンクを送ります。</p>
          <label>
            メールアドレス
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
          </label>
          {error && <p className="error">{error}</p>}
          <button className="primary" disabled={busy}>
            リンクを送る
          </button>
          <Link className="small-link" to="/login">
            ‹ ログインへ戻る
          </Link>
        </form>
      )}
    </div>
  );
}

/** The link from the reset mail (/reset-password?token=…). */
export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (password !== again) return setError('確認のパスワードが一致しません');
    try {
      await api.resetPassword(token, password);
      setDone(true);
    } catch (err) {
      setError(errorText((err as Error).message));
    }
  };

  return (
    <div className="card narrow">
      <h2>新しいパスワード</h2>
      {done ? (
        <>
          <p className="notice">パスワードを変更しました。すべての端末でログアウトしたので、新しいパスワードでログインしてください。</p>
          <p>
            <Link to="/login">ログインへ</Link>
          </p>
        </>
      ) : (
        <form className="form" onSubmit={submit}>
          <label>
            新しいパスワード（8文字以上）
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={8} required />
          </label>
          <label>
            確認のため、もう一度
            <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" minLength={8} required />
          </label>
          {error && <p className="error">{error}</p>}
          {error === errorText('invalid_link') && (
            <Link className="small-link" to="/forgot">
              もう一度リンクを送る
            </Link>
          )}
          <button className="primary">変更する</button>
        </form>
      )}
    </div>
  );
}

/** The link from the confirmation mail (/verify-email?token=…). Works without being logged in. */
export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const { user, refresh } = useAuth();
  const [state, setState] = useState<'working' | 'done' | string>('working');
  const once = useRef(false);

  useEffect(() => {
    // The link works once: StrictMode must not send it twice.
    if (once.current) return;
    once.current = true;
    api.verifyEmail(params.get('token') ?? '').then(
      () => {
        setState('done');
        void refresh();
      },
      (e) => setState(errorText(e.message)),
    );
  }, []);

  return (
    <div className="card narrow">
      <h2>メールアドレスの確認</h2>
      {state === 'working' ? (
        <p className="empty">確認しています…</p>
      ) : state === 'done' ? (
        <>
          <p className="notice">メールアドレスを確認しました。ありがとうございます。</p>
          <p>
            <Link to={user ? '/' : '/login'}>{user ? 'ロビーへ' : 'ログインへ'}</Link>
          </p>
        </>
      ) : (
        <>
          <p className="error">{state}</p>
          <p>
            <Link to="/settings/profile#account">設定の画面から送り直せます</Link>
          </p>
        </>
      )}
    </div>
  );
}

/** Settings: the email address and the password. */
export function AccountSection() {
  const { account, setAccount } = useAuth();
  const [open, setOpen] = useState<'email' | 'password' | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (window.location.hash === '#account') document.getElementById('account')?.scrollIntoView({ block: 'start' });
  }, []);

  if (!account) return null;
  const toggle = (which: 'email' | 'password') => {
    setOpen(open === which ? null : which);
    setPassword('');
    setNext('');
    setEmail('');
    setError('');
    setMessage('');
  };
  const run = async (fn: () => Promise<void>) => {
    setError('');
    setMessage('');
    try {
      await fn();
    } catch (err) {
      setError(errorText((err as Error).message));
    }
  };

  return (
    <section className="account-settings" id="account">
      <h3>メールアドレスとパスワード</h3>
      <p>
        メールアドレス：{account.email ? <strong>{account.email}</strong> : <span className="meta">未確認</span>}
      </p>
      {account.pendingEmail && (
        <p className="notice">
          {account.pendingEmail} に確認のメールを送りました。メールのリンクを開くと確認が終わります（24時間有効）。{' '}
          <button className="link" onClick={() => void run(async () => (await api.resendEmail(), setMessage('もう一度送りました')))}>
            送り直す
          </button>
        </p>
      )}
      {!account.email && !account.pendingEmail && (
        <p className="notice warn">
          メールアドレスが登録されていません。登録すると、パスワードを忘れたときに再設定できます
          {account.emailRequired ? '。チャットとメッセージにも必要です' : ''}。
        </p>
      )}
      {message && <p className="notice">{message}</p>}
      {error && !open && <p className="error">{error}</p>}
      <div className="buttons">
        <button onClick={() => toggle('email')}>{account.email || account.pendingEmail ? 'メールアドレスを変更' : 'メールアドレスを登録'}</button>
        <button onClick={() => toggle('password')}>パスワードを変更</button>
      </div>

      {open === 'email' && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const r = await api.changeEmail(email, password);
              setAccount(r.account);
              setOpen(null);
              setMessage(`${email} に確認のメールを送りました`);
            });
          }}
        >
          <label>
            新しいメールアドレス
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
          </label>
          <label>
            確認のため、パスワード
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </label>
          {error && <p className="error">{error}</p>}
          <button className="primary">確認のメールを送る</button>
        </form>
      )}

      {open === 'password' && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api.changePassword(password, next);
              setOpen(null);
              setMessage('パスワードを変更しました。ほかの端末ではログアウトしました');
            });
          }}
        >
          <label>
            今のパスワード
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </label>
          <label>
            新しいパスワード（8文字以上）
            <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={8} required />
          </label>
          {error && <p className="error">{error}</p>}
          <button className="primary">変更する</button>
        </form>
      )}
    </section>
  );
}

/** A line under the header until the address is confirmed (when chat needs one). */
export function EmailBanner() {
  const { user, account } = useAuth();
  if (!user || !account?.emailRequired || account.email) return null;
  return (
    <p className="notice warn email-banner">
      {account.pendingEmail ? `${account.pendingEmail} に届いた確認のリンクを開いてください。` : 'メールアドレスを登録してください。'}
      チャットとメッセージは確認後に使えます。 <Link to="/settings/profile#account">設定へ</Link>
    </p>
  );
}
