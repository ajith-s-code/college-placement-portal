import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, getHomePathForRole, useAuth, type UserRole } from './auth/AuthContext';
import { LoadingBoard } from './components/FeedbackStates';
import { OfficerManageNav } from './components/OfficerManageNav';
import { ActivateAccountPage } from './pages/ActivateAccountPage';
import { AdminAuditLogPage } from './pages/AdminAuditLogPage';
import { AdminDepartmentsPage } from './pages/AdminDepartmentsPage';
import {
  AdminCompaniesPage,
  AdminDeletedPlacementPage,
  AdminDriveDetailPage,
  AdminDrivesPage,
  AdminPrepPage,
  AdminResultsPage,
} from './pages/AdminPlacementPages';
import { AdminStaffPage } from './pages/AdminStaffPage';
import { AdminStudentsPage } from './pages/AdminStudentsPage';
import { ChangePasswordPage } from './pages/ChangePasswordPage';
import { ConfirmEmailChangePage } from './pages/ConfirmEmailChangePage';
import { CoordinatorDashboardPage } from './pages/CoordinatorDashboardPage';
import { CoordinatorDriveDetailPage } from './pages/CoordinatorDriveDetailPage';
import { CoordinatorStudentsPage } from './pages/CoordinatorStudentsPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { LoginPage } from './pages/LoginPage';
import { MfaSetupPage } from './pages/MfaSetupPage';
import { MfaVerifyPage } from './pages/MfaVerifyPage';
import { OfficerCompaniesPage } from './pages/OfficerCompaniesPage';
import { OfficerDeletedItemsPage } from './pages/OfficerDeletedItemsPage';
import { OfficerDriveDetailPage } from './pages/OfficerDriveDetailPage';
import { OfficerDrivesPage } from './pages/OfficerDrivesPage';
import { OfficerPrepPage } from './pages/OfficerPrepPage';
import { OfficerResultsPage } from './pages/OfficerResultsPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { StudentDriveDetailPage } from './pages/StudentDriveDetailPage';
import { StudentHomePage } from './pages/StudentHomePage';
import { StudentNotificationsPage } from './pages/StudentNotificationsPage';
import { StudentPrepPage } from './pages/StudentPrepPage';
import { StudentProfilePage } from './pages/StudentProfilePage';

function ProtectedRoute({
  allowedRoles,
  allowPasswordChangePending = false,
  allowMfaPending = false,
  children,
}: {
  allowedRoles?: UserRole[];
  allowPasswordChangePending?: boolean;
  allowMfaPending?: boolean;
  children: ReactNode;
}) {
  const { user, loading, mfaRequired, mfaEnrolled } = useAuth();

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-12">
        <LoadingBoard label="Checking your session…" />
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (mfaRequired && !allowMfaPending) {
    return <Navigate to={mfaEnrolled ? '/mfa-verify' : '/mfa-setup'} replace />;
  }
  if (user.mustChangePassword && !allowPasswordChangePending) {
    return <Navigate to="/change-password" replace />;
  }
  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return <Navigate to={getHomePathForRole(user.role)} replace />;
  }
  return <>{children}</>;
}

