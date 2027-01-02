/*
 * Root router. Layout shells wrap their routes. All pages are migrated;
 * everything except the landing page is lazy-loaded.
 */
import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route, Navigate, Outlet } from 'react-router-dom'
import { Spinner } from '@/components/feedback/Spinner'
import { AppLayout } from '@/layouts/AppLayout'
import { ProtectedRoute } from '@/routes/ProtectedRoute'
import { RouteMeta } from '@/routes/RouteMeta'
import { Landing } from '@/features/landing/Landing'

// Only the landing page and its shell ship in the main bundle; every other route loads on demand.
const DashboardLayout = lazy(() =>
  import('@/layouts/DashboardLayout').then((m) => ({ default: m.DashboardLayout })),
)
const AdminLayout = lazy(() =>
  import('@/layouts/AdminLayout').then((m) => ({ default: m.AdminLayout })),
)
const NotFound = lazy(() =>
  import('@/pages/NotFound').then((m) => ({ default: m.NotFound })),
)
const Overview = lazy(() =>
  import('@/features/dashboard/Overview').then((m) => ({ default: m.Overview })),
)
const Commands = lazy(() =>
  import('@/features/dashboard/Commands').then((m) => ({ default: m.Commands })),
)
const Settings = lazy(() =>
  import('@/features/dashboard/Settings').then((m) => ({ default: m.Settings })),
)
const RankTracker = lazy(() =>
  import('@/features/dashboard/RankTracker').then((m) => ({ default: m.RankTracker })),
)
const Overlays = lazy(() =>
  import('@/features/dashboard/Overlays').then((m) => ({ default: m.Overlays })),
)
const Predictions = lazy(() =>
  import('@/features/dashboard/Predictions').then((m) => ({ default: m.Predictions })),
)
const Giveaways = lazy(() =>
  import('@/features/dashboard/Giveaways').then((m) => ({ default: m.Giveaways })),
)
const CustomBot = lazy(() =>
  import('@/features/dashboard/CustomBot').then((m) => ({ default: m.CustomBot })),
)
const Leaderboard = lazy(() =>
  import('@/features/leaderboard/Leaderboard').then((m) => ({ default: m.Leaderboard })),
)
const Cheaters = lazy(() =>
  import('@/features/cheaters/Cheaters').then((m) => ({ default: m.Cheaters })),
)
const Subscribe = lazy(() =>
  import('@/features/subscribe/Subscribe').then((m) => ({ default: m.Subscribe })),
)
const Docs = lazy(() =>
  import('@/features/docs/Docs').then((m) => ({ default: m.Docs })),
)
const Developer = lazy(() =>
  import('@/features/developer/Developer').then((m) => ({ default: m.Developer })),
)
const Legal = lazy(() =>
  import('@/features/legal/Legal').then((m) => ({ default: m.Legal })),
)
const TwitchDrops = lazy(() =>
  import('@/features/drops/Drops').then((m) => ({ default: m.Drops })),
)
const Banned = lazy(() =>
  import('@/pages/Banned').then((m) => ({ default: m.Banned })),
)
const SystemMessage = lazy(() =>
  import('@/pages/SystemMessage').then((m) => ({ default: m.SystemMessage })),
)
const Overlay = lazy(() =>
  import('@/features/overlays/Overlay').then((m) => ({ default: m.Overlay })),
)
const AdminUsers = lazy(() =>
  import('@/features/admin/Users').then((m) => ({ default: m.Users })),
)
const AdminChannels = lazy(() =>
  import('@/features/admin/Channels').then((m) => ({ default: m.Channels })),
)
const AdminAudit = lazy(() =>
  import('@/features/admin/Audit').then((m) => ({ default: m.Audit })),
)
const AdminMessageBot = lazy(() =>
  import('@/features/admin/MessageBot').then((m) => ({ default: m.MessageBot })),
)
const AdminDrops = lazy(() =>
  import('@/features/admin/Drops').then((m) => ({ default: m.Drops })),
)
const AdminTrolls = lazy(() =>
  import('@/features/admin/Trolls').then((m) => ({ default: m.Trolls })),
)
const AdminBalance = lazy(() =>
  import('@/features/admin/Balance').then((m) => ({ default: m.Balance })),
)
const AdminCheaters = lazy(() =>
  import('@/features/admin/Cheaters').then((m) => ({ default: m.Cheaters })),
)
// Statistics pulls in Recharts (~heavy) — lazy-load so it stays out of the main bundle.
const Statistics = lazy(() =>
  import('@/features/statistics/Statistics').then((m) => ({ default: m.Statistics })),
)
// Embark renders a dither-kit sparkline — lazy-load to keep it out of the main bundle.
const Embark = lazy(() =>
  import('@/features/embark/Embark').then((m) => ({ default: m.Embark })),
)
// TTK renders a Recharts bar chart — lazy-load to keep it out of the main bundle.
const Ttk = lazy(() =>
  import('@/features/ttk/Ttk').then((m) => ({ default: m.Ttk })),
)
const BotMetrics = lazy(() =>
  import('@/features/botmetrics/BotMetrics').then((m) => ({ default: m.BotMetrics })),
)
// Admin Overview/Health pull in Recharts — lazy-load to keep it out of the main bundle.
const AdminOverview = lazy(() =>
  import('@/features/admin/Overview').then((m) => ({ default: m.Overview })),
)
const AdminHealth = lazy(() =>
  import('@/features/admin/Health').then((m) => ({ default: m.Health })),
)
const AdminProbes = lazy(() =>
  import('@/features/admin/Probes').then((m) => ({ default: m.Probes })),
)

