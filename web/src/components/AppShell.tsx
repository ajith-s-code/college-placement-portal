import {
  Bell,
  BookOpen,
  Briefcase,
  Building2,
  ClipboardCheck,
  Compass,
  History,
  LogOut,
  Settings2,
  User,
  Users,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth, type UserRole } from '../auth/AuthContext';

interface NavItem {
  to: string;
  label: string;
  icon: typeof Compass;
  end?: boolean;
}

const STUDENT_NAV: NavItem[] = [
  { to: '/', label: 'Board', icon: Compass, end: true },
  { to: '/prep', label: 'Prep', icon: BookOpen },
  { to: '/notifications', label: 'Alerts', icon: Bell },
  { to: '/profile', label: 'Profile', icon: User },
];

const OFFICER_NAV: NavItem[] = [
  { to: '/officer', label: 'Drives', icon: Briefcase, end: true },
  { to: '/officer/companies', label: 'Companies', icon: Building2 },
  { to: '/officer/students', label: 'Students', icon: Users },
  { to: '/officer/results', label: 'Results', icon: ClipboardCheck },
  { to: '/officer/prep', label: 'Prep', icon: BookOpen },
  { to: '/officer/manage/courses', label: 'Manage', icon: Settings2 },
];

const COORDINATOR_NAV: NavItem[] = [
  { to: '/coordinator', label: 'Drives', icon: Briefcase, end: true },
  { to: '/coordinator/students', label: 'Students', icon: Users },
];

const ADMIN_NAV: NavItem[] = [
  { to: '/admin', label: 'Departments', icon: Building2, end: true },
  { to: '/admin/staff', label: 'Staff', icon: Users },
  { to: '/admin/students', label: 'Students', icon: User },
  { to: '/admin/placement', label: 'Placement', icon: Briefcase },
  { to: '/admin/activity', label: 'Activity log', icon: History },
];

const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  admin: 'Placement Officer',
  coordinator: 'Staff Coordinator',
  student: 'Student',
};

export function AppShell({ children }: { children: ReactNode }) {
  const { user, config, logout } = useAuth();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const navItems =
    user?.role === 'student'
      ? STUDENT_NAV
      : user?.role === 'admin'
        ? OFFICER_NAV
        : user?.role === 'coordinator'
          ? COORDINATOR_NAV
          : user?.role === 'super_admin'
            ? ADMIN_NAV
            : [];
  const navAriaLabel =
    user?.role === 'admin'
      ? 'Officer navigation'
      : user?.role === 'coordinator'
        ? 'Staff Coordinator navigation'
        : user?.role === 'super_admin'
          ? 'Admin navigation'
          : 'Student navigation';
  const showMobileBottomNav = navItems.length > 1;
  const gridColsClass =
    navItems.length === 6
      ? 'grid-cols-6'
      : navItems.length === 5
        ? 'grid-cols-5'
        : navItems.length === 3
          ? 'grid-cols-3'
          : navItems.length === 2
            ? 'grid-cols-2'
            : 'grid-cols-4';

  return (
    <div className="flex min-h-screen flex-col bg-paper text-ink">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <header className="sticky top-0 z-30 border-b-2 border-ink bg-board text-paper">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4 sm:px-6 lg:gap-6">
          {/* Brand — never shrinks */}
          <div className="flex shrink-0 items-center gap-2.5">
            <span
              aria-hidden="true"
              className="font-board inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] bg-amber text-lg font-extrabold leading-none text-ink"
            >
              PB
            </span>
            <span className="font-board whitespace-nowrap text-xl font-bold tracking-[0.05em] uppercase sm:text-2xl">
              Placement Board
            </span>
          </div>

          {/* Primary navigation — never shrinks or collides with user block */}
          {navItems.length > 0 && (
            <nav
              aria-label="Primary navigation"
              className="hidden shrink-0 items-center gap-0.5 md:flex lg:gap-1"
            >
              {navItems.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    `inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-2.5 py-4 text-sm font-semibold transition-none lg:px-3 ${
                      isActive
                        ? 'border-amber text-paper'
                        : 'border-transparent text-paper/80 hover:text-paper'
                    }`
                  }
                >
                  <item.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {item.label}
                </NavLink>
              ))}
            </nav>
          )}

          {/* Account area — fills remaining space only; user name truncates strictly inside it */}
          {user && (
            <div className="ml-auto flex min-w-0 items-center justify-end gap-3 pl-2">
              <div
                data-testid="header-user-info"
                title={`${user.name} (${ROLE_LABELS[user.role]})`}
                className="hidden min-w-0 max-w-[12rem] overflow-hidden text-right xl:block"
              >
                <p className="truncate text-sm font-semibold leading-tight text-paper">
                  {user.name}
                </p>
                <p className="truncate text-xs leading-tight text-paper/80">
                  {ROLE_LABELS[user.role]}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleLogout()}
                aria-label="Sign out"
                title="Sign out"
                className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 whitespace-nowrap border border-paper/40 px-2.5 py-1.5 text-sm font-semibold text-paper hover:bg-paper hover:text-board"
              >
                <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {config.demoMode && (
        <div
          role="note"
          className="border-b border-ink bg-amber px-4 py-2 text-center text-sm font-semibold text-ink"
        >
          Demo site — fake data only.{' '}
          {!config.uploadsEnabled && !config.emailEnabled
            ? 'File uploads and email are disabled.'
            : !config.uploadsEnabled
              ? 'File uploads are disabled.'
              : !config.emailEnabled
                ? 'Email sending is disabled.'
                : 'Account changes are restricted.'}
        </div>
      )}

      <main
        id="main-content"
        className={`mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6 ${
          showMobileBottomNav ? 'pb-24 md:pb-10' : 'pb-10'
        }`}
      >
        {children}
      </main>

      {showMobileBottomNav && (
        <nav
          aria-label={navAriaLabel}
          className="fixed right-0 bottom-0 left-0 z-30 border-t-2 border-ink bg-paper md:hidden"
        >
          <ul className={`grid ${gridColsClass}`}>
            {navItems.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    `flex min-h-[58px] flex-col items-center justify-center gap-1 border-t-4 px-1 py-1.5 text-[11px] font-semibold ${
                      isActive
                        ? 'border-board bg-surface-alt text-board'
                        : 'border-transparent text-slate-muted hover:text-ink'
                    }`
                  }
                >
                  <item.icon className="h-5 w-5" aria-hidden="true" />
                  <span>{item.label}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}