function AppRoutes() {
  const { user, loading, mfaRequired, mfaEnrolled } = useAuth();

  return (
    <Routes>
      <Route
        path="/login"
        element={
          !loading && user ? (
            <Navigate
              to={
                mfaRequired
                  ? mfaEnrolled
                    ? '/mfa-verify'
                    : '/mfa-setup'
                  : user.mustChangePassword
                    ? '/change-password'
                    : getHomePathForRole(user.role)
              }
              replace
            />
          ) : (
            <LoginPage />
          )
        }
      />
      <Route
        path="/mfa-setup"
        element={
          <ProtectedRoute allowMfaPending allowPasswordChangePending>
            <MfaSetupPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/mfa-verify"
        element={
          <ProtectedRoute allowMfaPending allowPasswordChangePending>
            <MfaVerifyPage />
          </ProtectedRoute>
        }
      />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/activate" element={<ActivateAccountPage />} />
      <Route path="/confirm-email-change" element={<ConfirmEmailChangePage />} />
      <Route
        path="/change-password"
        element={
          <ProtectedRoute allowPasswordChangePending>
            <ChangePasswordPage />
          </ProtectedRoute>
        }
      />

      {/* Student workspace */}
      <Route
        path="/"
        element={
          <ProtectedRoute allowedRoles={['student']}>
            <StudentHomePage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/drives/:driveId"
        element={
          <ProtectedRoute allowedRoles={['student']}>
            <StudentDriveDetailPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/prep"
        element={
          <ProtectedRoute allowedRoles={['student']}>
            <StudentPrepPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/notifications"
        element={
          <ProtectedRoute allowedRoles={['student']}>
            <StudentNotificationsPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/profile"
        element={
          <ProtectedRoute allowedRoles={['student']}>
            <StudentProfilePage />
          </ProtectedRoute>
        }
      />

      {/* Placement Officer workspace */}
      <Route
        path="/officer"
        element={
          <ProtectedRoute allowedRoles={['admin']}>
            <OfficerDrivesPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/officer/drives/:driveId"
        element={
          <ProtectedRoute allowedRoles={['admin']}>
            <OfficerDriveDetailPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/officer/companies"
        element={
          <ProtectedRoute allowedRoles={['admin']}>
            <OfficerCompaniesPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/officer/students"
        element={
          <ProtectedRoute allowedRoles={['admin']}>
            <AdminStudentsPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/officer/manage/courses"
        element={
          <ProtectedRoute allowedRoles={['admin']}>
            <AdminDepartmentsPage subNav={<OfficerManageNav />} />
          </ProtectedRoute>
        }
      />
      <Route
        path="/officer/manage/staff"
        element={
          <ProtectedRoute allowedRoles={['admin']}>
            <AdminStaffPage subNav={<OfficerManageNav />} />
          </ProtectedRoute>
        }
      />
      <Route
        path="/officer/manage/activity"
        element={
          <ProtectedRoute allowedRoles={['admin']}>
            <AdminAuditLogPage subNav={<OfficerManageNav />} />
          </ProtectedRoute>
        }
      />
      <Route
        path="/officer/results"
        element={
          <ProtectedRoute allowedRoles={['admin']}>
            <OfficerResultsPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/officer/prep"
        element={
          <ProtectedRoute allowedRoles={['admin']}>
            <OfficerPrepPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/officer/deleted"
        element={
          <ProtectedRoute allowedRoles={['admin']}>
            <OfficerDeletedItemsPage />
          </ProtectedRoute>
        }
      />
      {/* Coordinator workspace (read-only, own course only) */}
      <Route
        path="/coordinator"
        element={
          <ProtectedRoute allowedRoles={['coordinator']}>
            <CoordinatorDashboardPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/coordinator/drives/:driveId"
        element={
          <ProtectedRoute allowedRoles={['coordinator']}>
            <CoordinatorDriveDetailPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/coordinator/students"
        element={
          <ProtectedRoute allowedRoles={['coordinator']}>
            <CoordinatorStudentsPage />
          </ProtectedRoute>
        }
      />

      {/* Super Admin workspace */}
      <Route
        path="/admin"
        element={
          <ProtectedRoute allowedRoles={['super_admin']}>
            <AdminDepartmentsPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/staff"
        element={
          <ProtectedRoute allowedRoles={['super_admin']}>
            <AdminStaffPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/students"
        element={
          <ProtectedRoute allowedRoles={['super_admin']}>
            <AdminStudentsPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/placement"
        element={
          <ProtectedRoute allowedRoles={['super_admin']}>
            <AdminDrivesPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/placement/drives/:driveId"
        element={
          <ProtectedRoute allowedRoles={['super_admin']}>
            <AdminDriveDetailPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/placement/companies"
        element={
          <ProtectedRoute allowedRoles={['super_admin']}>
            <AdminCompaniesPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/placement/results"
        element={
          <ProtectedRoute allowedRoles={['super_admin']}>
            <AdminResultsPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/placement/prep"
        element={
          <ProtectedRoute allowedRoles={['super_admin']}>
            <AdminPrepPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/placement/deleted"
        element={
          <ProtectedRoute allowedRoles={['super_admin']}>
            <AdminDeletedPlacementPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/activity"
        element={
          <ProtectedRoute allowedRoles={['super_admin']}>
            <AdminAuditLogPage />
          </ProtectedRoute>
        }
      />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}
