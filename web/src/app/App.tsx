import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';

import svgDefs from '../cards/svgDefs.html?raw';
import { boot, startPolling } from '../game/session';
import { S, useGame } from '../game/store';
import { Toaster } from '../ui/Toaster';
import { FriendsPage } from '../features/social/FriendsPage';
import { LinkClaim } from '../features/social/LinkClaim';
import { ProfilePage } from '../features/social/ProfilePage';
import { SettingsPage } from '../features/settings/SettingsPage';
import { RankingPage } from '../features/social/RankingPage';
import { ShareDialog } from '../features/social/ShareDialog';
import { installViewerActions } from '../features/social/showcase';
import { bibiPlay, bibiQueue } from '../features/achievements/bibi';
import { openingHooks } from '../features/crates/opening';
import { showJackpotResult } from '../features/casino/jackpotResult';
import { BinderPage } from '../features/binder/BinderPage';
import { CratesPage } from '../features/crates/CratesPage';
import { HomePage } from '../features/home/HomePage';
import { ForgePage } from '../features/forge/ForgePage';
import { MarketPage } from '../features/market/MarketPage';
import { noteMarketBonus } from '../features/market/bonus';
import { InventoryPage } from '../features/inventory/InventoryPage';
import { OtherInventoryPage } from '../features/inventory/OtherInventory';
import { noteUfo } from '../features/inventory/ufo';
import { LoginPage } from '../features/auth/LoginPage';
import { EmailChangePage } from '../features/auth/EmailChangePage';
import { VerifyEmailPage } from '../features/auth/VerifyEmailPage';
import { noteQuest } from '../features/crates/QuestBox';
import { noteCtf } from '../features/home/CtfQuest';
import { Stage } from '../features/crates/Stage';
import { Notices, showChristmas, showMessages, showReferral, showTerms, startNotices } from '../features/notices/Notices';
import { LEGAL_PATHS, LegalPage } from '../features/legal/LegalPages';
import { ReportDialog } from '../features/legal/ReportDialog';
import { ArenaStatsDialog } from '../features/arena/ArenaStatsDialog';
import { RenderCard } from '../features/render/RenderCard';
import { achPoll } from '../features/achievements/popups';
import { expHeader, noteExp } from '../features/exp/exp';
import { LevelPage } from '../features/exp/LevelPage';
import { ExpChoiceHost } from '../features/exp/ExpChoice';
import { StickerEditorHost } from '../features/stickers/StickerEditor';
import { StickerRevealHost } from '../features/stickers/StickerReveal';
import { onResponseHeaders } from '../api/client';
import { luckySaved } from '../features/achievements/popups';
import { AppShell } from './AppShell';
import styles from './App.module.css';


// odpowiedź /api/me co 30 s: to, co mogło się zmienić bez udziału gracza
function onMe(me: any) {
  noteQuest(me.quest);
  noteCtf(me.ctf);
  noteUfo(me);
  noteExp(me.exp);
  noteMarketBonus(me.marketBonus);
  if (me.horseNews?.length) import('../features/casino/horsesEngine').then(m => m.hrNews(me.horseNews));
  if (me.achUnseen && !S.opening) achPoll();
  if (me.jackpot) showJackpotResult(me.jackpot);
  if (me.messages?.length) showMessages(me.messages);
  if (me.referral?.length) showReferral(me.referral);
  if (me.christmas) showChristmas(me.christmas);
  showTerms(me);
}

installViewerActions();

