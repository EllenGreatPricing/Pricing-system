import { StrictMode, Suspense, lazy, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, Outlet, RouterProvider, useMatches, useParams, useRouteError } from 'react-router';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError, isStale, onSessionChange, useSessionKind } from './lib/api';
import { useMe, type ClientMe, type Scope } from './lib/scope';
import { BandSlotProvider, Loading, PageBand, ToastProvider } from './components/ui';
import { BrandMark } from './components/Brand';
import { ConfirmProvider } from './components/Confirm';
import { loginPath, supportText, useAppConfig } from './lib/config';
import { setSectionTitle } from './lib/title';
import { UnsavedGuard } from './lib/unsaved';
import '@fontsource-variable/hanken-grotesk';
import '@fontsource-variable/newsreader/opsz.css';
import '@fontsource-variable/newsreader/opsz-italic.css';
import './styles.css';

import { ClientLogin, StaffLogin } from './pages/public/Login';
import { BusinessWorkspace, useWorkspace } from './pages/staff/BusinessWorkspace';

// Each area loads when it is first opened, so an owner on a phone never downloads the staff console.
const ResetPassword = lazy(() => import('./pages/public/ResetPassword').then((m) => ({ default: m.ResetPassword })));
const Onboarding = lazy(() => import('./pages/public/Onboarding').then((m) => ({ default: m.Onboarding })));
const StaffLayout = lazy(() => import('./pages/staff/StaffLayout').then((m) => ({ default: m.StaffLayout })));
const Businesses = lazy(() => import('./pages/staff/Businesses').then((m) => ({ default: m.Businesses })));
const Overview = lazy(() => import('./pages/staff/Overview').then((m) => ({ default: m.Overview })));
const OnboardingReview = lazy(() => import('./pages/staff/OnboardingReview').then((m) => ({ default: m.OnboardingReview })));
const StaffReports = lazy(() => import('./pages/staff/StaffReports').then((m) => ({ default: m.StaffReports })));
const RolesPage = lazy(() => import('./pages/staff/RolesPage').then((m) => ({ default: m.RolesPage })));
const Team = lazy(() => import('./pages/staff/Team').then((m) => ({ default: m.Team })));
const AuditPage = lazy(() => import('./pages/staff/AuditPage').then((m) => ({ default: m.AuditPage })));
const Requests = lazy(() => import('./pages/staff/Requests').then((m) => ({ default: m.Requests })));
const RequestDetail = lazy(() => import('./pages/staff/Requests').then((m) => ({ default: m.RequestDetail })));
const SettingsPage = lazy(() => import('./pages/staff/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const Pay = lazy(() => import('./pages/public/Pay').then((m) => ({ default: m.Pay })));
const Notifications = lazy(() => import('./pages/staff/Notifications').then((m) => ({ default: m.Notifications })));
const PortalLayout = lazy(() => import('./pages/portal/PortalLayout').then((m) => ({ default: m.PortalLayout })));
const PortalHome = lazy(() => import('./pages/portal/PortalHome').then((m) => ({ default: m.PortalHome })));
const PortalReports = lazy(() => import('./pages/portal/PortalReports').then((m) => ({ default: m.PortalReports })));
const PortalReportView = lazy(() => import('./pages/portal/PortalReportView').then((m) => ({ default: m.PortalReportView })));
const PortalDocuments = lazy(() => import('./pages/portal/PortalDocuments').then((m) => ({ default: m.PortalDocuments })));
const PortalSales = lazy(() => import('./pages/portal/PortalSales').then((m) => ({ default: m.PortalSales })));
const IngredientDetailView = lazy(() => import('./features/costing/IngredientDetailView').then((m) => ({ default: m.IngredientDetailView })));
const IngredientsView = lazy(() => import('./features/costing/IngredientsView').then((m) => ({ default: m.IngredientsView })));
const RecipesView = lazy(() => import('./features/costing/RecipesView').then((m) => ({ default: m.RecipesView })));
const RecipeCosting = lazy(() => import('./features/costing/RecipeCosting').then((m) => ({ default: m.RecipeCosting })));
const RecipeDetailView = lazy(() => import('./features/costing/RecipeDetailView').then((m) => ({ default: m.RecipeDetailView })));
const OverheadView = lazy(() => import('./features/costing/OverheadView').then((m) => ({ default: m.OverheadView })));
const SalesView = lazy(() => import('./features/costing/SalesView').then((m) => ({ default: m.SalesView })));
const AnalysisView = lazy(() => import('./features/costing/AnalysisView').then((m) => ({ default: m.AnalysisView })));

const queryClient: QueryClient = new QueryClient({
  // A save refused because someone else changed the record: load the latest version
  // everywhere, so the next save carries the right row version instead of failing again.
  mutationCache: new MutationCache({
    onError: (err) => {
      if (isStale(err)) void queryClient.invalidateQueries();
    },
  }),
  defaultOptions: {
    queries: {
      // Retry dropped connections and server errors; a 4xx answer is final.
      retry: (n, err) => !(err instanceof ApiError && err.status !== 0 && err.status < 500) && n < 2,
      refetchOnWindowFocus: false,
    },
  },
});
// Nothing cached for one account is ever shown to the next one signed in on this browser.
onSessionChange(() => queryClient.clear());

function RouteError() {
  const err = useRouteError();
  const config = useAppConfig();
  console.error(err);
  useEffect(() => setSectionTitle('Something went wrong'), []);
  return (
    <div className="public-wrap stack">
      <h1>This screen couldn’t be shown</h1>
      <p className="muted">Something unexpected happened while displaying this page. Your data has not been changed. Reload the page, and if it happens again, tell {supportText(config.data)} what you were doing.</p>
      <div className="row">
        <button className="btn" onClick={() => window.location.reload()}>Reload page</button>
        <a className="btn secondary" href="/">Go to start</a>
      </div>
    </div>
  );
}

/** Slim branded bar for pages used before an account exists. */
function PublicFrame({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="public-top">
        <span className="brand"><BrandMark /><span className="brand-text"><span className="brand-name">Ellen Great</span><span className="brand-product">Client onboarding</span></span></span>
      </header>
      {children}
    </>
  );
}

/** U5: names the browser tab after the deepest route that gives a title. Loads the system settings (time zone) too. */
function Root() {
  const matches = useMatches();
  useAppConfig();
  const title = [...matches].reverse().map((m) => (m.handle as { title?: string } | undefined)?.title).find(Boolean) ?? null;
  useEffect(() => setSectionTitle(title), [title]);
  return (
    <>
      <UnsavedGuard />
      <Outlet />
    </>
  );
}

function Home() {
  const kind = useSessionKind();
  const config = useAppConfig();
  if (kind) return <Navigate to={kind === 'staff' ? '/staff' : '/portal'} replace />;
  if (!config.data && !config.error) return <div className="main"><Loading /></div>;
  // The staff address opens on the staff sign-in; every other address on the business one.
  return <Navigate to={loginPath(config.data?.area === 'staff' ? 'staff' : 'client')} replace />;
}

/**
 * Keeps each side on its own address. When staff and clients have separate addresses, a page
 * for the other side is not offered here: the visitor is sent to this address's own sign-in.
 * The API refuses the other side's requests at this address too; this only keeps the screens tidy.
 */
function OnlyFor({ side, children }: { side: 'staff' | 'client'; children: React.ReactNode }) {
  const config = useAppConfig();
  if (!config.data && !config.error) return <div className="main"><Loading /></div>;
  const area = config.data?.area ?? 'both';
  if (area !== 'both' && area !== side) return <Navigate to={loginPath(area)} replace />;
  return <>{children}</>;
}

/** Mounts a costing view inside the staff business workspace. */
function Staff({ view }: { view: (scope: Scope, params: Record<string, string | undefined>) => React.ReactNode }) {
  const { scope } = useWorkspace();
  const params = useParams();
  return <>{view(scope, params)}</>;
}

/** Mounts a costing view in the client portal, scoped to the client's own business. */
function Client({ view, title, sub }: { view: (scope: Scope, params: Record<string, string | undefined>) => React.ReactNode; title?: string; sub?: string }) {
  const me = useMe<ClientMe>();
  const params = useParams();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  if (!me.data) return <Loading />;
  const page = view({ kind: 'client', canEdit: me.data.canEdit, rights: me.data.rights }, params);
  if (!title) return <>{page}</>;
  return (
    <div className="stack">
      <PageBand title={title} sub={sub} slotRef={setSlot} />
      <BandSlotProvider value={slot}>{page}</BandSlotProvider>
    </div>
  );
}

const t = (title: string) => ({ title });
const router = createBrowserRouter([{ element: <Root />, errorElement: <RouteError />, children: [
  { path: '/', element: <Home /> },
  { path: '/login', element: <OnlyFor side="client"><ClientLogin /></OnlyFor>, handle: t('Sign in') },
  { path: '/staff/login', element: <OnlyFor side="staff"><StaffLogin /></OnlyFor>, handle: t('Staff sign in') },
  { path: '/reset-password', element: <ResetPassword />, handle: t('Set your password') },
  // Each business gets its own link, <address>/onboard/<token>. The older /onboarding?token= links still open.
  ...['/onboard', '/onboard/:token', '/onboarding'].map((path) => (
    { path, element: <OnlyFor side="client"><PublicFrame><Onboarding /></PublicFrame></OnlyFor>, handle: t('Onboarding') }
  )),
  // Task B: the private link a client pays an approved food costing request through.
  { path: '/pay/:token', element: <OnlyFor side="client"><Pay /></OnlyFor>, handle: t('Payment') },
  {
    path: '/staff',
    element: <OnlyFor side="staff"><StaffLayout /></OnlyFor>,
    children: [
      { index: true, element: <Businesses />, handle: t('Businesses') },
      { path: 'requests', element: <Requests />, handle: t('Requests') },
      { path: 'requests/:requestId', element: <RequestDetail />, handle: t('Request') },
      { path: 'settings', element: <SettingsPage />, handle: t('Settings') },
      { path: 'team', element: <Team />, handle: t('Team') },
      { path: 'roles', element: <RolesPage />, handle: t('User access and permissions') },
      { path: 'audit', element: <AuditPage />, handle: t('Activity log') },
      { path: 'notifications', element: <Notifications />, handle: t('Notifications') },
      {
        path: 'businesses/:businessId',
        element: <BusinessWorkspace />,
        children: [
          { index: true, element: <Overview />, handle: t('Overview') },
          { path: 'onboarding', element: <OnboardingReview />, handle: t('Onboarding') },
          { path: 'ingredients', element: <Staff view={(s) => <IngredientsView scope={s} />} />, handle: t('Ingredients') },
          { path: 'ingredients/:ingredientId', element: <Staff view={(s, p) => <IngredientDetailView scope={s} ingredientId={p.ingredientId!} />} />, handle: t('Ingredient') },
          { path: 'recipes', element: <Staff view={(s) => <RecipesView scope={s} />} />, handle: t('Recipes & pricing') },
          { path: 'recipes/new', element: <Staff view={(s) => <RecipeCosting scope={s} recipeId={null} />} />, handle: t('New recipe') },
          { path: 'recipes/:recipeId/costing', element: <Staff view={(s, p) => <RecipeCosting key={p.recipeId} scope={s} recipeId={p.recipeId!} />} />, handle: t('Recipe costing') },
          { path: 'recipes/:recipeId', element: <Staff view={(s, p) => <RecipeDetailView scope={s} recipeId={p.recipeId!} />} />, handle: t('Recipe') },
          { path: 'overhead', element: <Staff view={(s) => <OverheadView scope={s} />} />, handle: t('Overhead') },
          { path: 'sales', element: <Staff view={(s) => <SalesView scope={s} />} />, handle: t('Sales') },
          { path: 'analysis', element: <Staff view={(s) => <AnalysisView scope={s} />} />, handle: t('Analysis') },
          { path: 'reports', element: <StaffReports />, handle: t('Reports') },
        ],
      },
    ],
  },
  {
    path: '/portal',
    element: <OnlyFor side="client"><PortalLayout /></OnlyFor>,
    children: [
      { index: true, element: <PortalHome />, handle: t('Home') },
      { path: 'ingredients', element: <Client title="Ingredients" sub="What you buy and what each unit costs. Update prices from your latest purchases." view={(s) => <IngredientsView scope={s} />} />, handle: t('Ingredients') },
      { path: 'ingredients/:ingredientId', element: <Client view={(s, p) => <IngredientDetailView scope={s} ingredientId={p.ingredientId!} />} />, handle: t('Ingredient') },
      { path: 'recipes', element: <Client title="Dishes and prices" sub="What each dish costs and what it should sell for." view={(s) => <RecipesView scope={s} />} />, handle: t('Dishes and prices') },
      { path: 'recipes/:recipeId/costing', element: <Client view={(s, p) => <RecipeCosting key={p.recipeId} scope={s} recipeId={p.recipeId!} />} />, handle: t('Dish costing') },
      { path: 'recipes/:recipeId', element: <Client view={(s, p) => <RecipeDetailView scope={s} recipeId={p.recipeId!} />} />, handle: t('Dish') },
      { path: 'sales', element: <PortalSales />, handle: t('Sales') },
      { path: 'documents', element: <PortalDocuments />, handle: t('Documents') },
      { path: 'reports', element: <PortalReports />, handle: t('Reports') },
      { path: 'reports/:reportId', element: <PortalReportView />, handle: t('Report') },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
] }]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <ConfirmProvider>
          <Suspense fallback={<div className="main"><Loading /></div>}>
            <RouterProvider router={router} />
          </Suspense>
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
