import React, { useEffect } from 'react';
import { Route } from 'react-router-dom';
import { Toaster } from 'sonner';
import Navbar from './components/Navbar';
const AppLanding = React.lazy(() => import('./features/app-landing/AppLanding.jsx'));
import Reports from './pages/Reports';
// The new Admin is a separate HTML entry. Hand client-side links to the
// server as well so public site styles, analytics and navigation stay behind.
function AdminEntry() {
  useEffect(() => {
    const { pathname, search, hash } = window.location;
    window.location.replace(pathname + search + hash);
  }, []);
  return <p role="status">Opening Admin…</p>;
}

const Admin = React.lazy(() => import('./pages/Admin'));
const QuickAmericanoShare = React.lazy(() => import('./pages/QuickAmericanoShare'));
import Players from './pages/Players';
import Calendar from './pages/Calendar';
import EventDetails from './pages/EventDetails';
import Rankings from './pages/Rankings';
const ProPadel = React.lazy(() => import('./pages/ProPadel'));
import Broll from './pages/Broll';
import Ladies from './pages/Ladies';
import Juniors from './pages/Juniors';
import Mens40 from './pages/Mens40';
import AllTournaments from './pages/AllTournaments';
import Blog from './pages/Blog';
import BlogPost from './pages/BlogPost';
import KitKatLeague from './pages/KitKatLeague';
import NorthVsSouth from './pages/NorthVsSouth';

import TournamentDraw from './pages/TournamentDraw';
import Organisations from './pages/Organisations';
import OrganisationPage from './pages/OrganisationPage';
import Federations from './pages/Federations';
import FederationPage from './pages/FederationPage';
import Clubs from './pages/Clubs';
import ClubPage from './pages/ClubPage';
import ClubGroups from './pages/ClubGroups';
import ClubGroupPage from './pages/ClubGroupPage';
import PlayerProfile from './pages/PlayerProfile'; // Added import
import ApprovedCoaches from './pages/ApprovedCoaches';
import CoachingVideos from './pages/CoachingVideos';
import CoachRegistration from './pages/CoachRegistration';
import Gallery from './pages/Gallery';
import AlbumDetails from './pages/AlbumDetails';
import Contact from './pages/Contact';
import PrivacyPolicy from './pages/PrivacyPolicy';
import NotFound from './pages/NotFound';
import SearchPageMetadata from './components/SearchPageMetadata.jsx';
import ResetPassword from './pages/ResetPassword';
import ClaimClubInvite from './pages/ClaimClubInvite';
import SiteFooter from './components/SiteFooter';
import { Analytics } from "@vercel/analytics/react";
import { SpeedInsights } from "@vercel/speed-insights/react";
import { SEOAdminPanel, GoogleAnalytics } from '@burkcorp/reactmath';
import { useLocation, useNavigate } from 'react-router-dom';
import { supabase } from './supabaseClient';
import { useWebAnalytics } from './lib/use-web-analytics';
import { MonitoredRoutes } from './lib/web-monitoring';
import { SearchProvider } from './context/SearchContext';
import SearchPalette from './components/SearchPalette';

import MembersOnlyModal from './components/MembersOnlyModal';
import MobileBottomNav from './components/MobileBottomNav';
import { MembersOnlyProvider } from './context/MembersOnlyContext';

import { LEGACY_ADMIN_PATH } from './utils/adminRoutes.js';
import { isAdminPath, isPrivacyPolicyRoute, requiresAuth } from './utils/routeAccess';

// The Draw Lab is deliberately absent from production builds. It has no
// Supabase dependency and persists simulations only in this browser.
const DrawLab = import.meta.env.DEV ? React.lazy(() => import('./pages/DrawLab')) : null;

