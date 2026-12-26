import { useCallback, useEffect, useRef, useState } from 'react';
import { api, buildWsUrl } from '../api';

const SCORECARD_CACHE_KEY = 'krikbuzz_last_scorecard_';

export function useMatchStream(matchId = 'demo', { onWicket, onScoredOver } = {}) {
  const [scorecard, setScorecard] = useState(() => {
    try {
      const cached = localStorage.getItem(SCORECARD_CACHE_KEY + matchId);
      return cached ? JSON.parse(cached) : null;
    } catch {
      return null;
    }
  });
  const [balls, setBalls] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [summaries, setSummaries] = useState([]);
  const [connState, setConnState] = useState('connecting'); // connecting | live | reconnecting | offline
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [replayedNotice, setReplayedNotice] = useState(null);
  const [lastBallSeq, setLastBallSeq] = useState(0);
  const [usingOfflineCache, setUsingOfflineCache] = useState(false);

  const lastSeqRef = useRef(0);
  const seenBallSeqsRef = useRef(new Set());
  const seenChatIdsRef = useRef(new Set());
  const wsRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const retryAttemptRef = useRef(0);
  const onWicketRef = useRef(onWicket);
  const onScoredOverRef = useRef(onScoredOver);

  onWicketRef.current = onWicket;
  onScoredOverRef.current = onScoredOver;

  const mergeBall = useCallback((ball) => {
    if (!ball || typeof ball.seq !== 'number') return false;
    if (seenBallSeqsRef.current.has(ball.seq)) return false;
    seenBallSeqsRef.current.add(ball.seq);
    if (ball.seq > lastSeqRef.current) {
      lastSeqRef.current = ball.seq;
      setLastBallSeq(ball.seq);
    }
    setBalls((prev) => {
      const next = [...prev, ball];
      next.sort((a, b) => a.seq - b.seq);
      return next.slice(-150);
    });
    return true;
  }, []);

  const mergeChat = useCallback((msg) => {
    if (!msg || typeof msg.id !== 'number') return;
    if (seenChatIdsRef.current.has(msg.id)) return;
    seenChatIdsRef.current.add(msg.id);
    setChatMessages((prev) => [...prev, msg].slice(-120));
  }, []);

  const persistScorecard = useCallback(
    (sc) => {
      if (!sc) return;
      setScorecard(sc);
      try {
        localStorage.setItem(SCORECARD_CACHE_KEY + matchId, JSON.stringify(sc));
      } catch {
        // Ignore storage quota errors
      }
    },
    [matchId]
  );

  // Initial HTTP hydration (works offline via SW + localStorage cache)
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.all([
      api.getMatch(matchId),
      api.getBallsSince(matchId, 0),
      api.getChat(matchId),
      api.getLeaderboard(matchId),
    ])
      .then(([matchRes, ballsRes, chatRes, lbRes]) => {
        if (cancelled) return;
        setUsingOfflineCache(false);
        persistScorecard(matchRes.scorecard);
        setSummaries(matchRes.inningsSummaries || []);
        seenBallSeqsRef.current = new Set();
        const sortedBalls = (ballsRes.balls || []).sort((a, b) => a.seq - b.seq);
        for (const b of sortedBalls) {
          seenBallSeqsRef.current.add(b.seq);
          if (b.seq > lastSeqRef.current) lastSeqRef.current = b.seq;
        }
        setLastBallSeq(lastSeqRef.current);
        setBalls(sortedBalls.slice(-150));

        seenChatIdsRef.current = new Set();
        const msgs = chatRes.messages || [];
        for (const m of msgs) seenChatIdsRef.current.add(m.id);
        setChatMessages(msgs);

        setLeaderboard(lbRes.leaderboard || []);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err.message || 'Could not reach live server.');
        setUsingOfflineCache(Boolean(localStorage.getItem(SCORECARD_CACHE_KEY + matchId)));
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [matchId, persistScorecard]);

  // Resilient WebSocket connection with exponential backoff & seq replay
  useEffect(() => {
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const since = lastSeqRef.current;
      const url = buildWsUrl(matchId, since);
      setConnState(retryAttemptRef.current > 0 ? 'reconnecting' : 'connecting');

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) return;
        retryAttemptRef.current = 0;
        setConnState('live');
        setError(null);
        setUsingOfflineCache(false);
      };

      ws.onmessage = (event) => {
        if (disposed) return;
        let data;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }

        switch (data.type) {
          case 'hello': {
            if (data.scorecard) persistScorecard(data.scorecard);
            break;
          }
          case 'replay_complete': {
            if (data.replayedCount > 0) {
              setReplayedNotice(`Caught up ${data.replayedCount} missed ball${data.replayedCount === 1 ? '' : 's'}`);
              setTimeout(() => setReplayedNotice(null), 3500);
            }
            break;
          }
          case 'ball': {
            const added = mergeBall(data.ball);
            if (data.scorecard) persistScorecard(data.scorecard);
            if (added && !data.replayed && data.ball?.isWicket && onWicketRef.current) {
              onWicketRef.current(data.ball, data.scorecard);
            }
            break;
          }
          case 'commentary': {
            setBalls((prev) =>
              prev.map((b) =>
                b.seq === data.seq
                  ? { ...b, commentary: data.commentary, commentarySource: data.source }
                  : b
              )
            );
            break;
          }
          case 'chat': {
            mergeChat(data.message);
            break;
          }
          case 'leaderboard': {
            if (Array.isArray(data.leaderboard)) {
              setLeaderboard(data.leaderboard);
            }
            if (data.lastScoredOver && onScoredOverRef.current) {
              onScoredOverRef.current(data.lastScoredOver);
            }
            break;
          }
          case 'innings_summary': {
            setSummaries((prev) => {
              const filtered = prev.filter(
                (s) => !(s.innings === data.innings && s.round === data.round)
              );
              return [
                ...filtered,
                {
                  round: data.round,
                  innings: data.innings,
                  battingTeam: data.battingTeam,
                  scoreLine: data.scoreLine,
                  highlights: data.highlights,
                  source: data.source,
                },
              ].sort((a, b) => a.innings - b.innings);
            });
            break;
          }
          case 'snapshot': {
            if (data.scorecard) {
              persistScorecard(data.scorecard);
              if (data.event === 'new_match_loop' || data.event === 'admin_reset') {
                setSummaries([]);
              }
            }
            break;
          }
          default:
            break;
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        if (!navigator.onLine) {
          setConnState('offline');
        } else {
          setConnState('reconnecting');
        }
        const delay = Math.min(8000, 600 * Math.pow(1.7, retryAttemptRef.current));
        retryAttemptRef.current += 1;
        reconnectTimerRef.current = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    const handleOnline = () => {
      if (wsRef.current?.readyState !== WebSocket.OPEN) {
        retryAttemptRef.current = 0;
        clearTimeout(reconnectTimerRef.current);
        connect();
      }
    };

    const handleOffline = () => {
      setConnState('offline');
      setUsingOfflineCache(true);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    connect();

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
    };
  }, [matchId, mergeBall, mergeChat, persistScorecard]);

  return {
    scorecard,
    balls,
    chatMessages,
    leaderboard,
    summaries,
    connState,
    loading,
    error,
    replayedNotice,
    lastBallSeq,
    usingOfflineCache,
    refreshLeaderboard: useCallback(async () => {
      try {
        const res = await api.getLeaderboard(matchId);
        setLeaderboard(res.leaderboard || []);
      } catch {
        // Ignore transient errors
      }
    }, [matchId]),
  };
}
