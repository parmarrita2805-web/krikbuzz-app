import React, { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  BellOff,
  ClipboardList,
  LogOut,
  MessageSquare,
  Radio,
  Sparkles,
  Target,
  Trophy,
  User,
  WifiOff,
} from 'lucide-react';
import { api, getStoredToken, getStoredUser, setStoredAuth } from './api';
import { useMatchStream } from './hooks/useMatchStream';
import ScoreboardHeader from './components/ScoreboardHeader';
import BallFeed from './components/BallFeed';
import ScorecardTable from './components/ScorecardTable';
import PredictionsPanel from './components/PredictionsPanel';
import LeaderboardPanel from './components/LeaderboardPanel';
import ChatPanel from './components/ChatPanel';
import AskMatchPanel from './components/AskMatchPanel';
import InningsSummaryBanner from './components/InningsSummaryBanner';
import AdminSimulatorBar from './components/AdminSimulatorBar';
import AuthModal from './components/AuthModal';

const MATCH_ID = 'demo';

export default function App() {
  const [user, setUser] = useState(() => getStoredUser());
  const [showAuth, setShowAuth] = useState(false);
  const [activeTab, setActiveTab] = useState('live');
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [toast, setToast] = useState(null);

  // Verify stored token on boot
  useEffect(() => {
    if (!getStoredToken()) return;
    api
      .me()
      .then((res) => {
        setUser(res.user);
        setStoredAuth(getStoredToken(), res.user);
      })
      .catch(() => {
        setStoredAuth('', null);
        setUser(null);
      });
  }, []);

  const showToast = useCallback((text) => {
    setToast(text);
    setTimeout(() => setToast(null), 4000);
  }, []);

  const handleWicket = useCallback(
    (ball, sc) => {
      if (!alertsEnabled || typeof Notification === 'undefined') return;
      if (Notification.permission === 'granted') {
        const title = `WICKET! ${sc?.battingTeam || ''} ${sc?.runs ?? ''}/${sc?.wickets ?? ''}`;
        const body = `${ball.bowler} removes ${ball.dismissedBatter || ball.batter} (${ball.overBall} ov)`;
        if (navigator.serviceWorker?.controller) {
          navigator.serviceWorker.ready.then((reg) => {
            reg.showNotification(title, { body, icon: '/icon.svg', tag: `wicket-${ball.seq}` });
          });
        } else {
          new Notification(title, { body, icon: '/icon.svg' });
        }
      }
    },
    [alertsEnabled]
  );

  const handleScoredOver = useCallback(
    (info) => {
      showToast(
        `Over ${info.over} scored: ${info.actualRuns} runs (${info.actualBucket}) — leaderboard updated!`
      );
    },
    [showToast]
  );

  const {
    scorecard,
    balls,
    chatMessages,
    leaderboard,
    summaries,
    connState,
    loading,
    error,
    replayedNotice,
    usingOfflineCache,
  } = useMatchStream(MATCH_ID, {
    onWicket: handleWicket,
    onScoredOver: handleScoredOver,
  });

  async function toggleWicketAlerts() {
    if (typeof Notification === 'undefined') {
      showToast('Browser notifications are not supported on this device.');
      return;
    }
    if (alertsEnabled) {
      setAlertsEnabled(false);
      showToast('Wicket alerts muted.');
      return;
    }
    const permission = await Notification.requestPermission();
    if (permission === 'granted') {
      setAlertsEnabled(true);
      showToast('Wicket push notifications enabled!');
    } else {
      showToast('Notification permission denied by browser.');
    }
  }

  function handleAuthenticated(token, authedUser) {
    setStoredAuth(token, authedUser);
    setUser(authedUser);
    showToast(`Welcome, ${authedUser.name}!`);
  }

  function handleLogout() {
    setStoredAuth('', null);
    setUser(null);
    showToast('Signed out.');
  }

  const connLabel =
    connState === 'live'
      ? 'Live'
      : connState === 'reconnecting'
        ? 'Reconnecting'
        : connState === 'offline'
          ? 'Offline'
          : 'Connecting';

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">
              <Radio size={17} color="#fff" />
            </div>
            <div>
              <div className="brand-name">Krikbuzz Live</div>
              <div className="brand-sub">Real-Time AI Match Centre</div>
            </div>
          </div>

          <div className="topbar-actions">
            <span className={`conn-pill ${connState}`} aria-live="polite">
              <span className="conn-dot" aria-hidden="true" />
              {connLabel}
            </span>

            <button
              type="button"
              className="btn btn-ghost-dark icon-btn"
              onClick={toggleWicketAlerts}
              title={alertsEnabled ? 'Mute wicket alerts' : 'Enable wicket push notifications'}
              aria-label={alertsEnabled ? 'Mute wicket alerts' : 'Enable wicket push notifications'}
            >
              {alertsEnabled ? <Bell size={15} aria-hidden="true" /> : <BellOff size={15} aria-hidden="true" />}
            </button>

            {user ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span
                  className="btn btn-ghost-dark btn-sm"
                  style={{ cursor: 'default' }}
                  title={`${user.email} (${user.role})`}
                >
                  <User size={13} aria-hidden="true" />
                  <span>{user.name.split(' ')[0]}</span>
                </span>
                <button
                  type="button"
                  className="btn btn-ghost-dark icon-btn"
                  onClick={handleLogout}
                  aria-label="Sign out"
                  title="Sign out"
                >
                  <LogOut size={14} aria-hidden="true" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setShowAuth(true)}
              >
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="app-shell">
        {usingOfflineCache && (
          <div className="notice-banner warning" role="status">
            <WifiOff size={15} aria-hidden="true" />
            Showing cached offline scorecard. Live feed will automatically catch up once back online.
          </div>
        )}

        {replayedNotice && (
          <div className="notice-banner info" role="status">
            <Radio size={15} aria-hidden="true" />
            {replayedNotice}
          </div>
        )}

        {toast && (
          <div className="notice-banner info" role="status">
            {toast}
          </div>
        )}

        {error && !scorecard && (
          <div className="notice-banner error" role="alert">
            {error}
          </div>
        )}

        <ScoreboardHeader scorecard={scorecard} />

        {user?.role === 'admin' && (
          <AdminSimulatorBar matchId={MATCH_ID} scorecard={scorecard} />
        )}

        <InningsSummaryBanner summaries={summaries} />

        <nav className="tabs-nav" aria-label="Match views">
          <button
            type="button"
            className={`tab-btn ${activeTab === 'live' ? 'active' : ''}`}
            onClick={() => setActiveTab('live')}
          >
            <Radio size={14} aria-hidden="true" /> Live
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'scorecard' ? 'active' : ''}`}
            onClick={() => setActiveTab('scorecard')}
          >
            <ClipboardList size={14} aria-hidden="true" /> Scorecard
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'predict' ? 'active' : ''}`}
            onClick={() => setActiveTab('predict')}
          >
            <Target size={14} aria-hidden="true" /> Predict
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'ranks' ? 'active' : ''}`}
            onClick={() => setActiveTab('ranks')}
          >
            <Trophy size={14} aria-hidden="true" /> Ranks
          </button>
          <button
            type="button"
            className={`tab-btn mobile-only-tab ${activeTab === 'chat' ? 'active' : ''}`}
            onClick={() => setActiveTab('chat')}
          >
            <MessageSquare size={14} aria-hidden="true" /> Chat
          </button>
          <button
            type="button"
            className={`tab-btn mobile-only-tab ${activeTab === 'ask' ? 'active' : ''}`}
            onClick={() => setActiveTab('ask')}
          >
            <Sparkles size={14} aria-hidden="true" /> Ask AI
          </button>
        </nav>

        <div className="content-grid">
          <div>
            {activeTab === 'live' && (
              <BallFeed balls={balls} loading={loading} activeRound={scorecard?.round} />
            )}
            {activeTab === 'scorecard' && <ScorecardTable scorecard={scorecard} />}
            {activeTab === 'predict' && (
              <PredictionsPanel
                matchId={MATCH_ID}
                scorecard={scorecard}
                user={user}
                onRequireAuth={() => setShowAuth(true)}
              />
            )}
            {activeTab === 'ranks' && (
              <LeaderboardPanel leaderboard={leaderboard} currentUserId={user?.id} />
            )}
            {activeTab === 'chat' && (
              <ChatPanel
                matchId={MATCH_ID}
                messages={chatMessages}
                user={user}
                onRequireAuth={() => setShowAuth(true)}
              />
            )}
            {activeTab === 'ask' && <AskMatchPanel matchId={MATCH_ID} />}
          </div>

          <aside className="sidebar-desktop" aria-label="Live interaction sidebar">
            <AskMatchPanel matchId={MATCH_ID} />
            <ChatPanel
              matchId={MATCH_ID}
              messages={chatMessages}
              user={user}
              onRequireAuth={() => setShowAuth(true)}
            />
          </aside>
        </div>
      </main>

      {showAuth && (
        <AuthModal
          onClose={() => setShowAuth(false)}
          onAuthenticated={handleAuthenticated}
        />
      )}
    </>
  );
}