function Game() {
  const { pathname } = useLocation();
  const [failed, setFailed] = useState(false);
  const game = useGame();

  useEffect(() => {
    let stop: undefined | (() => void), alive = true;
    openingHooks.bibiPlay = bibiPlay;
    onResponseHeaders({ achievements: achPoll, bibi: bibiQueue, exp: expHeader, lucky: luckySaved });
    boot().then(me => {
      if (!alive) return;
      noteQuest(me.quest);
      noteCtf(me.ctf);
      noteUfo(me);
      noteExp(me.exp);
      noteMarketBonus(me.marketBonus);
      startNotices(me);
      if (S.cfg.arena) import('../features/arena/arena').then(m => m.startArena());   // Arena: tylko gracze z dostępem (admini albo „Arena dla wszystkich”) pytają serwer o wyzwania i pobierają jej kod
      if (me.jackpot) setTimeout(() => showJackpotResult(me.jackpot), 600);
      if (me.achUnseen) setTimeout(achPoll, 2500);   // zdobyte, gdy nie było mnie w grze
      stop = startPolling(onMe);
    }).catch(() => setFailed(true));
    return () => { alive = false; stop?.(); };
  }, []);

  if (failed) return <div className={styles.splash}>Nie można połączyć się z serwerem. Odśwież stronę.</div>;
  if (!game.cfg || !game.state) return <div className={styles.splash} aria-busy="true">Wczytywanie gry</div>;
  if (pathname === '/render/card') return <RenderCard />;   // zrzuty kart dla bota Discorda: bez paska i okien
  if (ADMIN_PATHS.some(p => pathname === p || pathname.startsWith(`${p}/`))) return <Suspense fallback={null}><AdminApp /></Suspense>;
  return (
    <AppShell>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/crates" element={<CratesPage />} />
          <Route path="/inventory/*" element={<InventoryPage />} />
          <Route path="/binder" element={<BinderPage />} />
          <Route path="/binder/hall-of-fame" element={<Navigate to="/ranking/hall-of-fame" replace />} />
          <Route path="/forge" element={<ForgePage />} />
          <Route path="/market" element={<MarketPage />} />
          <Route path="/casino" element={<CasinoPage />} />
          <Route path="/arena" element={<ArenaPage />} />
          <Route path="/games" element={<ChessPage />} />
          <Route path="/games/snake3d" element={<Navigate to="/games/turbo/snake" replace />} />
          <Route path="/games/mgla" element={<Navigate to="/games/scamrooms" replace />} />
          <Route path="/games/:tab" element={<ChessPage />} />
          <Route path="/games/:tab/:sub" element={<ChessPage />} />
          <Route path="/passport" element={<PassportPage />} />
          <Route path="/sklep" element={<ShopPage />} />
          <Route path="/quests" element={<QuestsPage />} />
          <Route path="/level" element={<LevelPage />} />
          <Route path="/friends" element={<FriendsPage />} />
          <Route path="/ranking" element={<RankingPage />} />
          <Route path="/ranking/:tab" element={<RankingPage />} />
          <Route path="/player/:name" element={<ProfilePage />} />
          <Route path="/player/:name/inventory" element={<OtherInventoryPage />} />
          <Route path="/ustawienia" element={<SettingsPage />} />
          <Route path="/link/:token" element={<LinkClaim />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      <Stage />
      <Notices />
      <ExpChoiceHost />
      <StickerEditorHost />
      <StickerRevealHost />
      <ShareDialog />
      <ReportDialog />
      {game.cfg?.arena && <ArenaStatsDialog />}
    </AppShell>
  );
}

// zakładki z dużym kodem (kasyno, gry, Arena) pobierają się dopiero przy pierwszym wejściu
const CasinoPage = lazy(() => import('../features/casino/CasinoPage').then(m => ({ default: m.CasinoPage })));
const ChessPage = lazy(() => import('../features/chess/ChessPage').then(m => ({ default: m.ChessPage })));
const ArenaPage = lazy(() => import('../features/arena/ArenaPage').then(m => ({ default: m.ArenaPage })));
const QuestsPage = lazy(() => import('../features/quests/QuestsPage').then(m => ({ default: m.QuestsPage })));
const ShopPage = lazy(() => import('../features/shop/ShopPage').then(m => ({ default: m.ShopPage })));
const PassportPage = lazy(() => import('../features/passport/PassportPage').then(m => ({ default: m.PassportPage })));
const AdminApp = lazy(() => import('../features/admin/AdminApp'));
const ADMIN_PATHS = ['/admin', '/variants', '/stickers', '/designer', '/mockups'];

export function App() {
  const { pathname } = useLocation();
  return (
    <>
      <div className="svg-defs" aria-hidden="true" dangerouslySetInnerHTML={{ __html: svgDefs }} />
      {pathname === '/login' ? <LoginPage /> : pathname.replace(/\/$/, '') === '/konto/email' ? <EmailChangePage /> : pathname.replace(/\/$/, '') === '/konto/potwierdz' ? <VerifyEmailPage /> : LEGAL_PATHS.includes(pathname.replace(/\/$/, '')) ? <LegalPage /> : <Game />}
      <Toaster />
      <canvas id="confetti" />
      <canvas id="fxCanvas" />
    </>
  );
}
