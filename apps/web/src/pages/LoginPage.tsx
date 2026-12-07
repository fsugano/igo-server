import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, errorText } from '../api';
import { useAuth } from '../auth';

const RANKS = [
  ...Array.from({ length: 25 }, (_, i) => `${25 - i}k`),
  ...Array.from({ length: 9 }, (_, i) => `${i + 1}d`),
];
const rankName = (r: string) => (r.endsWith('k') ? `${parseInt(r)}級` : `${parseInt(r)}段`);

export function LoginPage() {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [rank, setRank] = useState('10k');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** Set once the password was right and a code from the authenticator app is needed. */
  const [ticket, setTicket] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const { setUser } = useAuth();
  const navigate = useNavigate();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (mode === 'register' && !/^[A-Za-z0-9_]{3,16}$/.test(username)) {
      setError(errorText('invalid_username'));
      return;
    }
    setBusy(true);
    try {
      const r = mode === 'login' ? await api.login(username, password) : await api.register(username, password, rank, email);
      if ('secondFactor' in r) {
        setTicket(r.ticket);
        setCode('');
        return;
      }
      setUser(r.user);
      navigate('/');
    } catch (err) {
      setError(errorText((err as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!ticket) return;
    setError('');
    setBusy(true);
    try {
      const r = await api.loginCode(ticket, code);
      setUser(r.user);
      if (r.recoveryCodesLeft !== undefined) {
        window.alert(`リカバリーコードでログインしました。残りは${r.recoveryCodesLeft}個です。スマホを替えた場合は、設定から二段階認証を設定し直してください。`);
      }
      navigate('/');
    } catch (err) {
      const m = (err as Error).message;
      setError(errorText(m));
      if (m === 'login_expired') {
        setTicket(null);
        setPassword('');
      }
    } finally {
      setBusy(false);
    }
  };

  if (ticket) {
    return (
      <div className="card narrow">
        <h2>二段階認証</h2>
        <form onSubmit={submitCode} className="form">
          <p className="meta">認証アプリ（Google Authenticator など）に表示されている6桁のコードを入力してください。スマホが手元にないときは、リカバリーコードも使えます。</p>
          <label>
            確認コード
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              maxLength={20}
              required
            />
          </label>
          {error && <p className="error">{error}</p>}
          <button className="primary" disabled={busy}>
            ログイン
          </button>
          <button
            type="button"
            className="link"
            onClick={() => {
              setTicket(null);
              setError('');
            }}
          >
            ‹ 戻る
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="card narrow">
      <div className="tabs">
        <button className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>
          ログイン
        </button>
        <button className={mode === 'register' ? 'active' : ''} onClick={() => setMode('register')}>
          新規登録
        </button>
      </div>
      <form onSubmit={submit} className="form">
        <label>
          ユーザー名
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
        </label>
        {mode === 'register' && <small>半角英数字と _ の3〜16文字</small>}
        <label>
          パスワード
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            minLength={mode === 'register' ? 8 : undefined}
            required
          />
        </label>
        {mode === 'register' && (
          <label>
            メールアドレス
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" maxLength={254} required />
            <small>確認のメールを送ります。パスワードを忘れたときにも使います（他の人には表示されません）</small>
          </label>
        )}
        {mode === 'register' && (
          <label>
            自己申告の棋力
            <select value={rank} onChange={(e) => setRank(e.target.value)}>
              {RANKS.map((r) => (
                <option key={r} value={r}>
                  {rankName(r)}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && <p className="error">{error}</p>}
        {mode === 'register' && (
          <small>
            登録すると、<Link to="/terms">利用規約</Link>と<Link to="/privacy">プライバシーポリシー</Link>に同意したことになります。
          </small>
        )}
        <button className="primary" disabled={busy}>
          {mode === 'login' ? 'ログイン' : '登録して始める'}
        </button>
        {mode === 'login' && (
          <Link className="small-link" to="/forgot">
            パスワードを忘れた方
          </Link>
        )}
      </form>
    </div>
  );
}
