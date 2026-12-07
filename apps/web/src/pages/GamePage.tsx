import { BLACK, ChatMessage, Game, GameView, PublicUser, Stone, WHITE } from '@igo/shared';
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { GameRecord, api, errorText } from '../api';
import { useAuth } from '../auth';
import { Board, pointName } from '../components/Board';
import { BotBadge } from '../components/BotBadge';
import { Avatar } from '../components/UserBits';
import { Clock } from '../components/Clock';
import { Gauge, useGauge } from '../components/Gauge';
import { NarrationChoice, NarrationSelect, loadNarrationChoice, saveNarrationChoice, useNarration } from '../components/Narration';
import { call, getSocket } from '../socket';

export function resultText(r: string | null): string {
  if (!r) return '';
  if (r === 'Draw') return '持碁';
  const winner = r.startsWith('B') ? '黒' : '白';
  const how = r.slice(2);
  if (how === 'R') return `${winner}の中押し勝ち`;
  if (how === 'T') return `${winner}の時間勝ち`;
  if (how === 'F') return `${winner}の勝ち（相手の接続切れ）`;
  const n = Number(how);
  const whole = Math.floor(n);
  return `${winner}の${whole ? `${whole}目` : ''}${n % 1 ? '半' : ''}勝ち`;
}

let audio: AudioContext | null = null;
export function clickSound() {
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime;
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.setValueAtTime(900, t);
    o.frequency.exponentialRampToValueAtTime(200, t + 0.05);
    g.gain.setValueAtTime(0.4, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    o.connect(g).connect(audio.destination);
    o.start(t);
    o.stop(t + 0.1);
  } catch {
    /* audio unavailable */
  }
}

const CONFIRM_KEY = 'igo.confirmMoves';
/** On touch screens a finger easily lands on the wrong point, so confirming is the default there. */
function loadConfirmMoves(): boolean {
  try {
    const v = localStorage.getItem(CONFIRM_KEY);
    if (v !== null) return v === '1';
  } catch {
    // Storage blocked: fall through to the default.
  }
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}
function saveConfirmMoves(on: boolean) {
  try {
    localStorage.setItem(CONFIRM_KEY, on ? '1' : '0');
  } catch {
    // Kept for this visit only.
  }
}

export function GamePage() {
  const { id = '' } = useParams();
  const [live, setLive] = useState<GameView | null>(null);
  const [record, setRecord] = useState<GameRecord | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    setLive(null);
    setRecord(null);
    setMissing(false);
    const s = getSocket();
    const join = () =>
      void call<{ game: GameView }>('game:join', id).then(async (r) => {
        if (r.ok) setLive(r.game);
        else {
          try {
            setRecord(await api.game(id));
          } catch {
            setMissing(true);
          }
        }
      });
    join();
    s.on('connect', join);
    return () => {
      s.off('connect', join);
      s.emit('game:leave', id);
    };
  }, [id]);

  if (missing) return <p className="empty">対局が見つかりません</p>;
  if (live) return <LiveGame initial={live} />;
  if (record) return <Replay record={record} />;
  return <p className="empty">読み込み中…</p>;
}

