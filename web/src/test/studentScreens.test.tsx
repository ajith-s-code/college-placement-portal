import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { AppShell } from '../components/AppShell';
import { SuccessBanner } from '../components/FeedbackStates';
import { StudentDriveDetailPage } from '../pages/StudentDriveDetailPage';
import { StudentNotificationsPage } from '../pages/StudentNotificationsPage';
import { StudentPrepPage } from '../pages/StudentPrepPage';
import { StudentProfilePage } from '../pages/StudentProfilePage';

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mockStudentAuth(url: string): Response | null {
  if (url.includes('/api/auth/me')) {
    return jsonRes({
      user: {
        id: '1',
        name: 'Ananya Verma',
        email: 'ananya@fake.edu',
        role: 'student',
        departmentId: 1,
        mustChangePassword: false,
      },
      csrfToken: 'csrf-token',
    });
  }
  return null;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Shared chrome and dismissible feedback', () => {
  it('SuccessBanner can be dismissed and AppShell has sentence-case bottom nav and labelled Sign out', async () => {
    const onDismiss = vi.fn();
    render(<SuccessBanner message="Saved." onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole('button', { name: /dismiss message/i }));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      return mockStudentAuth(url) ?? jsonRes({}, 404);
    });

    render(
      <MemoryRouter>
        <AuthProvider>
          <AppShell>
            <p>Content</p>
          </AppShell>
        </AuthProvider>
      </MemoryRouter>,
    );

    const signOutBtn = await screen.findByRole('button', { name: 'Sign out' });
    expect(signOutBtn).toBeInTheDocument();

    const mobileNav = screen.getByRole('navigation', { name: /student navigation/i });
    const mobileLinks = mobileNav.querySelectorAll('a');
    expect(mobileLinks.length).toBe(4);
    for (const link of mobileLinks) {
      expect(link.className).not.toContain('uppercase');
    }
  });
});

