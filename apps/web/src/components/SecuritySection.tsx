import QRCode from 'qrcode';
import { FormEvent, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText } from '../api';
import { useAuth } from '../auth';

type Step = { kind: 'idle' } | { kind: 'password' } | { kind: 'scan'; secret: string; qr: string } | { kind: 'codes'; codes: string[] } | { kind: 'disable' };

/** Two-step login with an authenticator app (required for operators). */
export function SecuritySection() {
  const { account, setAccount } = useAuth();
  const [status, setStatus] = useState<{ enabled: boolean; recoveryCodesLeft: number } | null>(null);
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');

  const reload = () => api.totpStatus().then(setStatus, () => {});
  useEffect(() => {
    void reload();
  }, []);

  const reset = (next: Step) => {
    setStep(next);
    setPassword('');
    setCode('');
    setError('');
  };
  const fail = (e: unknown) => setError(errorText((e as Error).message));

  const start = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await api.totpSetup(password);
      const qr = await QRCode.toDataURL(r.uri, { margin: 1, width: 200 });
      reset({ kind: 'scan', secret: r.secret, qr });
    } catch (err) {
      fail(err);
    }
  };

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await api.totpEnable(code);
      setAccount(r.account);
      reset({ kind: 'codes', codes: r.recoveryCodes });
      void reload();
    } catch (err) {
      fail(err);
    }
  };

  const disable = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await api.totpDisable(password, code);
      setAccount(r.account);
      reset({ kind: 'idle' });
      void reload();
    } catch (err) {
      fail(err);
    }
  };

  // Opened from the operator pages' notice (/settings/profile#security).
  useEffect(() => {
    if (status && window.location.hash === '#security') document.getElementById('security')?.scrollIntoView({ block: 'start' });
  }, [!!status]);

  if (!status) return null;
  return (
    <section className="security" id="security">
      <h3>二段階認証</h3>
      {step.kind === 'idle' && (
        <>
          <p className="meta">
            {status.enabled
              ? `有効です。ログインのときに、認証アプリのコードを入力します（リカバリーコードの残り：${status.recoveryCodesLeft}個）。`
              : 'ログインのときに、パスワードに加えてスマホの認証アプリ（Google Authenticator、Microsoft Authenticator など）のコードを入力します。パスワードが漏れても、他の人はログインできません。'}
          </p>
          {account?.totpRequired && !status.enabled && <p className="notice">運営のアカウントは、二段階認証を設定するまで運営の画面を使えません。</p>}
          {status.enabled ? (
            <button className="link danger" onClick={() => reset({ kind: 'disable' })}>
              二段階認証をやめる
            </button>
          ) : (
            <button className="primary" onClick={() => reset({ kind: 'password' })}>
              設定する
            </button>
          )}
        </>
      )}

      {step.kind === 'password' && (
        <form className="form" onSubmit={start}>
          <label>
            確認のため、パスワードを入力してください
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {error && <p className="error">{error}</p>}
          <div className="buttons">
            <button type="button" onClick={() => reset({ kind: 'idle' })}>
              やめる
            </button>
            <button className="primary">次へ</button>
          </div>
        </form>
      )}

      {step.kind === 'scan' && (
        <form className="form" onSubmit={confirm}>
          <p className="meta">1. 認証アプリでこの QR コードを読み取ってください。</p>
          <img className="totp-qr" src={step.qr} alt="認証アプリ用の QR コード" width={200} height={200} />
          <p className="meta">
            読み取れない場合は、このキーを入力してください：
            <code className="totp-secret">{step.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
          </p>
          <label>
            2. アプリに表示された6桁のコード
            <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={8} required />
          </label>
          {error && <p className="error">{error}</p>}
          <div className="buttons">
            <button type="button" onClick={() => reset({ kind: 'idle' })}>
              やめる
            </button>
            <button className="primary">有効にする</button>
          </div>
        </form>
      )}

      {step.kind === 'codes' && (
        <div className="form">
          <p className="notice">二段階認証を有効にしました。ほかの端末ではログアウトしました。</p>
          <p className="meta">
            スマホをなくしたときのための<strong>リカバリーコード</strong>です。それぞれ1回だけ使えます。この画面を閉じると二度と表示されないので、印刷するか安全な場所に保存してください。
          </p>
          <ul className="recovery-codes">
            {step.codes.map((c) => (
              <li key={c}>
                <code>{c}</code>
              </li>
            ))}
          </ul>
          <div className="buttons">
            <button type="button" onClick={() => void navigator.clipboard?.writeText(step.codes.join('\n'))}>
              コピー
            </button>
            <button type="button" className="primary" onClick={() => reset({ kind: 'idle' })}>
              保存しました
            </button>
          </div>
        </div>
      )}

      {step.kind === 'disable' && (
        <form className="form" onSubmit={disable}>
          {account?.totpRequired && <p className="notice">運営のアカウントは、やめると運営の画面が使えなくなります。</p>}
          <label>
            パスワード
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          <label>
            認証アプリのコード（またはリカバリーコード）
            <input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" maxLength={20} required />
          </label>
          {error && <p className="error">{error}</p>}
          <div className="buttons">
            <button type="button" onClick={() => reset({ kind: 'idle' })}>
              やめる
            </button>
            <button className="danger">二段階認証をやめる</button>
          </div>
        </form>
      )}
    </section>
  );
}

/** Shown instead of an operator page until two-step login is on. */
export function TotpNotice() {
  return (
    <div className="card narrow">
      <h2>二段階認証の設定が必要です</h2>
      <p>運営の画面を使うには、先に二段階認証を設定してください。設定は数分で終わります。</p>
      <p>
        <Link to="/settings/profile#security">設定の画面へ</Link>
      </p>
    </div>
  );
}

/** Whether an operator page must wait for two-step login to be set up. */
export const needsTotp = (a: { totp: boolean; totpRequired: boolean } | null | undefined) => !!a && a.totpRequired && !a.totp;
