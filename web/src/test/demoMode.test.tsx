import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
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

describe('Demo mode UI flags', () => {
  it('shows demo banner and disables I have submitted when uploads are off', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/config')) {
        return jsonRes({ demoMode: true, uploadsEnabled: false, emailEnabled: false });
      }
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
      if (url.endsWith('/api/student/drives/20')) {
        return jsonRes({
          drive: {
            id: '20',
            title: 'Frontend Developer Intern',
            description: 'Fake demo company-form drive.',
            location: 'Bengaluru',
            packageDetails: '25,000 / month',
            driveEmail: null,
            driveDate: '2027-03-01',
            deadline: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
            maxArrears: null,
            status: 'published',
            registrationType: 'company_form',
            registrationUrl: 'https://skyline.example/apply',
            isOpen: true,
            companyName: 'Skyline Tech (Fake)',
            companyWebsite: null,
            applicationId: null,
            applicationStatus: null,
            shareConsent: false,
            formStatus: null,
            formProofFileId: null,
            formRejectionReason: null,
            formSubmittedAt: null,
            formReviewedAt: null,
            canResubmit: true,
            resubmitDeadline: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
            rounds: [],
            attachments: [],
          },
        });
      }
      return jsonRes({}, 404);
    });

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
      await screen.findByText(/Demo site — fake data only/i),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/Screenshot uploads are disabled in this demo/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'I have submitted' })).toBeDisabled();
  });
});