function LiveGame({ initial }: { initial: GameView }) {
  const { user } = useAuth();
  const [view, setView] = useState(initial);
  const [offset, setOffset] = useState(Date.now() - initial.serverNow);
  const [now, setNow] = useState(Date.now());
  const [chat, setChat] = useState<ChatMessage[]>(initial.chat);
  const [error, setError] = useState('');
  const prevMoves = useRef(initial.state.moves.length);
  /** Our own connection: the board cannot be trusted while it is down. */
  const [connected, setConnected] = useState(() => getSocket().connected);

  useEffect(() => {
    const s = getSocket();
    const onUpdate = (v: GameView) => {
      if (v.id !== initial.id) return;
      setOffset(Date.now() - v.serverNow);
      setView(v);
      setChat(v.chat);
      if (v.state.moves.length > prevMoves.current && v.state.moves[v.state.moves.length - 1].p >= 0) clickSound();
      prevMoves.current = v.state.moves.length;
    };
    const onChat = (gid: string, m: ChatMessage) => {
      if (gid === initial.id) setChat((c) => [...c, m]);
    };
    const onConnection = () => setConnected(s.connected);
    s.on('game:update', onUpdate);
    s.on('game:chat', onChat);
    s.on('connect', onConnection);
    s.on('disconnect', onConnection);
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => {
      s.off('game:update', onUpdate);
      s.off('game:chat', onChat);
      s.off('connect', onConnection);
      s.off('disconnect', onConnection);
      clearInterval(t);
    };
  }, [initial.id]);

  const st = view.state;
  const me: Stone | null = user ? (view.black.id === user.id ? BLACK : view.white.id === user.id ? WHITE : null) : null;
  const myTurn = me !== null && st.phase === 'playing' && st.toMove === me;
  const [confirmMoves, setConfirmMoves] = useState(loadConfirmMoves);
  const [pending, setPending] = useState<number | null>(null);
  // A chosen point is forgotten once the position changes.
  useEffect(() => setPending(null), [st.moves.length, st.phase]);
  const elapsed = view.turnStartedAt === null ? 0 : now - offset - view.turnStartedAt;
  const last = st.moves[st.moves.length - 1];
  const toMoveUser = st.toMove === BLACK ? view.black : view.white;
  // Spectators see the evaluation gauge; players never do (the server refuses them too).
  const { gauge, error: gaugeError } = useGauge(view.id, me === null && st.phase !== 'finished');
  // Spoken commentary is for spectators too: to a player it would be a second pair of eyes on the board.
  const [narration, setNarration] = useState<NarrationChoice>(loadNarrationChoice);
  const spectating = me === null;
  useNarration({
    view,
    names: spectating ? { black: view.black.displayName, white: view.white.displayName } : null,
    gauge: spectating ? gauge : null,
    lang: spectating ? narration : 'off',
  });

  const act = async (ev: Parameters<typeof call>[0], ...args: unknown[]) => {
    setError('');
    const r = await call(ev, view.id, ...args);
    if (!r.ok) setError(errorText(r.error));
  };

  const play = (p: number) => {
    setPending(null);
    void act('game:move', p, st.moves.length);
  };
  const onPlay = (p: number) => {
    if (myTurn && confirmMoves) {
      // First tap shows the stone, a second tap on it (or the button) plays it.
      if (st.cells[p] !== 0) return;
      if (pending === p) play(p);
      else setPending(p);
    } else if (myTurn) play(p);
    else if (me && st.phase === 'scoring') void act('game:toggleDead', p);
  };

  // The opponent's connection (players only see theirs; spectators see both).
  const opponentColor = me === BLACK ? 'white' : 'black';
  const awayFor = (c: 'black' | 'white') => {
    const since = view.away?.[c];
    return since == null ? null : Math.max(0, now - offset - since);
  };
  const opponentAway = me !== null && st.phase !== 'finished' ? awayFor(opponentColor) : null;
  const claimAfter = view.awayClaimMs ?? 60_000;

  const status =
    st.phase === 'finished'
      ? resultText(st.result)
      : st.phase === 'scoring'
        ? me && (view.black.bot || view.white.bot)
          ? '整地中：AIが死に石を指定しました。違っていればクリックで直して「合意」してください'
          : '整地中：死に石をクリックして指定し、双方が「合意」すると終局します'
        : myTurn
          ? 'あなたの番です'
          : `${st.toMove === BLACK ? '黒' : '白'}番${toMoveUser.bot ? '（AI思考中…）' : ''}`;

  return (
    <div className="game">
      <div className="board-wrap">
        <Board
          size={st.settings.size}
          cells={st.cells}
          lastMove={last?.p}
          ghost={myTurn ? me : null}
          pending={myTurn ? pending : null}
          onPlay={me && st.phase !== 'finished' ? onPlay : undefined}
          dead={st.dead}
          ownership={st.score?.ownership}
        />
      </div>
      <aside className="panel">
        {me === null && st.phase !== 'finished' && !gaugeError && <Gauge gauge={gauge} />}
        {spectating && st.phase !== 'finished' && (
          <NarrationSelect
            value={narration}
            onChange={(v) => {
              setNarration(v);
              saveNarrationChoice(v);
            }}
          />
        )}
        <PlayerRow
          color={WHITE}
          user={view.white}
          captures={st.captures.white}
          toMove={st.phase === 'playing' && st.toMove === WHITE}
          clock={<Clock settings={view.clock} clock={view.clocks.white} elapsed={elapsed} running={st.phase === 'playing' && st.toMove === WHITE} />}
          ratingChange={view.ratingChange?.white}
        />
        <PlayerRow
          color={BLACK}
          user={view.black}
          captures={st.captures.black}
          toMove={st.phase === 'playing' && st.toMove === BLACK}
          clock={<Clock settings={view.clock} clock={view.clocks.black} elapsed={elapsed} running={st.phase === 'playing' && st.toMove === BLACK} />}
          ratingChange={view.ratingChange?.black}
        />
        {!connected && st.phase !== 'finished' && (
          <p className="notice warn" role="status">
            サーバーとの接続が切れました。再接続しています…（時計は進んでいます）
          </p>
        )}
        {opponentAway !== null && (
          <div className="notice warn away" role="status">
            相手の接続が切れています（{Math.floor(opponentAway / 1000)}秒）。相手の時計は進んでいます。
            {opponentAway >= claimAfter ? (
              <>
                <br />
                待ち続けることも、この対局を勝ちとして終えることもできます。
                <div className="buttons">
                  <button
                    className="primary"
                    onClick={() => {
                      if (confirm('相手の接続切れで、この対局をあなたの勝ちとして終えますか？')) void act('game:claimAway');
                    }}
                  >
                    勝ちとして終える
                  </button>
                </div>
              </>
            ) : (
              <>
                <br />
                {Math.ceil((claimAfter - opponentAway) / 1000)}秒たっても戻らなければ、勝ちとして終えられます。
              </>
            )}
          </div>
        )}
        {me === null &&
          st.phase !== 'finished' &&
          (['black', 'white'] as const).map((c) => {
            const t = awayFor(c);
            return t === null ? null : (
              <p key={c} className="meta">
                {c === 'black' ? '黒' : '白'}の対局者の接続が切れています（{Math.floor(t / 1000)}秒）
              </p>
            );
          })}
        <div className={`status${st.phase === 'finished' ? ' result' : ''}`}>{status}</div>
        <div className="meta">
          {st.moves.length}手目{last ? `（${last.c === BLACK ? '黒' : '白'} ${pointName(last.p, st.settings.size)}）` : ''} · コミ
          {st.settings.komi} · {st.settings.ruleset === 'japanese' ? '日本ルール' : '中国ルール'}
          {view.rated ? ' · レート対局' : ''} · 観戦 {view.spectators}
        </div>
        {st.score && st.phase !== 'playing' && (
          <div className="score">
            黒 {st.score.black} − 白 {st.score.white}
            <small>
              （地 {st.score.blackTerritory} / {st.score.whiteTerritory}
              {st.settings.ruleset === 'japanese'
                ? `・アゲハマ ${st.score.blackPrisoners} / ${st.score.whitePrisoners}`
                : `・石 ${st.score.blackStones} / ${st.score.whiteStones}`}
              ）
            </small>
          </div>
        )}
        {error && <p className="error">{error}</p>}
        {me && st.phase === 'playing' && confirmMoves && myTurn && pending !== null && (
          <div className="buttons confirm-move">
            <button className="primary" onClick={() => play(pending)}>
              ここに打つ（{pointName(pending, st.settings.size)}）
            </button>
            <button onClick={() => setPending(null)}>やめる</button>
          </div>
        )}
        {me && st.phase === 'playing' && (
          <label className="check confirm-toggle">
            <input
              type="checkbox"
              checked={confirmMoves}
              onChange={(e) => {
                setConfirmMoves(e.target.checked);
                saveConfirmMoves(e.target.checked);
                setPending(null);
              }}
            />
            打つ前に確認する（2回タップで着手）
          </label>
        )}
        {me && st.phase === 'playing' && (
          <div className="buttons">
            <button disabled={!myTurn} onClick={() => void act('game:pass', st.moves.length)}>
              パス
            </button>
            <button
              className="danger"
              onClick={() => {
                if (confirm('投了しますか？')) void act('game:resign');
              }}
            >
              投了
            </button>
          </div>
        )}
        {me && st.phase === 'scoring' && (
          <div className="buttons">
            <button className="primary" disabled={st.accepted.includes(me)} onClick={() => void act('game:acceptScore')}>
              {st.accepted.includes(me) ? '相手の合意待ち' : '合意する'}
            </button>
            <button onClick={() => void act('game:resume')}>対局再開</button>
          </div>
        )}
        <div className="buttons">
          <a className="button" href={`/api/games/${view.id}/sgf`}>
            棋譜(SGF)を保存
          </a>
          {st.phase === 'finished' && <Link className="button" to="/">ロビーへ</Link>}
        </div>
        <Chat
          gameId={view.id}
          messages={chat}
          canPost={!!user}
          placeholder={me && (me === BLACK ? view.white : view.black).bot ? 'AIに話しかける' : 'メッセージ'}
        />
      </aside>
    </div>
  );
}

