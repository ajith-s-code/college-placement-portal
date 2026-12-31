import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { OfficerDriveDetailPage } from '../pages/OfficerDriveDetailPage';
import { StudentDriveDetailPage } from '../pages/StudentDriveDetailPage';

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Drive details, Not announced yet, images, and Next steps UI', () => {
  it('StudentDriveDetailPage shows Not announced yet for empty optional fields and displays Next steps when provided', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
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
      if (url.endsWith('/api/student/drives/77')) {
        return jsonRes({
          drive: {
            id: '77',
            title: 'Graduate Trainee',
            description: 'Software engineering track.',
            location: null,
            packageDetails: null,
            cgpaNote: null,
            driveEmail: null,
            driveDate: '2027-03-01',
            deadline: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
            maxArrears: null,
            status: 'published',
            registrationType: 'in_portal',
            registrationUrl: null,
            companyLink: null,
            noLinkProvided: true,
            isOpen: true,
            companyName: 'Acme Corp (Fake)',
            companyWebsite: null,
            applicationId: '501',
            applicationStatus: 'registered',
            shareConsent: false,
            formStatus: 'not_registered',
            formProofFileId: null,
            formRejectionReason: null,
            formSubmittedAt: null,
            formReviewedAt: null,
            canResubmit: false,
            resubmitDeadline: null,
            rounds: [],
            attachments: [],
            images: [],
            nextSteps: {
              instructions: 'Report to Main Hall at 9:30 am.',
              linkUrl: 'https://acme.example/briefing',
              revision: 1,
              postedAt: '2027-02-01T10:00:00.000Z',
              updatedAt: '2027-02-01T10:00:00.000Z',
              images: [],
            },
          },
        });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/drives/77']}>
        <AuthProvider>
          <Routes>
            <Route path="/drives/:driveId" element={<StudentDriveDetailPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Graduate Trainee')).toBeInTheDocument();
    expect(screen.getAllByText('Not announced yet')).toHaveLength(4);
    expect(screen.getByText('Report to Main Hall at 9:30 am.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /open link \(opens another website\)/i })).toHaveAttribute(
      'href',
      'https://acme.example/briefing',
    );
  });

  it('OfficerDriveDetailPage shows legacy warnings, default-checked Notify registered students, and demo upload note', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/config')) {
        return jsonRes({ demoMode: true, uploadsEnabled: false, emailEnabled: false });
      }
      if (url.includes('/api/auth/me')) {
        return jsonRes({
          user: {
            id: '2',
            name: 'Officer One',
            email: 'officer@fake.edu',
            role: 'admin',
            departmentId: null,
            mustChangePassword: false,
          },
          csrfToken: 'csrf-token',
        });
      }
      if (url.endsWith('/api/officer/departments')) {
        return jsonRes({ items: [{ id: 1, name: 'B.Sc. Computer Science (Unaided)', stream: 'unaided' }] });
      }
      if (url.includes('/api/officer/drives/77/applications')) {
        return jsonRes({ items: [] });
      }
      if (url.endsWith('/api/officer/drives/77')) {
        return jsonRes({
          drive: {
            id: '77',
            companyName: 'Legacy Corp',
            title: 'Legacy Role',
            description: null,
            location: null,
            packageDetails: null,
            cgpaNote: null,
            driveEmail: null,
            driveDate: '2027-03-01',
            deadline: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
            maxArrears: null,
            status: 'published',
            registrationType: 'in_portal',
            registrationUrl: null,
            companyLink: null,
            noLinkProvided: false,
            publishWarnings: [
              'Company / job description is required.',
              'Add an https:// company link or tick "No link provided".',
            ],
            matchingStudentCount: 5,
            consentedExportCount: 0,
            consentedMissingResumeCount: 0,
            departments: [{ id: 1, code: 'U-CS', name: 'B.Sc. Computer Science (Unaided)', stream: 'unaided' }],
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
      <MemoryRouter initialEntries={['/officer/drives/77']}>
        <AuthProvider>
          <Routes>
            <Route path="/officer/drives/:driveId" element={<OfficerDriveDetailPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(
      await screen.findByText(/Missing details \(existing drive stays editable\)/i),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Image uploads are unavailable in this demo.')).toHaveLength(2);
    expect(screen.getByRole('checkbox', { name: /notify registered students/i })).toBeChecked();
  });
});
