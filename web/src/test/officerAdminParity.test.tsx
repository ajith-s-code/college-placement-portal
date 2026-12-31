import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { AdminCompaniesPage, AdminDriveDetailPage, AdminDrivesPage } from '../pages/AdminPlacementPages';

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Super Admin reuses shared Placement Officer screens with delete confirmations', () => {
  it('AdminDrivesPage links into /admin/placement/drives/:id and displays Placement sub-nav', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return jsonRes({
          user: { id: '1', name: 'SA', email: 'sa@fake.edu', role: 'super_admin', departmentId: null, mustChangePassword: false },
          csrfToken: 'csrf',
        });
      }
      if (url.includes('/api/officer/drives')) {
        return jsonRes({
          items: [
            {
              id: '12',
              companyId: '1',
              companyName: 'Acme Corp',
              title: 'Software Intern',
              location: 'Chennai',
              packageDetails: '5 LPA',
              driveDate: '2027-03-01',
              deadline: '2027-02-20T12:00:00Z',
              maxArrears: null,
              status: 'draft',
              applicationCount: 0,
            },
          ],
        });
      }
      if (url.includes('/api/officer/companies')) return jsonRes({ items: [] });
      if (url.includes('/api/officer/departments')) return jsonRes({ items: [] });
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/admin/placement']}>
        <AuthProvider>
          <AdminDrivesPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Software Intern')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: /placement management sections/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage' })).toHaveAttribute(
      'href',
      '/admin/placement/drives/12',
    );
  });

  it('AdminCompaniesPage shows confirmation naming the company and active-drive safeguard', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return jsonRes({
          user: { id: '1', name: 'SA', email: 'sa@fake.edu', role: 'super_admin', departmentId: null, mustChangePassword: false },
          csrfToken: 'csrf',
        });
      }
      if (url.includes('/api/officer/companies')) {
        return jsonRes({
          items: [{ id: '9', name: 'Orbit Systems', website: 'https://orbit.example', driveCount: 1 }],
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/admin/placement/companies']}>
        <AuthProvider>
          <AdminCompaniesPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Orbit Systems')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(
      screen.getByText(/Deletion is blocked if active drives still belong to it/i),
    ).toBeInTheDocument();
  });

  it('AdminDriveDetailPage renders shared Drive detail with Next steps, Images, and Delete drive confirmation', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return jsonRes({
          user: { id: '1', name: 'SA', email: 'sa@fake.edu', role: 'super_admin', departmentId: null, mustChangePassword: false },
          csrfToken: 'csrf',
        });
      }
      if (url.includes('/api/officer/drives/12/applications')) return jsonRes({ items: [] });
      if (url.includes('/api/officer/departments')) return jsonRes({ items: [] });
      if (url.endsWith('/api/officer/drives/12')) {
        return jsonRes({
          drive: {
            id: '12',
            companyName: 'Orbit Systems',
            title: 'Cloud Intern',
            description: 'Cloud engineering track.',
            location: null,
            packageDetails: null,
            cgpaNote: null,
            driveEmail: null,
            driveDate: '2027-03-01',
            deadline: '2027-02-20T12:00:00Z',
            maxArrears: null,
            status: 'published',
            registrationType: 'in_portal',
            registrationUrl: null,
            companyLink: null,
            noLinkProvided: true,
            matchingStudentCount: 4,
            consentedExportCount: 0,
            consentedMissingResumeCount: 0,
            departments: [],
            batchYears: [2026],
            rounds: [],
            attachments: [],
            images: [],
            nextSteps: null,
          },
        });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/admin/placement/drives/12']}>
        <AuthProvider>
          <Routes>
            <Route path="/admin/placement/drives/:driveId" element={<AdminDriveDetailPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Cloud Intern')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to drives/i })).toHaveAttribute(
      'href',
      '/admin/placement',
    );
    expect(screen.getByRole('heading', { name: 'Next steps' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Drive images' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete drive' }));
    expect(
      screen.getByText(/registered students will be notified/i),
    ).toBeInTheDocument();
  });
});
