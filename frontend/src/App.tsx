import { lazy, Suspense } from 'react'
import { Routes, Route } from 'react-router-dom'
import ErrorBoundary from './components/ErrorBoundary'
import { ToastViewport } from './components/Toast'
import AppShell from './components/shell/AppShell'
import useDocumentTheme from './hooks/useDocumentTheme'
import RouteLoadingFallback from './components/shell/RouteLoadingFallback'

// Landing-page routes stay eager so first paint is fast.
import AppsPage from './pages/AppsPage'
import SignInPage from './pages/SignInPage'
import SignUpPage from './pages/SignUpPage'
import Callback from './auth/Callback'
import ProtectedRoute from './auth/ProtectedRoute'

// All other routes are lazy-loaded so their JS is only downloaded when
// the user actually navigates to them.
const AppDetailPage = lazy(() => import('./pages/AppDetailPage'))
const NewAppWizard = lazy(() => import('./pages/NewAppWizard'))
const PipelinesPage = lazy(() => import('./pages/PipelinesPage'))
const PipelineEditorPage = lazy(() => import('./pages/PipelineEditorPage'))
const RunPage = lazy(() => import('./pages/RunPage'))
const DeploymentPage = lazy(() => import('./pages/DeploymentPage'))
const DockerPage = lazy(() => import('./pages/DockerPage'))
const ComposePage = lazy(() => import('./pages/ComposePage'))
const KubernetesPage = lazy(() => import('./pages/KubernetesPage'))
const CloudPage = lazy(() => import('./pages/CloudPage'))
const EnvironmentsPage = lazy(() => import('./pages/EnvironmentsPage'))
const HostsPage = lazy(() => import('./pages/HostsPage'))
const SettingsPage = lazy(() => import('./pages/SettingsPage'))
const RegistryPage = lazy(() => import('./pages/RegistryPage'))
const SchedulesPage = lazy(() => import('./pages/SchedulesPage'))
const NotificationTargetsPage = lazy(() => import('./pages/NotificationTargetsPage'))
const TemplatesGalleryPage = lazy(() => import('./pages/TemplatesGalleryPage'))
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage'))
const AuditLogPage = lazy(() => import('./pages/AuditLogPage'))
const OverviewPage = lazy(() => import('./pages/OverviewPage'))
const RunsPage = lazy(() => import('./pages/RunsPage'))
const GuidePage = lazy(() => import('./pages/GuidePage'))
const ServicesPage = lazy(() => import('./pages/ServicesPage'))
const SyncedAppPage = lazy(() => import('./pages/SyncedAppPage'))
const SyncedPipelinePage = lazy(() => import('./pages/SyncedPipelinePage'))

// Redesign P1 (docs/plans/2026-07-cosmic-frontend-redesign.md §8): the
// AppShell (instrument rail + top strip) wraps every protected route.
// Sign-in / sign-up / callback are the "airlock" family and stay outside
// the shell. Pages are still placeholder stubs until P2–P5.
export default function App() {
  const theme = useDocumentTheme()
  return (
    <ErrorBoundary>
      <ToastViewport />
      <Routes>
        <Route path="/signin" element={<SignInPage />} />
        <Route path="/signup" element={<SignUpPage />} />
        <Route path="/callback" element={<Callback />} />
        <Route
          path="/*"
          element={
            <ProtectedRoute>
              <AppShell theme={theme}>
                <Suspense fallback={<RouteLoadingFallback />}>
                  <Routes>
                    <Route path="/pipelines/:id/edit" element={<PipelineEditorPage />} />
                    <Route path="/pipelines/:id/runs/:runId" element={<RunPage />} />
                    <Route path="/apps/:appId/deployments/:pipelineId/:runId" element={<DeploymentPage />} />
                    <Route path="/apps/new" element={<NewAppWizard />} />
                    <Route path="/" element={<OverviewPage />} />
                    <Route path="/overview" element={<OverviewPage />} />
                    <Route path="/runs" element={<RunsPage />} />
                    <Route path="/docs" element={<GuidePage />} />
                    <Route path="/apps" element={<AppsPage />} />
                    <Route path="/apps/synced/:catalogId" element={<SyncedAppPage />} />
                    <Route path="/pipelines/synced/:catalogId" element={<SyncedPipelinePage />} />
                    <Route path="/services" element={<ServicesPage />} />
                    <Route path="/apps/:id" element={<AppDetailPage />} />
                    <Route path="/pipelines" element={<PipelinesPage />} />
                    <Route path="/docker" element={<DockerPage />} />
                    <Route path="/docker/compose" element={<ComposePage />} />
                    <Route path="/kubernetes" element={<KubernetesPage />} />
                    <Route path="/cloud" element={<CloudPage />} />
                    <Route path="/environments" element={<EnvironmentsPage />} />
                    <Route path="/hosts" element={<HostsPage />} />
                    <Route path="/settings" element={<SettingsPage />} />
                    <Route path="/registry" element={<RegistryPage />} />
                    <Route path="/admin/schedules" element={<SchedulesPage />} />
                    <Route path="/admin/notifications" element={<NotificationTargetsPage />} />
                    <Route path="/admin/templates" element={<TemplatesGalleryPage />} />
                    <Route path="/analytics" element={<AnalyticsPage />} />
                    <Route path="/admin/audit" element={<AuditLogPage />} />
                  </Routes>
                </Suspense>
              </AppShell>
            </ProtectedRoute>
          }
        />
      </Routes>
    </ErrorBoundary>
  )
}