function PlayerRow(props: {
  color: Stone;
  user: PublicUser;
  captures: number;
  toMove: boolean;
  clock: React.ReactNode;
  ratingChange?: number;
}) {
  const { color, user, captures, toMove, clock, ratingChange } = props;
  return (
    <div className={`player${toMove ? ' to-move' : ''}`}>
      <span className={`dot ${color === BLACK ? 'black' : 'white'}`} />
      <Avatar u={user} size={32} />
      <div className="who">
        <span>
          <Link to={`/u/${user.username}`} title={`@${user.username}`}>
            {user.displayName}
          </Link>
          <BotBadge user={user} />
        </span>{' '}
        <span className="rank">{user.rank}</span>
        {ratingChange !== undefined && ratingChange !== null && (
          <span className={ratingChange >= 0 ? 'up' : 'down'}>
            {' '}
            {ratingChange >= 0 ? '+' : ''}
            {ratingChange}
          </span>
        )}
        <small>アゲハマ {captures}</small>
      </div>
      {clock}
    </div>
  );
}

function Chat(props: { gameId: string; messages: ChatMessage[]; canPost: boolean; placeholder: string }) {
  const { gameId, messages, canPost, placeholder } = props;
  const [text, setText] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollTo(0, box.current.scrollHeight);
  }, [messages.length]);
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    const r = await call('game:chat', gameId, text);
    if (r.ok) setText('');
  };
  return (
    <div className="chat">
      <div className="messages" ref={box}>
        {messages.length === 0 && <p className="empty">チャット</p>}
        {messages.map((m, i) => (
          <p key={i}>
            <b>{m.user}</b> {m.text}
          </p>
        ))}
      </div>
      {canPost && (
        <form onSubmit={send}>
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={300} placeholder={placeholder} />
        </form>
      )}
    </div>
  );
}

