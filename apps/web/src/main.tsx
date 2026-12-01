import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, RouterProvider, useParams, useRouteError } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError, useSessionKind } from './lib/api';
import { useMe, type ClientMe, type Scope } from './lib/scope';
import { Loading, ToastProvider } from './components/ui';
import { BrandMark } from './components/Brand';
import '@fontsource-variable/inter';
import './styles.css';

import { Login } from './pages/public/Login';
import { ResetPassword } from './pages/public/ResetPassword';
import { Onboarding } from './pages/public/Onboarding';
import { StaffLayout } from './pages/staff/StaffLayout';
import { Businesses } from './pages/staff/Businesses';
import { BusinessWorkspace, useWorkspace } from './pages/staff/BusinessWorkspace';
import { Overview } from './pages/staff/Overview';
import { OnboardingReview } from './pages/staff/OnboardingReview';
import { StaffReports } from './pages/staff/StaffReports';
import { Team } from './pages/staff/Team';
import { AuditPage } from './pages/staff/AuditPage';
import { PortalLayout } from './pages/portal/PortalLayout';
import { PortalHome } from './pages/portal/PortalHome';
import { PortalReports } from './pages/portal/PortalReports';
import { PortalReportView } from './pages/portal/PortalReportView';
import { PortalSales } from './pages/portal/PortalSales';
import { IngredientsView } from './features/costing/IngredientsView';
import { RecipesView } from './features/costing/RecipesView';
import { RecipeDetailView } from './features/costing/RecipeDetailView';
import { OverheadView } from './features/costing/OverheadView';
import { SalesView } from './features/costing/SalesView';
import { AnalysisView } from './features/costing/AnalysisView';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 2,
      refetchOnWindowFocus: false,
    },
  },
});

function RouteError() {
  const err = useRouteError();
  console.error(err);
  return (
    <div className="public-wrap stack">
      <h1>This screen couldn’t be shown</h1>
      <p className="muted">Something unexpected happened while displaying this page. Your data has not been changed. Reload the page, and if it happens again, tell the PrimeHive team what you were doing.</p>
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
        <span className="brand"><BrandMark /><span className="brand-name">Ellen Great</span><span className="brand-product">Client onboarding</span></span>
      </header>
      {children}
    </>
  );
}

function Home() {
  const kind = useSessionKind();
  return <Navigate to={kind === 'staff' ? '/staff' : kind === 'client' ? '/portal' : '/login'} replace />;
}

/** Mounts a costing view inside the staff business workspace. */
function Staff({ view }: { view: (scope: Scope, params: Record<string, string | undefined>) => React.ReactNode }) {
  const { scope } = useWorkspace();
  const params = useParams();
  return <>{view(scope, params)}</>;
}

/** Mounts a costing view in the client portal, scoped to the client's own business. */
function Client({ view }: { view: (scope: Scope, params: Record<string, string | undefined>) => React.ReactNode }) {
  const me = useMe<ClientMe>();
  const params = useParams();
  if (!me.data) return <Loading />;
  return <>{view({ kind: 'client', canEdit: me.data.canEdit }, params)}</>;
}

const router = createBrowserRouter([{ errorElement: <RouteError />, children: [
  { path: '/', element: <Home /> },
  { path: '/login', element: <Login /> },
  { path: '/reset-password', element: <ResetPassword /> },
  { path: '/onboarding', element: <PublicFrame><Onboarding /></PublicFrame> },
  {
    path: '/staff',
    element: <StaffLayout />,
    children: [
      { index: true, element: <Businesses /> },
      { path: 'team', element: <Team /> },
      { path: 'audit', element: <AuditPage /> },
      {
        path: 'businesses/:businessId',
        element: <BusinessWorkspace />,
        children: [
          { index: true, element: <Overview /> },
          { path: 'onboarding', element: <OnboardingReview /> },
          { path: 'ingredients', element: <Staff view={(s) => <IngredientsView scope={s} />} /> },
          { path: 'recipes', element: <Staff view={(s) => <RecipesView scope={s} />} /> },
          { path: 'recipes/:recipeId', element: <Staff view={(s, p) => <RecipeDetailView scope={s} recipeId={p.recipeId!} />} /> },
          { path: 'overhead', element: <Staff view={(s) => <OverheadView scope={s} />} /> },
          { path: 'sales', element: <Staff view={(s) => <SalesView scope={s} />} /> },
          { path: 'analysis', element: <Staff view={(s) => <AnalysisView scope={s} />} /> },
          { path: 'reports', element: <StaffReports /> },
        ],
      },
    ],
  },
  {
    path: '/portal',
    element: <PortalLayout />,
    children: [
      { index: true, element: <PortalHome /> },
      { path: 'ingredients', element: <Client view={(s) => <IngredientsView scope={s} />} /> },
      { path: 'recipes', element: <Client view={(s) => <RecipesView scope={s} />} /> },
      { path: 'recipes/:recipeId', element: <Client view={(s, p) => <RecipeDetailView scope={s} recipeId={p.recipeId!} />} /> },
      { path: 'sales', element: <PortalSales /> },
      { path: 'reports', element: <PortalReports /> },
      { path: 'reports/:reportId', element: <PortalReportView /> },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
] }]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
