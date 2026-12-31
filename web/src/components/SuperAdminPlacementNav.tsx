import { NavLink } from 'react-router-dom';

const TABS = [
  { to: '/admin/placement', label: 'Drives', end: true },
  { to: '/admin/placement/companies', label: 'Companies', end: false },
  { to: '/admin/placement/results', label: 'Results', end: false },
  { to: '/admin/placement/prep', label: 'Prep', end: false },
  { to: '/admin/placement/deleted', label: 'Deleted', end: false },
];

export function SuperAdminPlacementNav() {
  return (
    <nav
      aria-label="Placement management sections"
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
