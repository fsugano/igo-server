/** Sending email. Resend (https://resend.com) when RESEND_API_KEY is set; otherwise the message is only logged. */
export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  /** False when nothing is really sent (the log mailer). */
  readonly delivers: boolean;
  send(mail: Mail): Promise<void>;
}

/** For development: writes the message (and so the link) to the server log. */
export class LogMailer implements Mailer {
  readonly delivers = false;
  constructor(private log: (msg: string) => void) {}
  async send(m: Mail) {
    this.log(`[mail not sent: no RESEND_API_KEY] to=${m.to} subject=${m.subject}\n${m.text}`);
  }
}

export class ResendMailer implements Mailer {
  readonly delivers = true;
  constructor(
    private apiKey: string,
    private from: string,
  ) {}
  async send(m: Mail) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: this.from, to: [m.to], subject: m.subject, text: m.text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`mail: Resend answered ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
}

const SITE = '囲碁対局場';
const FOOTER = `\n\n心当たりがない場合は、このメールを無視してください。\n――\n${SITE}`;

export const verifyMail = (to: string, username: string, link: string): Mail => ({
  to,
  subject: `【${SITE}】メールアドレスの確認`,
  text: `${username} さん\n\nメールアドレスを確認するため、24時間以内に次のリンクを開いてください。\n${link}${FOOTER}`,
});

export const resetMail = (to: string, username: string, link: string): Mail => ({
  to,
  subject: `【${SITE}】パスワードの再設定`,
  text: `${username} さん\n\nパスワードを再設定するには、1時間以内に次のリンクを開いてください。\n${link}\n\nユーザー名：${username}${FOOTER}`,
});

export const passwordChangedMail = (to: string, username: string): Mail => ({
  to,
  subject: `【${SITE}】パスワードが変更されました`,
  text: `${username} さん\n\nパスワードが変更されました。ご自身で変更していない場合は、すぐに「パスワードを忘れた方」から再設定し、運営にご連絡ください。\n――\n${SITE}`,
});