function AppContent() {
  const location = useLocation();
  const navigate = useNavigate();
  const [session, setSession] = React.useState(null);
  const [loading, setLoading] = React.useState(true);
  const [membersOnlyPrompt, setMembersOnlyPrompt] = React.useState(false);
  useWebAnalytics(location.pathname, session?.user?.id, loading);

  useEffect(() => {
    // INITIAL_SESSION also supplies the saved session without a separate lock request.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      console.log('App: Auth Event:', event);
      setSession(session);
      setLoading(false);

      // SIGNED_IN can happen via magic link OR normal login
      // INITIAL_SESSION occurs on page load if a session already exists
      if (event === 'SIGNED_IN') {
        const hash = window.location.hash;
        const isMagicLink = hash.includes('access_token=') && (hash.includes('type=magiclink') || hash.includes('type=recovery') || hash.includes('type=invite'));

        if (isMagicLink) {
          const isRecovery = hash.includes('type=recovery');
          const targetPath = isRecovery ? '/reset-password' : '/';

          console.log(`App: Detected link sign-in (${targetPath}). Redirecting...`);
          // Small delay to ensure session is fully processed
          setTimeout(() => navigate(targetPath), 500);
        }
      }

      if (event === 'PASSWORD_RECOVERY') {
        console.log('App: Detected password recovery event. Redirecting to reset-password...');
        navigate('/reset-password');
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [navigate]);

  const isAppLanding = location.pathname === '/';
  const isHeroRoute = isAppLanding || location.pathname === '/calendar' || location.pathname.startsWith('/calendar/') || location.pathname === '/players' || location.pathname === '/rankings' || location.pathname === '/federations' || location.pathname.startsWith('/federations/') || location.pathname === '/clubs' || location.pathname.startsWith('/clubs/') || location.pathname === '/groups' || location.pathname.startsWith('/groups/');
  const isAmericanoShare = /^\/americano\//i.test(location.pathname);
  const isAdminRoute = isAdminPath(location.pathname);
  const routeRequiresAuth = requiresAuth(location.pathname);
  const showMembersOnly =
    !isPrivacyPolicyRoute(location.pathname) &&
    ((!loading && !session && routeRequiresAuth) || membersOnlyPrompt);

  useEffect(() => {
    if (session || isPrivacyPolicyRoute(location.pathname)) {
      setMembersOnlyPrompt(false);
    }
  }, [session, location.pathname]);

  const handleRestrictedNav = () => {
    if (session) return;
    setMembersOnlyPrompt(true);
  };
  
  useEffect(() => {
    if (!isAppLanding) window.scrollTo(0, 0);
  }, [isAppLanding, location.pathname]);

  return (
    <MembersOnlyProvider promptMembersOnly={() => setMembersOnlyPrompt(true)}>
    <div className={isAppLanding ? "min-h-screen" : "bg-[#0a0a0a] min-h-screen text-white font-sans overflow-x-hidden"}>
      <SearchPageMetadata />
      {!isAmericanoShare && <><GoogleAnalytics /><Analytics /><SpeedInsights /></>}
      {!isAppLanding && !isAdminRoute && <Navbar isDark={location.pathname === '/tournaments/broll'} />}
      <div id="site-content" className={`${isHeroRoute ? '' : 'max-md:pt-20'}`}>
        <MonitoredRoutes>
          <Route path="/" element={(
            <React.Suspense fallback={<div className="min-h-screen bg-[#f8f9f5]" />}>
              <AppLanding />
            </React.Suspense>
          )} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/admin/*" element={<AdminEntry />} />
          <Route path={LEGACY_ADMIN_PATH} element={<React.Suspense fallback={<div role="status" className="min-h-screen p-8 text-gray-400">Loading admin…</div>}><Admin /></React.Suspense>} />
          {import.meta.env.DEV && <Route path="/admin/draw-lab" element={<React.Suspense fallback={<div className="min-h-screen bg-black p-8 text-white">Loading Draw Lab…</div>}><DrawLab /></React.Suspense>} />}
          <Route path="/players" element={<Players />} /> {/* Added route for Players */}
          <Route path="/calendar" element={<Calendar />} />
          <Route path="/americano/:id" element={<React.Suspense fallback={<div role="status" className="p-8">Loading game…</div>}><QuickAmericanoShare /></React.Suspense>} />
          <Route path="/calendar/:slug" element={<EventDetails />} />
          <Route path="/rankings" element={<Rankings />} />
          <Route path="/pro" element={<React.Suspense fallback={<div className="p-24 text-center">Loading Pro Padel…</div>}><ProPadel /></React.Suspense>} />
          <Route path="/pro/:section" element={<React.Suspense fallback={<div className="p-24 text-center">Loading Pro Padel…</div>}><ProPadel /></React.Suspense>} />
          <Route path="/pro/players/:id" element={<React.Suspense fallback={<div className="p-24 text-center">Loading player…</div>}><ProPadel /></React.Suspense>} />
          <Route path="/pro/players/:id/:slug" element={<React.Suspense fallback={<div className="p-24 text-center">Loading player…</div>}><ProPadel /></React.Suspense>} />
          <Route path="/organisations" element={<Organisations />} />
          <Route path="/organisations/:slug" element={<OrganisationPage />} />
          <Route path="/federations" element={<Federations />} />
          <Route path="/federations/:slug" element={<FederationPage />} />
          <Route path="/clubs" element={<Clubs />} />
          <Route path="/clubs/:slug" element={<ClubPage />} />
          <Route path="/groups" element={<ClubGroups />} />
          <Route path="/groups/:slug" element={<ClubGroupPage />} />
          <Route path="/tournaments/broll" element={<Broll />} />
          <Route path="/tournaments/kit-kat-league" element={<KitKatLeague />} />
          <Route path="/tournaments/north-vs-south" element={<NorthVsSouth />} />
          <Route path="/tournaments/ladies" element={<Ladies />} />
          <Route path="/tournaments/juniors" element={<Juniors />} />
          <Route path="/tournaments/mens40" element={<Mens40 />} />
          <Route path="/tournaments/all" element={<AllTournaments />} />
          <Route path="/blog" element={<Blog />} />
          <Route path="/blog/:slug" element={<BlogPost />} />
          <Route path="/gallery" element={<Gallery />} />
          <Route path="/gallery/:slug" element={<AlbumDetails />} />
          <Route path="/contact" element={<Contact />} />
          <Route path="/privacy-policy" element={<PrivacyPolicy />} />
          <Route path="/results/:id" element={<TournamentDraw />} />
          <Route path="/draws/:id" element={<TournamentDraw />} />
          <Route path="/draws-preview/:id" element={<TournamentDraw />} />
          <Route path="/native-draws/:id" element={<TournamentDraw />} />
          <Route path="/profile" element={<PlayerProfile />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/claim-club" element={<ClaimClubInvite />} />
          <Route path="/academy/coaches" element={<ApprovedCoaches />} />
          <Route path="/academy/videos" element={<CoachingVideos />} />
          <Route path="/academy/register" element={<CoachRegistration />} />
          <Route path="*" element={<NotFound />} />
        </MonitoredRoutes>
      </div>
      {!isAppLanding && !isAdminRoute && <SiteFooter />}
      <SEOAdminPanel />
      <Toaster
        position="top-right"
        toastOptions={{
          style: { background: '#CCFF00', color: 'black', border: 'none', fontWeight: 'bold' }
        }}
      />
      {!isAppLanding && (
        <>
          <MembersOnlyModal
            isOpen={showMembersOnly}
            onClose={() => setMembersOnlyPrompt(false)}
          />
          <MobileBottomNav
            session={session}
            authLoading={loading}
            onRestrictedNav={handleRestrictedNav}
          />
        </>
      )}

    </div>
    </MembersOnlyProvider>
  );
}

function App() {
  const { pathname } = useLocation();

  return (
    <SearchProvider>
      <AppContent />
      {pathname !== '/' && <SearchPalette />}
    </SearchProvider>
  );
}

export default App;
