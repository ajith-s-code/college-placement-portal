import { SuperAdminPlacementNav } from '../components/SuperAdminPlacementNav';
import { OfficerCompaniesPage } from './OfficerCompaniesPage';
import { OfficerDeletedItemsPage } from './OfficerDeletedItemsPage';
import { OfficerDriveDetailPage } from './OfficerDriveDetailPage';
import { OfficerDrivesPage } from './OfficerDrivesPage';
import { OfficerPrepPage } from './OfficerPrepPage';
import { OfficerResultsPage } from './OfficerResultsPage';

// Super Admin reuses the exact same placement components as Placement Officer
// so both roles always have identical screens, fields, safeguards, and actions.

export function AdminDrivesPage() {
  return (
    <OfficerDrivesPage
      basePath="/admin/placement"
      heading="Placement"
      subNav={<SuperAdminPlacementNav />}
    />
  );
}

export function AdminDriveDetailPage() {
  return (
    <OfficerDriveDetailPage
      basePath="/admin/placement"
      subNav={<SuperAdminPlacementNav />}
    />
  );
}

export function AdminCompaniesPage() {
  return (
    <OfficerCompaniesPage
      heading="Placement"
      subNav={<SuperAdminPlacementNav />}
    />
  );
}

export function AdminResultsPage() {
  return (
    <OfficerResultsPage
      heading="Placement"
      subNav={<SuperAdminPlacementNav />}
    />
  );
}

export function AdminPrepPage() {
  return (
    <OfficerPrepPage
      heading="Placement"
      subNav={<SuperAdminPlacementNav />}
    />
  );
}

export function AdminDeletedPlacementPage() {
  return (
    <OfficerDeletedItemsPage
      backPath="/admin/placement"
      heading="Placement"
      subNav={<SuperAdminPlacementNav />}
    />
  );
}