export default function App() {
  return (
    <BrowserRouter>
      <RouteMeta />
      <Suspense
        fallback={
          <div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}>
            <Spinner />
          </div>
        }
      >
      <Routes>
        {/* Internal analyst dashboard (own 403 access handling) */}
        <Route path="/statistics" element={<Statistics />} />
        {/* Internal bot metrics dashboard (own 401 access handling) */}
        <Route path="/botmetrics" element={<BotMetrics />} />

        {/* OBS overlay (transparent, no chrome). Legacy /overlays/*.html stays on backend. */}
        {/* No fallback: a spinner would show up on stream. */}
        <Route path="/overlay/:theme" element={<Suspense fallback={null}><Overlay /></Suspense>} />

        {/* Standalone full-page message screens */}
        <Route path="/banned" element={<Banned />} />
        <Route path="/system-message" element={<SystemMessage />} />

        {/* Public / marketing pages share the AppLayout shell */}
        <Route element={<AppLayout />}>
          <Route path="/" element={<Landing />} />
          <Route path="/embark" element={<Embark />} />
          <Route path="/leaderboard" element={<Leaderboard />} />
          <Route path="/cheaters" element={<Cheaters />} />
          <Route path="/ttk" element={<Ttk />} />
          <Route path="/docs" element={<Docs />} />
          <Route path="/developer" element={<Developer />} />
          <Route path="/legal" element={<Legal />} />
          <Route path="/twitch-drops" element={<TwitchDrops />} />
          <Route path="/drops" element={<Navigate to="/twitch-drops" replace />} />
        </Route>

        {/* Auth-gated pages that still use the public shell */}
        <Route
          element={
            <ProtectedRoute>
              <AppLayout />
            </ProtectedRoute>
          }
        >
          <Route path="/subscribe" element={<Subscribe />} />
        </Route>

        {/* Authenticated dashboard */}
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <DashboardLayout />
            </ProtectedRoute>
          }
        >
          <Route index element={<Overview />} />
          <Route path="commands" element={<Commands />} />
          <Route path="predictions" element={<Predictions />} />
          <Route path="giveaways" element={<Giveaways />} />
          <Route path="rank-tracker" element={<RankTracker />} />
          <Route path="overlays" element={<Overlays />} />
          <Route path="settings" element={<Settings />} />
          <Route path="subscription" element={<CustomBot />} />
        </Route>

        {/* Admin */}
        <Route
          path="/admin"
          element={
            <ProtectedRoute requireStaff>
              <AdminLayout />
            </ProtectedRoute>
          }
        >
          {/* Staff only get Trolls; everything else bounces them there. */}
          <Route path="trolls" element={<AdminTrolls />} />
          <Route
            element={
              <ProtectedRoute requireAdmin fallback="/admin/trolls">
                <Outlet />
              </ProtectedRoute>
            }
          >
            <Route index element={<AdminOverview />} />
            <Route path="health" element={<AdminHealth />} />
            <Route path="channels" element={<AdminChannels />} />
            <Route path="users" element={<AdminUsers />} />
            <Route path="cheaters" element={<AdminCheaters />} />
            <Route path="message" element={<AdminMessageBot />} />
            <Route path="drops" element={<AdminDrops />} />
            <Route path="probes" element={<AdminProbes />} />
            <Route path="balance" element={<AdminBalance />} />
            <Route path="audit" element={<AdminAudit />} />
          </Route>
        </Route>

        <Route path="*" element={<NotFound />} />
      </Routes>
      </Suspense>
    </BrowserRouter>
  )
}