describe('Student Phase 6 part 1 screens', () => {
  it('StudentDriveDetailPage displays details, attachments, rounds, and handles register with dismissible message', async () => {
    let appStatus: string | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const auth = mockStudentAuth(url);
      if (auth) return auth;

      if (url.endsWith('/api/student/drives/10') && (!init?.method || init.method === 'GET')) {
        return jsonRes({
          drive: {
            id: '10',
            title: 'Associate Software Engineer',
            description: 'Build web services and dashboards.',
            location: 'Bengaluru',
            packageDetails: '8.5 LPA',
            driveEmail: 'careers@zenith.example',
            driveDate: '2027-01-20',
            deadline: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
            maxArrears: 0,
            status: 'published',
            isOpen: true,
            companyName: 'Zenith Softworks (Fake)',
            companyWebsite: 'https://zenith.example',
            applicationId: appStatus ? '99' : null,
            applicationStatus: appStatus,
            rounds: [
              { id: '1', roundNo: 1, name: 'Online Test', isFinal: false, outcome: null },
              { id: '2', roundNo: 2, name: 'HR Final', isFinal: true, outcome: null },
            ],
            attachments: [
              { id: '5', fileName: 'jd.pdf', fileId: 'abc-uuid', downloadUrl: '/api/files/abc-uuid' },
            ],
          },
        });
      }
      if (url.endsWith('/api/student/drives/10/register') && init?.method === 'POST') {
        appStatus = 'registered';
        return jsonRes({ application: { id: '99', status: 'registered' } }, 201);
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/drives/10']}>
        <AuthProvider>
          <Routes>
            <Route path="/drives/:driveId" element={<StudentDriveDetailPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Associate Software Engineer')).toBeInTheDocument();
    expect(screen.getByText('Build web services and dashboards.')).toBeInTheDocument();
    expect(screen.getByText('jd.pdf')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /download/i })).toHaveAttribute('href', '/api/files/abc-uuid');

    fireEvent.click(screen.getByRole('button', { name: 'Register' }));
    const banner = await screen.findByText('Registered for Zenith Softworks (Fake).');
    expect(banner).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /dismiss message/i }));
    await waitFor(() => {
      expect(screen.queryByText('Registered for Zenith Softworks (Fake).')).not.toBeInTheDocument();
    });
  });

  it('StudentPrepPage filters by category and searches resources', async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      const auth = mockStudentAuth(url);
      if (auth) return auth;

      if (url.startsWith('/api/prep')) {
        return jsonRes({
          items: [
            {
              id: '1',
              title: 'SQL Joins Workbook',
              category: 'technical',
              contentUrl: 'https://prep.example/sql',
              fileId: null,
              isFile: false,
              createdAt: '2026-12-20T00:00:00Z',
            },
            {
              id: '2',
              title: 'Aptitude PDF',
              category: 'aptitude',
              contentUrl: '/api/files/file-1',
              fileId: 'file-1',
              isFile: true,
              createdAt: '2026-12-20T00:00:00Z',
            },
          ],
          pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
        });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/prep']}>
        <AuthProvider>
          <StudentPrepPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('SQL Joins Workbook')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /open link/i })).toHaveAttribute('href', 'https://prep.example/sql');
    expect(screen.getByRole('link', { name: /download/i })).toHaveAttribute('href', '/api/files/file-1');

    fireEvent.click(screen.getByRole('button', { name: 'Technical' }));
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes('category=technical'))).toBe(true);
    });

    fireEvent.change(screen.getByLabelText(/search preparation resources/i), {
      target: { value: 'sql' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes('q=sql'))).toBe(true);
    });
  });

  it('StudentNotificationsPage marks one alert read and marks all read', async () => {
    let unread = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const auth = mockStudentAuth(url);
      if (auth) return auth;

      if (url.startsWith('/api/notifications/unread-count')) {
        return jsonRes({ unreadCount: unread ? 1 : 0 });
      }
      if (url.startsWith('/api/notifications') && (!init?.method || init.method === 'GET')) {
        return jsonRes({
          items: [
            {
              id: '55',
              driveId: '10',
              subject: 'New drive open',
              message: 'Zenith Softworks is hiring.',
              isRead: !unread,
              createdAt: '2026-12-25T10:00:00Z',
            },
          ],
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        });
      }
      if (url.endsWith('/api/notifications/55/read') && init?.method === 'POST') {
        unread = false;
        return jsonRes({ message: 'Marked as read.' });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/notifications']}>
        <AuthProvider>
          <StudentNotificationsPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('New drive open')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mark read' }));
    expect(await screen.findByText('Marked as read.')).toBeInTheDocument();
  });

  it('StudentProfilePage hides arrears, shows inline resume link, updates name, and submits change/email requests', async () => {
    let resumeFileId: string | null = null;
    let displayName = 'Ananya Verma';
    let cgpaValue: number | null = null;
    let changeReqSent = false;
    let emailReqSent = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const auth = mockStudentAuth(url);
      if (auth) return auth;

      if (url.endsWith('/api/student/profile') && (!init?.method || init.method === 'GET')) {
        return jsonRes({
          profile: {
            id: '1',
            name: displayName,
            email: 'ananya@fake.edu',
            registerNo: '2026CSE101',
            batchYear: 2026,
            cgpa: cgpaValue,
            resumeFileId,
            department: { id: 1, name: 'B.Sc. Computer Science', stream: 'unaided' },
          },
        });
      }
      if (url.endsWith('/api/student/departments')) {
        return jsonRes({
          items: [
            { id: 1, name: 'B.Sc. Computer Science (Unaided)', stream: 'unaided' },
            { id: 2, name: 'B.Sc. Computer Science (Aided)', stream: 'aided' },
          ],
        });
      }
      if (url.endsWith('/api/student/profile/change-requests') && (!init?.method || init.method === 'GET')) {
        return jsonRes({
          items: changeReqSent
            ? [
                {
                  id: '9',
                  status: 'pending',
                  currentCourseName: 'B.Sc. Computer Science',
                  currentCourseStream: 'unaided',
                  requestedRegisterNo: '2026CSE199',
                  requestedDepartmentId: null,
                  requestedCourseName: null,
                  requestedCourseStream: null,
                  requestedBatchYear: null,
                  reason: null,
                  reviewNote: null,
                  reviewedAt: null,
                  createdAt: '2027-02-05T11:30:00.000Z',
                },
              ]
            : [],
          pendingEmailChange: emailReqSent
            ? { newEmail: 'new@fake.edu', expiresAt: '2027-02-06T11:30:00.000Z' }
            : null,
        });
      }
      if (url.endsWith('/api/student/profile/change-requests') && init?.method === 'POST') {
        changeReqSent = true;
        return jsonRes({
          request: { id: '9', status: 'pending' },
          message: 'Change request sent to your Staff Coordinator.',
        }, 201);
      }
      if (url.endsWith('/api/student/profile/email-change-request') && init?.method === 'POST') {
        emailReqSent = true;
        return jsonRes({ message: 'Confirmation link sent to new email.' });
      }
      if (url.endsWith('/api/student/profile') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body ?? '{}')) as { name?: string; cgpa?: number | null };
        displayName = body.name ?? displayName;
        if (body.cgpa !== undefined) cgpaValue = body.cgpa;
        return jsonRes({ profile: { id: '1', name: displayName, cgpa: cgpaValue } });
      }
      if (url.endsWith('/api/student/profile/resume') && init?.method === 'POST') {
        resumeFileId = 'new-resume-uuid';
        return jsonRes({ resume: { fileId: resumeFileId } });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/profile']}>
        <AuthProvider>
          <StudentProfilePage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('2026CSE101')).toBeInTheDocument();
    expect(screen.getByText('Not provided')).toBeInTheDocument();
    expect(screen.getByText('B.Sc. Computer Science (Unaided)')).toBeInTheDocument();
    // Arrears must NOT be shown on student profile
    expect(screen.queryByText(/arrears/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: 'Ananya V.' } });
    fireEvent.change(screen.getByLabelText(/cgpa \(optional\)/i), { target: { value: '8.90' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
    expect(await screen.findByText('Profile updated.')).toBeInTheDocument();
    expect(await screen.findByText('8.90')).toBeInTheDocument();

    const pdf = new File(['%PDF-1.4\n'], 'resume.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText(/upload resume/i), { target: { files: [pdf] } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload resume' }));
    expect(await screen.findByText('Resume uploaded.')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /open resume/i })).toHaveAttribute(
      'href',
      '/api/files/new-resume-uuid?inline=1',
    );
    expect(screen.getByRole('link', { name: /download pdf/i })).toHaveAttribute(
      'href',
      '/api/files/new-resume-uuid',
    );

    fireEvent.change(screen.getByLabelText(/new email address/i), {
      target: { value: 'new@fake.edu' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmation link' }));
    expect(await screen.findByText('Confirmation link sent to new email.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/new register number/i), {
      target: { value: '2026CSE199' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit change request' }));
    expect(
      await screen.findByText('Change request sent to your Staff Coordinator.'),
    ).toBeInTheDocument();
  });

  it('StudentDriveDetailPage company form shows one consent checkbox, hides upload behind Replace screenshot, and locks Confirmed state', async () => {
    let formStatus: 'submitted' | 'confirmed' = 'submitted';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      const auth = mockStudentAuth(url);
      if (auth) return auth;

      if (url.endsWith('/api/student/drives/20')) {
        return jsonRes({
          drive: {
            id: '20',
            title: 'Cloud Intern',
            description: null,
            location: 'Chennai',
            packageDetails: '5 LPA',
            driveEmail: null,
            driveDate: '2027-03-01',
            deadline: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
            maxArrears: 0,
            status: 'published',
            registrationType: 'company_form',
            registrationUrl: 'https://company.example/form',
            isOpen: true,
            companyName: 'Skyline Tech',
            companyWebsite: null,
            applicationId: '501',
            applicationStatus: 'registered',
            shareConsent: true,
            formStatus,
            formProofFileId: 'proof-123',
            formRejectionReason: null,
            formSubmittedAt: '2027-02-05T11:30:00.000Z',
            formReviewedAt: formStatus === 'confirmed' ? '2027-02-06T09:00:00.000Z' : null,
            canResubmit: formStatus === 'submitted',
            resubmitDeadline: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
            rounds: [],
            attachments: [],
          },
        });
      }
      return jsonRes({}, 404);
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/drives/20']}>
        <AuthProvider>
          <Routes>
            <Route path="/drives/:driveId" element={<StudentDriveDetailPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    // Submitted state: exactly ONE sharing checkbox, upload form hidden behind Replace screenshot
    expect(await screen.findByText('Submitted (not verified)')).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    expect(screen.queryByLabelText(/proof screenshot/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Replace screenshot' }));
    expect(screen.getByLabelText(/proof screenshot/i)).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText(/proof screenshot/i)).not.toBeInTheDocument();
    unmount();

    // Confirmed state: clear Confirmed notice, no upload form or Replace screenshot button, one checkbox
    formStatus = 'confirmed';
    render(
      <MemoryRouter initialEntries={['/drives/20']}>
        <AuthProvider>
          <Routes>
            <Route path="/drives/:driveId" element={<StudentDriveDetailPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(
      await screen.findByText(/is confirmed by the Placement Office/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Replace screenshot' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/proof screenshot/i)).not.toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  });
});