function Replay({ record }: { record: GameRecord }) {
  const [n, setN] = useState(record.moves.length);
  const game = useMemo(() => Game.fromMoves(record.settings, record.moves.slice(0, n)), [record, n]);
  const last = record.moves[n - 1];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') setN((x) => Math.max(0, x - 1));
      if (e.key === 'ArrowRight') setN((x) => Math.min(record.moves.length, x + 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [record.moves.length]);

  return (
    <div className="game">
      <div className="board-wrap">
        <Board size={record.settings.size} cells={Array.from(game.board.cells)} lastMove={last?.p} />
      </div>
      <aside className="panel">
        <PlayerRow color={WHITE} user={record.white} captures={game.capturesByWhite} toMove={false} clock={null} ratingChange={record.ratingChange?.white} />
        <PlayerRow color={BLACK} user={record.black} captures={game.capturesByBlack} toMove={false} clock={null} ratingChange={record.ratingChange?.black} />
        <div className="status result">{resultText(record.result)}</div>
        <div className="meta">
          {n} / {record.moves.length}手{last ? `（${last.c === BLACK ? '黒' : '白'} ${pointName(last.p, record.settings.size)}）` : ''} ·{' '}
          {new Date(record.startedAt).toLocaleString('ja-JP')}
        </div>
        <input
          type="range"
          className="slider"
          min={0}
          max={record.moves.length}
          value={n}
          onChange={(e) => setN(Number(e.target.value))}
        />
        <div className="buttons">
          <button onClick={() => setN(0)}>|◀</button>
          <button onClick={() => setN((x) => Math.max(0, x - 1))}>◀</button>
          <button onClick={() => setN((x) => Math.min(record.moves.length, x + 1))}>▶</button>
          <button onClick={() => setN(record.moves.length)}>▶|</button>
        </div>
        <div className="buttons">
          <a className="button" href={`/api/games/${record.id}/sgf`}>
            棋譜(SGF)を保存
          </a>
        </div>
      </aside>
    </div>
  );
}
