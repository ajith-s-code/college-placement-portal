import { NavLink } from 'react-router-dom';

const TABS = [
  { to: '/officer/manage/courses', label: 'Courses', end: true },
  { to: '/officer/manage/staff', label: 'Staff', end: false },
  { to: '/officer/manage/activity', label: 'Activity log', end: false },
];

export function OfficerManageNav() {
  return (
    <nav
      aria-label="Campus management sections"
      className="flex flex-wrap border-b border-ink"
    >
      {TABS.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end={tab.end}
          className={({ isActive }) =>
            `min-h-[42px] border-b-4 px-4 py-2 text-sm font-semibold whitespace-nowrap ${
              isActive
                ? 'border-board bg-surface-alt text-board'
                : 'border-transparent text-slate-muted hover:text-ink'
            }`
          }
        >
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}
