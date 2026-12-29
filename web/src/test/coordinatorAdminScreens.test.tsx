import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { AdminAuditLogPage } from '../pages/AdminAuditLogPage';
import { AdminDepartmentsPage } from '../pages/AdminDepartmentsPage';
import { AdminStaffPage } from '../pages/AdminStaffPage';
import { AdminStudentsPage } from '../pages/AdminStudentsPage';
import { CoordinatorDashboardPage } from '../pages/CoordinatorDashboardPage';
import { CoordinatorDriveDetailPage } from '../pages/CoordinatorDriveDetailPage';
import { CoordinatorStudentsPage } from '../pages/CoordinatorStudentsPage';

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mockAuth(role: 'coordinator' | 'super_admin') {
  return (url: string): Response | null => {
    if (url.includes('/api/auth/me')) {
      return jsonRes({
        user: {
          id: role === 'coordinator' ? '10' : '1',
          name: role === 'coordinator' ? 'Kavitha Menon' : 'Principal Admin',
          email:
            role === 'coordinator'
              ? 'coord.ucs@campus-fake.edu'
              : 'superadmin@campus-fake.edu',
          role,
          departmentId: role === 'coordinator' ? 11 : null,
          mustChangePassword: false,
        },
        csrfToken: `csrf-${role}`,
      });
    }
    return null;
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Coordinator screens (Phase 6 part 3)', () => {
  it('CoordinatorDashboardPage shows read-only course overview, India-time deadlines, and follow-up counts', async () => {
    const futureDeadline = '2027-02-05T11:30:00.000Z'; // 5 Feb 2027, 5:00 pm IST
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      const auth = mockAuth('coordinator')(url);
      if (auth) return auth;

      if (url.endsWith('/api/coordinator/overview')) {
        return jsonRes({
          department: {
            id: 11,
            code: 'U-CS',
            name: 'B.Sc. Computer Science',
            stream: 'unaided',
          },
          totalStudents: 4,
          openDrives: 1,
          activeRegistrations: 2,
          selections: 1,
        });
      }
      if (url.startsWith('/api/coordinator/drives?')) {
        return jsonRes({
          items: [
            {
              id: '5',
              title: 'Software Engineer',
              companyName: 'Zenith Softworks',
              location: 'Bengaluru',
              packageDetails: '8 LPA',
              driveDate: '2027-02-15',
              deadline: futureDeadline,
              status: 'published',
              eligibleCount: 4,
              registeredCount: 2,
            },
          ],
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/coordinator']}>
        <AuthProvider>
          <CoordinatorDashboardPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Follow-up list')).toBeInTheDocument();
    expect(screen.getByText('B.Sc. Computer Science (Unaided)')).toBeInTheDocument();
    expect(screen.getByText('Read-only view')).toBeInTheDocument();
    expect(screen.getByText(/Closes 5 Feb 2027, 5:00 pm/)).toBeInTheDocument();
    expect(screen.getByText('Registered: 2 of 4 eligible')).toBeInTheDocument();
    expect(screen.getByText('2 not registered yet')).toBeInTheDocument();

    // Strictly read-only: no create, edit, delete, or upload buttons
    expect(screen.queryByRole('button', { name: /add|create|edit|delete|upload|publish/i })).not.toBeInTheDocument();
  });

  it('CoordinatorDriveDetailPage displays Not registered, Registered, and Results tabs', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      const auth = mockAuth('coordinator')(url);
      if (auth) return auth;

      if (url.startsWith('/api/coordinator/drives?')) {
        return jsonRes({
          items: [
            {
              id: '5',
              title: 'Software Engineer',
              companyName: 'Zenith Softworks',
              location: 'Bengaluru',
              packageDetails: '8 LPA',
              driveDate: '2027-02-15',
              deadline: '2027-02-05T11:30:00.000Z',
              status: 'published',
              eligibleCount: 2,
              registeredCount: 1,
            },
          ],
          pagination: { page: 1, limit: 100, total: 1, totalPages: 1 },
        });
      }
      if (url.includes('/eligible-not-registered?')) {
        return jsonRes({
          items: [
            {
              studentId: '20',
              name: 'Meera Iyer',
              email: 'meera@student-fake.edu',
              registerNo: '2026UCS102',
              batchYear: 2026,
              cgpa: 8.1,
              arrears: 0,
              applicationStatus: 'withdrawn',
            },
          ],
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
        });
      }
      if (url.includes('/registrations?')) {
        return jsonRes({
          items: [
            {
              applicationId: '50',
              studentId: '21',
              name: 'Arjun Nair',
              email: 'arjun@student-fake.edu',
              registerNo: '2026UCS101',
              batchYear: 2026,
              cgpa: 8.8,
              arrears: 0,
              status: 'shortlisted',
              appliedAt: '2027-01-20T06:00:00.000Z',
            },
          ],
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
        });
      }
      if (url.includes('/results?')) {
        return jsonRes({
          items: [
            {
              applicationId: '50',
              studentId: '21',
              name: 'Arjun Nair',
              registerNo: '2026UCS101',
              status: 'shortlisted',
              rounds: [
                { roundNo: 1, roundName: 'Aptitude', isFinal: false, outcome: 'cleared' },
                { roundNo: 2, roundName: 'Interview', isFinal: true, outcome: null },
              ],
            },
          ],
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
        });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/coordinator/drives/5']}>
        <AuthProvider>
          <Routes>
            <Route path="/coordinator/drives/:driveId" element={<CoordinatorDriveDetailPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Meera Iyer')).toBeInTheDocument();
    expect(screen.getByText('Withdrawn')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Registered (1)' }));
    expect(await screen.findByText('Arjun Nair')).toBeInTheDocument();
    expect(screen.getByText(/Applied 20 Jan 2027, 11:30 am/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Results (1)' }));
    expect(await screen.findByText(/R1: Aptitude/)).toBeInTheDocument();
    expect(screen.getByText('Cleared')).toBeInTheDocument();
    expect(screen.getByText(/R2: Interview \(Final\)/)).toBeInTheDocument();
    expect(screen.getByText('Pending')).toBeInTheDocument();
  });

  it('CoordinatorStudentsPage shows account statuses in India time, selections, filters, search, and read-only view', async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      const auth = mockAuth('coordinator')(url);
      if (auth) return auth;

      if (url.endsWith('/api/coordinator/overview')) {
        return jsonRes({
          department: {
            id: 11,
            code: 'U-CS',
            name: 'B.Sc. Computer Science',
            stream: 'unaided',
          },
          totalStudents: 3,
          openDrives: 1,
          activeRegistrations: 2,
          selections: 1,
        });
      }
      if (url.includes('/api/coordinator/profile-change-requests?')) {
        return jsonRes({
          items: [
            {
              id: '77',
              studentId: '21',
              studentName: 'Arjun Nair',
              currentRegisterNo: '2026UCS101',
              currentBatchYear: 2026,
              currentCgpa: 8.5,
              currentCourseName: 'B.Sc. Computer Science',
              currentCourseStream: 'unaided',
              requestedRegisterNo: null,
              requestedCourseName: null,
              requestedCourseStream: null,
              requestedBatchYear: null,
              requestedCgpa: 9.1,
              reason: 'Revaluation',
              status: 'pending',
              createdAt: '2027-02-05T11:30:00.000Z',
            },
          ],
        });
      }
      if (url.endsWith('/api/coordinator/profile-change-requests/77/approve')) {
        return jsonRes({ message: 'Change request approved.' });
      }
      if (url.startsWith('/api/coordinator/students?')) {
        return jsonRes({
          items: [
            {
              id: '21',
              name: 'Arjun Nair',
              registerNo: '2026UCS101',
              batchYear: 2026,
              isActive: true,
              activatedAt: '2027-01-10T05:00:00.000Z',
              lastLoginAt: '2027-02-05T11:30:00.000Z', // 5 Feb 2027, 5:00 pm IST
              registeredDrivesCount: 2,
              selectedCount: 1,
              selectedDrives: [
                { driveId: '5', companyName: 'Zenith Softworks', title: 'Analyst' },
              ],
            },
            {
              id: '22',
              name: 'Meera Iyer',
              registerNo: '2026UCS102',
              batchYear: 2026,
              isActive: true,
              activatedAt: '2027-01-10T05:00:00.000Z',
              lastLoginAt: null,
              registeredDrivesCount: 1,
              selectedCount: 0,
              selectedDrives: [],
            },
            {
              id: '23',
              name: 'Karthik Raj',
              registerNo: '2026UCS103',
              batchYear: 2026,
              isActive: true,
              activatedAt: null,
              lastLoginAt: null,
              registeredDrivesCount: 0,
              selectedCount: 0,
              selectedDrives: [],
            },
          ],
          pagination: { page: 1, limit: 25, total: 3, totalPages: 1 },
        });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/coordinator/students']}>
        <AuthProvider>
          <CoordinatorStudentsPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Arjun Nair' })).toBeInTheDocument();
    expect(screen.getByText('B.Sc. Computer Science (Unaided)')).toBeInTheDocument();
    expect(screen.getByText('Read-only view')).toBeInTheDocument();
    expect(screen.getByText('Last signed in: 5 Feb 2027, 5:00 pm')).toBeInTheDocument();
    expect(screen.getByText('2 drives registered')).toBeInTheDocument();
    expect(screen.getByText('Selected: Zenith Softworks — Analyst')).toBeInTheDocument();

    expect(screen.getByText('Meera Iyer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Never signed in' })).toBeInTheDocument();
    expect(screen.getByText('1 drive registered')).toBeInTheDocument();

    expect(screen.getByText('Karthik Raj')).toBeInTheDocument();
    expect(screen.getByText('Not activated')).toBeInTheDocument();
    expect(screen.getByText('0 drives registered')).toBeInTheDocument();

    // Navigation includes both Drives and Students
    const mobileNav = screen.getByRole('navigation', { name: 'Staff Coordinator navigation' });
    expect(within(mobileNav).getByText('Drives')).toBeInTheDocument();
    expect(within(mobileNav).getByText('Students')).toBeInTheDocument();

    // Filters & search send expected query parameters
    fireEvent.click(screen.getByRole('button', { name: 'Never signed in' }));
    await screen.findByRole('heading', { name: 'Arjun Nair' });
    expect(requestedUrls.some((u) => u.includes('filter=never_signed_in'))).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Not registered for any drive' }));
    await screen.findByRole('heading', { name: 'Arjun Nair' });
    expect(requestedUrls.some((u) => u.includes('filter=not_registered'))).toBe(true);

    fireEvent.change(screen.getByLabelText('Search students'), {
      target: { value: '2026UCS101' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByRole('heading', { name: 'Arjun Nair' });
    expect(requestedUrls.some((u) => u.includes('q=2026UCS101'))).toBe(true);

    // Strictly read-only
    expect(
      screen.queryByRole('button', { name: /add|create|edit|delete|upload|publish|download/i }),
    ).not.toBeInTheDocument();
    // Pending profile change request appears with Approve / Reject
    expect(await screen.findByText('Pending profile change requests (1)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Change request approved.')).toBeInTheDocument();
  });
});

describe('Super Admin screens (Phase 6 part 3)', () => {
  it('AdminDepartmentsPage hides codes, groups Aided/Unaided courses, and adds with department name + course + stream', async () => {
    const items = [
      { id: 1, departmentName: 'Computer Science', name: 'B.Sc. Computer Science (Aided)', stream: 'aided' as const, studentCount: 3, hasActiveCoordinator: true },
      { id: 2, departmentName: 'Computer Science', name: 'B.Sc. Computer Science (Unaided)', stream: 'unaided' as const, studentCount: 4, hasActiveCoordinator: false },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const auth = mockAuth('super_admin')(url);
      if (auth) return auth;

      if (url.startsWith('/api/super-admin/departments') && (!init?.method || init.method === 'GET')) {
        return jsonRes({
          items,
          pagination: { page: 1, limit: 100, total: items.length, totalPages: 1 },
        });
      }
      if (url.endsWith('/api/super-admin/departments') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        const created = {
          id: 3,
          departmentName: body.departmentName,
          name: body.name,
          stream: body.stream,
          studentCount: 0,
          hasActiveCoordinator: false,
        };
        items.push(created);
        return jsonRes({ department: created }, 201);
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/admin']}>
        <AuthProvider>
          <AdminDepartmentsPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Aided (1)' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Unaided (1)' })).toBeInTheDocument();
    expect(screen.getByText('Staff Coordinator assigned')).toBeInTheDocument();
    expect(screen.getByText('No active Staff Coordinator')).toBeInTheDocument();
    // No code field or code text displayed anywhere
    expect(screen.queryByLabelText(/code/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/A-CS|U-CS/)).not.toBeInTheDocument();

    // Bottom mobile nav has 5 sentence-case items
    const mobileNav = screen.getByRole('navigation', { name: 'Admin navigation' });
    expect(within(mobileNav).getByText('Departments')).toBeInTheDocument();
    expect(within(mobileNav).getByText('Staff')).toBeInTheDocument();
    expect(within(mobileNav).getByText('Students')).toBeInTheDocument();
    expect(within(mobileNav).getByText('Placement')).toBeInTheDocument();
    expect(within(mobileNav).getByText('Activity log')).toBeInTheDocument();

    // Add a new Aided department using department name + course + stream
    fireEvent.change(screen.getByLabelText('Department name'), { target: { value: 'Economics' } });
    fireEvent.change(screen.getByLabelText('Course'), { target: { value: 'BA Economics' } });
    fireEvent.change(screen.getByLabelText('Stream'), { target: { value: 'aided' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add department' }));

    expect(await screen.findByText('Department added.')).toBeInTheDocument();
    expect(screen.getByText('BA Economics')).toBeInTheDocument();
  });

  it('AdminStaffPage labels Staff Coordinator, resends activation, deactivates, and confirms delete', async () => {
    let resendCalls = 0;
    let deactivateCalls = 0;
    let deleteCalls = 0;
    let staff = [
      {
        id: '10',
        name: 'Kavitha Menon',
        email: 'coord.ucs@campus-fake.edu',
        role: 'coordinator' as const,
        departmentId: 2,
        departmentName: 'B.Sc. Computer Science',
        departmentStream: 'unaided' as const,
        isActive: true,
        activatedAt: null,
        createdAt: '2027-01-10T05:30:00.000Z',
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const auth = mockAuth('super_admin')(url);
      if (auth) return auth;

      if (url.startsWith('/api/super-admin/departments')) {
        return jsonRes({
          items: [
            { id: 1, departmentName: 'Computer Science', name: 'B.Sc. Computer Science (Aided)', stream: 'aided' },
            { id: 2, departmentName: 'Computer Science', name: 'B.Sc. Computer Science (Unaided)', stream: 'unaided' },
          ],
          pagination: { page: 1, limit: 100, total: 2, totalPages: 1 },
        });
      }
      if (url.startsWith('/api/super-admin/staff?') && (!init?.method || init.method === 'GET')) {
        return jsonRes({
          items: staff,
          pagination: { page: 1, limit: 20, total: staff.length, totalPages: 1 },
        });
      }
      if (url.endsWith('/resend-activation') && init?.method === 'POST') {
        resendCalls += 1;
        return jsonRes({ message: 'Activation link queued.' });
      }
      if (url.endsWith('/api/super-admin/staff/10') && init?.method === 'PATCH') {
        deactivateCalls += 1;
        staff[0] = { ...staff[0]!, isActive: false };
        return jsonRes({ staff: staff[0] });
      }
      if (url.endsWith('/api/super-admin/staff/10') && init?.method === 'DELETE') {
        deleteCalls += 1;
        staff = [];
        return jsonRes({ message: 'Staff account deleted.' });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/admin/staff']}>
        <AuthProvider>
          <AdminStaffPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Kavitha Menon')).toBeInTheDocument();
    expect(screen.getByText(/Staff Coordinator · B\.Sc\. Computer Science \(Unaided\)/)).toBeInTheDocument();
    expect(screen.getByText('Pending activation')).toBeInTheDocument();
    expect(screen.getByText(/Added 10 Jan 2027, 11:00 am/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Resend link' }));
    expect(await screen.findByText('Activation link queued.')).toBeInTheDocument();
    expect(resendCalls).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    expect(deactivateCalls).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deactivate' }));
    expect(await screen.findByText('Account deactivated.')).toBeInTheDocument();
    expect(deactivateCalls).toBe(1);

    // After deactivation, Delete button appears with confirmation
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(deleteCalls).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByText(/Staff account deleted\./)).toBeInTheDocument();
    expect(deleteCalls).toBe(1);
    expect(screen.queryByText('Kavitha Menon')).not.toBeInTheDocument();
  });

  it('AdminAuditLogPage displays India-time timestamps and filters by action', async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      const auth = mockAuth('super_admin')(url);
      if (auth) return auth;

      if (url.startsWith('/api/super-admin/audit-logs?')) {
        return jsonRes({
          items: [
            {
              id: '9',
              actorId: '1',
              actorEmail: 'superadmin@campus-fake.edu',
              action: 'staff.created',
              details: { role: 'coordinator', departmentId: 11 },
              createdAt: '2027-02-05T11:30:00.000Z',
            },
          ],
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
        });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/admin/activity']}>
        <AuthProvider>
          <AdminAuditLogPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Staff account added')).toBeInTheDocument();
    expect(screen.getByText('5 Feb 2027, 5:00 pm')).toBeInTheDocument();
    expect(screen.getByText('By superadmin@campus-fake.edu')).toBeInTheDocument();
    expect(screen.getByText(/role: coordinator/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Filter by action'), {
      target: { value: 'department.created' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    await screen.findByText('Staff account added');
    expect(requestedUrls.some((u) => u.includes('action=department.created'))).toBe(true);
  });

  it('AdminStudentsPage displays students, confirms delete naming item and effects, and hides deleted row', async () => {
    let deleteCalls = 0;
    let items = [
      {
        id: '30',
        name: 'Divya Krishnan',
        email: 'divya@student-fake.edu',
        registerNo: '2026UCS301',
        departmentId: 2,
        departmentName: 'B.Sc. Computer Science',
        departmentStream: 'unaided' as const,
        batchYear: 2026,
        cgpa: 8.4,
        arrears: 0,
        isActive: true,
        activatedAt: '2027-01-10T05:30:00.000Z',
        lastLoginAt: null,
        resumeFileId: null,
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const auth = mockAuth('super_admin')(url);
      if (auth) return auth;

      if (url.startsWith('/api/super-admin/departments')) {
        return jsonRes({
          items: [{ id: 2, name: 'B.Sc. Computer Science (Unaided)', stream: 'unaided' }],
          pagination: { page: 1, limit: 100, total: 1, totalPages: 1 },
        });
      }
      if (url.startsWith('/api/super-admin/students?') && (!init?.method || init.method === 'GET')) {
        return jsonRes({
          items,
          pagination: { page: 1, limit: 25, total: items.length, totalPages: 1 },
        });
      }
      if (url.endsWith('/api/super-admin/students/30') && init?.method === 'DELETE') {
        deleteCalls += 1;
        items = [];
        return jsonRes({ message: 'Student deleted.' });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/admin/students']}>
        <AuthProvider>
          <AdminStudentsPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Divya Krishnan')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(deleteCalls).toBe(0);
    expect(screen.getByText(/past applications and results will stay intact/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByText('Student deleted.')).toBeInTheDocument();
    expect(deleteCalls).toBe(1);
    expect(screen.queryByText('Divya Krishnan')).not.toBeInTheDocument();
  });
});
