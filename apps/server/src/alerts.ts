/**
 * Error notifications for the operators: posts to a Slack or Discord incoming webhook (ALERT_WEBHOOK_URL).
 * The same message is sent at most once every 10 minutes, and at most 20 messages an hour in all,
 * so a failure that repeats on every request does not flood the channel.
 */
export class Alerts {
  private lastByKey = new Map<string, number>();
  private sent: number[] = [];

  constructor(
    private webhookUrl: string | null,
    private name = '囲碁対局場',
    private now: () => number = Date.now,
    private post: (url: string, body: string) => Promise<unknown> = (url, body) =>
      fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(10_000) }),
  ) {}

  get enabled() {
    return !!this.webhookUrl;
  }

  /** Sends "[name] title" with optional detail. Never throws. Returns whether it was sent. */
  notify(title: string, detail = ''): boolean {
    if (!this.webhookUrl) return false;
    const t = this.now();
    const key = title.slice(0, 200);
    if ((this.lastByKey.get(key) ?? -Infinity) > t - 10 * 60_000) return false;
    this.sent = this.sent.filter((x) => x > t - 3_600_000);
    if (this.sent.length >= 20) return false;
    this.lastByKey.set(key, t);
    this.sent.push(t);
    if (this.lastByKey.size > 500) this.lastByKey.clear();
    const text = `[${this.name}] ${title}${detail ? `\n${detail.slice(0, 1500)}` : ''}`;
    // Slack reads "text", Discord reads "content".
    void this.post(this.webhookUrl, JSON.stringify({ text, content: text })).catch(() => {});
    return true;
  }

  /** For an exception: its message as the title, the first lines of the stack as detail. */
  error(where: string, e: unknown): boolean {
    const err = e instanceof Error ? e : new Error(String(e));
    return this.notify(`エラー（${where}）：${err.message}`, (err.stack ?? '').split('\n').slice(1, 8).join('\n'));
  }
}
