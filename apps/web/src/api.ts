import type { NewsItem, Report, ReportReason, ReportTarget, AppSettings, ClockSettings, GameSettings, Move, PlayStyle, PlayerRecord, PublicUser, RECORDING_METHODS, RecordingMethod, Role } from '@igo/shared';

export class ApiError extends Error {}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // No connection at all (offline, server down): one clear message instead of the browser's.
  const res = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  }).catch(() => {
    throw new ApiError('offline');
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(body.error ?? `http_${res.status}`);
  return body as T;
}

export interface ProfileGame {
  id: string;
  black: string;
  white: string;
  size: number;
  rated: boolean;
  status: string;
  result: string | null;
  startedAt: number;
  moveCount: number;
  ratingChange: { black: number; white: number } | null;
}

export interface GameRecord {
  id: string;
  black: PublicUser;
  white: PublicUser;
  settings: GameSettings;
  clock: ClockSettings;
  rated: boolean;
  status: 'active' | 'finished';
  result: string | null;
  moves: Move[];
  ratingChange: { black: number; white: number } | null;
  startedAt: number;
}

/** The profile editor's view of my own profile. */
export interface MyProfile {
  displayName: string | null;
  declaredRank: string | null;
  /** When the nickname may be changed again (ms), null if now. */
  nameChangeAt: number | null;
  rankResetsRating: boolean;
  gamesCompleted: number;
  level: number;
  nextLevelAt: number;
}

/** Private to the signed-in user. */
export interface Account {
  role: Role;
  allowRecording: boolean;
  /** Two-step login is on. */
  totp: boolean;
  /** This account must turn two-step login on before the operator pages work. */
  totpRequired: boolean;
  /** The confirmed address, and one waiting for its link to be opened. */
  email: string | null;
  pendingEmail: string | null;
  /** Chat and messages need a confirmed address. */
  emailRequired: boolean;
}

/** A login that needs a code from the authenticator app next. */
export interface SecondFactorNeeded {
  secondFactor: true;
  ticket: string;
}

export interface AdminSettings {
  settings: AppSettings;
  recordingMethods: typeof RECORDING_METHODS;
}

export const api = {
  me: () => request<{ user: PublicUser | null; account: Account | null }>('/api/me'),
  myProfile: () => request<{ user: PublicUser; profile: MyProfile }>('/api/me/profile'),
  saveProfile: (patch: { displayName?: string; declaredRank?: string }) =>
    request<{ user: PublicUser; profile: MyProfile }>('/api/me/profile', { method: 'PATCH', body: JSON.stringify(patch) }),
  uploadAvatar: async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch('/api/me/avatar', { method: 'POST', body: form, credentials: 'same-origin' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(body.error ?? `http_${res.status}`);
    return body as { user: PublicUser };
  },
  deleteAvatar: () => request<{ user: PublicUser }>('/api/me/avatar', { method: 'DELETE' }),
  news: (category?: string, before?: string) => {
    const q = new URLSearchParams();
    if (category) q.set('category', category);
    if (before) q.set('before', before);
    return request<{ items: NewsItem[]; more: boolean }>(`/api/news?${q}`);
  },
  newsItem: (id: string) => request<{ item: NewsItem }>(`/api/news/${encodeURIComponent(id)}`),
  importantNews: () => request<{ items: NewsItem[] }>('/api/news/important'),
  newsUnread: () => request<{ count: number }>('/api/news/unread-count'),
  newsRead: () => request<{ ok: true }>('/api/news/read', { method: 'POST' }),
  adminNews: () => request<{ items: NewsItem[] }>('/api/admin/news'),
  saveNews: (id: string | null, n: Omit<NewsItem, 'id'>) =>
    request<{ item: NewsItem }>(id ? `/api/admin/news/${id}` : '/api/admin/news', {
      method: id ? 'PATCH' : 'POST',
      body: JSON.stringify(n),
    }),
  report: (r: { targetType: ReportTarget; targetId: string; reason: ReportReason; detail?: string }) =>
    request<{ ok: true }>('/api/reports', { method: 'POST', body: JSON.stringify(r) }),
  deleteAccount: (password: string) => request<{ ok: true }>('/api/me', { method: 'DELETE', body: JSON.stringify({ password }) }),
  adminReports: (status: 'open' | 'closed') => request<{ reports: Report[] }>(`/api/admin/reports?status=${status}`),
  resolveReport: (id: string, action: string) =>
    request<{ ok: true }>(`/api/admin/reports/${id}/resolve`, { method: 'POST', body: JSON.stringify({ action }) }),
  deleteNews: (id: string) => request<{ ok: true }>(`/api/admin/news/${id}`, { method: 'DELETE' }),
  setAllowRecording: (allowRecording: boolean) =>
    request<{ account: Account }>('/api/me/settings', { method: 'PATCH', body: JSON.stringify({ allowRecording }) }),
  adminSettings: () => request<AdminSettings>('/api/admin/settings'),
  saveAdminSettings: (patch: Partial<AppSettings>) =>
    request<AdminSettings>('/api/admin/settings', { method: 'PATCH', body: JSON.stringify(patch) }),
  broadcastInfo: (id: string) =>
    request<{ recordingMethod: RecordingMethod; consent: { black: boolean; white: boolean } }>(
      `/api/admin/broadcast/${encodeURIComponent(id)}`,
    ),
  login: (username: string, password: string) =>
    request<{ user: PublicUser } | SecondFactorNeeded>('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  loginCode: (ticket: string, code: string) =>
    request<{ user: PublicUser; recoveryCodesLeft?: number }>('/api/auth/totp', { method: 'POST', body: JSON.stringify({ ticket, code }) }),
  totpStatus: () => request<{ enabled: boolean; recoveryCodesLeft: number }>('/api/me/totp'),
  totpSetup: (password: string) =>
    request<{ secret: string; uri: string }>('/api/me/totp/setup', { method: 'POST', body: JSON.stringify({ password }) }),
  totpEnable: (code: string) =>
    request<{ recoveryCodes: string[]; account: Account }>('/api/me/totp/enable', { method: 'POST', body: JSON.stringify({ code }) }),
  totpDisable: (password: string, code: string) =>
    request<{ account: Account }>('/api/me/totp/disable', { method: 'POST', body: JSON.stringify({ password, code }) }),
  register: (username: string, password: string, rank: string, email: string) =>
    request<{ user: PublicUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password, rank, email }),
    }),
  verifyEmail: (token: string) => request<{ ok: true }>('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ token }) }),
  forgotPassword: (email: string) => request<{ ok: true }>('/api/auth/forgot', { method: 'POST', body: JSON.stringify({ email }) }),
  resetPassword: (token: string, password: string) =>
    request<{ ok: true }>('/api/auth/reset', { method: 'POST', body: JSON.stringify({ token, password }) }),
  changeEmail: (email: string, password: string) =>
    request<{ account: Account }>('/api/me/email', { method: 'POST', body: JSON.stringify({ email, password }) }),
  resendEmail: () => request<{ ok: true }>('/api/me/email/resend', { method: 'POST', body: '{}' }),
  changePassword: (current: string, password: string) =>
    request<{ ok: true }>('/api/me/password', { method: 'POST', body: JSON.stringify({ current, password }) }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  profile: (username: string) =>
    request<{
      user: PublicUser;
      declaredRank: string | null;
      gamesCompleted: number;
      games: ProfileGame[];
      follows: { following: number; followers: number };
      /** Whether I follow them; null when it is me or I am not logged in. */
      following: boolean | null;
    }>(`/api/users/${encodeURIComponent(username)}`),
  game: (id: string) => request<GameRecord>(`/api/games/${encodeURIComponent(id)}`),
  stats: (username: string) =>
    request<{ games: number; limit: number; record: PlayerRecord; style: PlayStyle }>(`/api/users/${encodeURIComponent(username)}/stats`),
};

const ERRORS: Record<string, string> = {
  invalid_input: '入力内容を確認してください',
  invalid_username: 'ユーザー名は半角英数字と _ の3〜16文字で入力してください（スペースや日本語は使えません）',
  invalid_password: 'パスワードは8文字以上で入力してください',
  invalid_rank: '棋力を選び直してください',
  username_taken: 'そのユーザー名は使われています',
  bad_credentials: 'ユーザー名かパスワードが違います',
  login_required: 'ログインしてください',
  rate_limited: '操作が速すぎます。少し待ってからもう一度お試しください',
  not_in_game: 'この対局を開いている人だけがチャットできます',
  occupied: 'そこには打てません',
  suicide: '自殺手は打てません',
  ko: 'コウです。他の場所に打ってからにしてください',
  not_your_turn: '相手の手番です',
  already_playing: '対局中は新しい募集ができません',
  too_many_seeks: '募集は3件までです',
  no_such_seek: 'その募集は締め切られました',
  own_seek: '自分の募集には参加できません',
  invalid_seek: '対局条件が正しくありません',
  no_such_engine: 'そのAIは使えません',
  too_many_ai_games: 'AI同士の対局は1人1局までです。終わってから始めてください',
  server_busy: 'AI同士の対局が混み合っています。しばらくしてからお試しください',
  server_error: 'サーバーエラーが発生しました',
  forbidden: 'この操作をする権限がありません',
  invalid_settings: '設定の値が正しくありません',
  players_cannot_watch_gauge: '対局者は対局中に形勢ゲージを見られません',
  no_such_game: 'その対局は終わったか、見つかりません',
  invalid_chat: 'メッセージを入力してください',
  not_in_lobby: 'ロビーを開き直してください',
  user_offline: 'その人はオフラインになりました',
  opponent_playing: 'その人は対局中です',
  opponent_busy: 'その人は今、申し込みを受け付けていません',
  own_challenge: '自分には申し込めません',
  invalid_target: 'AIとは「人対AI」から対局できます',
  challenge_pending: '申し込みは一度に1件までです。返事を待つか取り消してください',
  challenge_waiting_for_you: 'その人からの申し込みが届いています。先に返事をしてください',
  challenge_cooldown: '断られた相手には5分間申し込めません',
  no_such_challenge: 'その申し込みは締め切られました',
  not_your_challenge: 'この申し込みには返事できません',
  counter_once: '条件の変更は1回までです',
  invalid_display_name: 'ニックネームは1〜20文字で、改行や見えない文字は使えません',
  reserved_display_name: '運営・公式・admin などの言葉や「AI-」で始まる名前は使えません',
  display_name_cooldown: 'ニックネームの変更は1日1回までです',
  invalid_image: 'JPEG・PNG・WebP の画像を選んでください',
  image_too_large: '画像は5MBまでです',
  invalid_news: 'タイトル（100文字まで）・本文・日時を確認してください。掲載終了は公開より後にしてください',
  not_found: '見つかりません',
  user_unavailable: 'この人とはやり取りできません',
  account_suspended: 'このアカウントは利用停止中です。お問い合わせください',
  bad_password: 'パスワードが違います',
  in_game: '対局中は退会できません。対局が終わってからお試しください',
  no_such_target: '通報する対象が見つかりません（削除されたかもしれません）',
  no_such_user: 'その人は見つかりません',
  cannot_ban: 'この人は利用停止にできません',
  invalid_email: 'メールアドレスを確認してください',
  email_taken: 'そのメールアドレスは別のアカウントで使われています',
  email_unverified: 'チャットとメッセージは、メールアドレスを確認してから使えます（設定の画面から）',
  invalid_link: 'このリンクは使えません（期限が切れたか、すでに使われています）。もう一度やり直してください',
  mail_cooldown: 'メールは1分に1回まで送れます。少し待ってからお試しください',
  mail_failed: 'メールを送れませんでした。しばらくしてからお試しください',
  no_pending_email: '確認待ちのメールアドレスはありません',
  too_many_signups: '同じ場所からの新規登録が多すぎます。明日もう一度お試しください',
  opponent_connected: '相手はつながっています',
  too_early: 'まだ勝ちとして終えられません。もう少し待ってください',
  totp_required: '運営の画面を使うには、二段階認証の設定が必要です',
  totp_already_enabled: '二段階認証はすでに有効です',
  bad_code: '確認コードが違います。アプリに表示されている最新のコードを入力してください',
  login_expired: '時間が経ったか、間違いが続いたため、もう一度ログインしてください',
  offline: '接続されていません。インターネットへの接続を確かめてください',
};

export const errorText = (code: string) => ERRORS[code] ?? code;
