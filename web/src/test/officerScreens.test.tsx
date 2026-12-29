import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { DepartmentStreamPicker } from '../components/DepartmentStreamPicker';
import { formatCourseStandalone } from '../lib/courses';
import { OfficerCompaniesPage } from '../pages/OfficerCompaniesPage';
import { OfficerDriveDetailPage } from '../pages/OfficerDriveDetailPage';
import { OfficerResultsPage } from '../pages/OfficerResultsPage';
import { OfficerStudentsPage } from '../pages/OfficerStudentsPage';

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mockOfficerAuth(url: string): Response | null {
  if (url.includes('/api/auth/me')) {
    return jsonRes({
      user: {
        id: '2',
        name: 'Nandini Rao',
        email: 'officer1@campus-fake.edu',
        role: 'admin',
        departmentId: null,
        mustChangePassword: false,
      },
      csrfToken: 'csrf-officer',
    });
  }
  return null;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Officer screens (Phase 6 part 2)', () => {
  it('OfficerDriveDetailPage confirms before publishing a draft drive', async () => {
    let publishCalls = 0;
    let status: 'draft' | 'published' = 'draft';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const auth = mockOfficerAuth(url);
      if (auth) return auth;

      if (url.endsWith('/api/officer/departments')) {
        return jsonRes({
          items: [
            { id: 1, code: 'A-CS', name: 'B.Sc. Computer Science (Aided)', stream: 'aided' },
            { id: 2, code: 'U-CS', name: 'B.Sc. Computer Science (Unaided)', stream: 'unaided' },
          ],
        });
      }
      if (url.endsWith('/api/officer/drives/10') && (!init?.method || init.method === 'GET')) {
        return jsonRes({
          drive: {
            id: '10',
            companyName: 'Zenith Softworks',
            title: 'Engineer',
            description: null,
            location: 'Bengaluru',
            packageDetails: '8 LPA',
            driveEmail: null,
            driveDate: '2027-02-15',
            deadline: '2027-02-05T17:00:00Z',
            maxArrears: 0,
            status,
            matchingStudentCount: 0,
            departments: [{ id: 2, code: 'U-CS', name: 'B.Sc. Computer Science (Unaided)', stream: 'unaided' }],
            batchYears: [2026],
            rounds: [{ id: '1', roundNo: 1, name: 'Test', isFinal: true }],
            attachments: [],
          },
        });
      }
      if (url.includes('/api/officer/drives/10/applications')) {
        return jsonRes({ items: [] });
      }
      if (url.endsWith('/api/officer/drives/10/status') && init?.method === 'POST') {
        publishCalls += 1;
        status = 'published';
        return jsonRes({ drive: { id: '10', status: 'published' } });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/officer/drives/10']}>
        <AuthProvider>
          <Routes>
            <Route path="/officer/drives/:driveId" element={<OfficerDriveDetailPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    const publishBtn = await screen.findByRole('button', { name: 'Publish drive' });
    fireEvent.click(publishBtn);
    expect(publishCalls).toBe(0);
    expect(screen.getByText(/students in other departments will not see it/i)).toBeInTheDocument();
    expect(screen.getByText(/0 active students currently match/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm publish' }));
    expect(await screen.findByText(/drive published/i)).toBeInTheDocument();
    expect(publishCalls).toBe(1);
  });

  it('OfficerStudentsPage previews CSV errors before allowing confirm', async () => {
    let confirmCalls = 0;
    let returnBad = true;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const auth = mockOfficerAuth(url);
      if (auth) return auth;

      if (url.startsWith('/api/officer/students?')) {
        return jsonRes({
          items: [],
          pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
        });
      }
      if (url.endsWith('/api/officer/students/import/preview')) {
        if (returnBad) {
          return jsonRes({
            totalRows: 1,
            validCount: 0,
            errorCount: 1,
            canConfirm: false,
            validRows: [],
            errors: [{ rowNumber: 2, field: 'email', message: 'Duplicate email' }],
          });
        }
        return jsonRes({
          totalRows: 1,
          validCount: 1,
          errorCount: 0,
          canConfirm: true,
          validRows: [
            {
              rowNumber: 2,
              name: 'New Student',
              email: 'new@fake.edu',
              registerNo: '2026CSE999',
              courseName: 'B.Sc. Computer Science',
              stream: 'unaided',
              batchYear: 2026,
              cgpa: 8.5,
              arrears: 0,
            },
          ],
          errors: [],
        });
      }
      if (url.endsWith('/api/officer/students/import/confirm') && init?.method === 'POST') {
        confirmCalls += 1;
        return jsonRes({ importedCount: 1 }, 201);
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/officer/students']}>
        <AuthProvider>
          <OfficerStudentsPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    const sampleLink = await screen.findByRole('link', { name: 'Download sample CSV' });
    expect(sampleLink).toHaveAttribute('href', '/sample_students.csv');
    expect(sampleLink).toHaveAttribute('download', 'sample_students.csv');

    const fileInput = screen.getByLabelText(/student csv file/i);
    const csv = new File(['name,email'], 'students.csv', { type: 'text/csv' });
    fireEvent.change(fileInput, { target: { files: [csv] } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview CSV' }));

    expect(await screen.findByText('Duplicate email')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /import 1 student/i })).not.toBeInTheDocument();
    expect(confirmCalls).toBe(0);

    returnBad = false;
    fireEvent.click(screen.getByRole('button', { name: 'Preview CSV' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Import 1 student' }));
    expect(confirmCalls).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm import' }));
    expect(await screen.findByText('Imported 1 student accounts.')).toBeInTheDocument();
    expect(confirmCalls).toBe(1);
  });

  it('OfficerResultsPage previews mismatches and missing active applicants, and confirms before saving', async () => {
    let confirmCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const auth = mockOfficerAuth(url);
      if (auth) return auth;

      if (url.startsWith('/api/officer/drives?')) {
        return jsonRes({
          items: [{ id: '10', companyName: 'Zenith', title: 'SDE', status: 'published' }],
        });
      }
      if (url.endsWith('/api/officer/drives/10')) {
        return jsonRes({
          drive: { rounds: [{ id: '1', roundNo: 1, name: 'Test', isFinal: true }] },
        });
      }
      if (url.includes('/api/officer/drives/10/applications')) {
        return jsonRes({ items: [] });
      }
      if (url.endsWith('/results/preview')) {
        return jsonRes({
          totalRows: 1,
          matchedCount: 1,
          mismatchCount: 0,
          canConfirm: true,
          matches: [
            {
              rowNumber: 2,
              registerNo: '2026CSE001',
              studentName: 'Ananya',
              outcome: 'cleared',
              currentStatus: 'registered',
              projectedStatus: 'selected',
            },
          ],
          mismatches: [],
          missingActiveApplicants: [
            {
              applicationId: '2',
              registerNo: '2026CSE002',
              studentName: 'Rohan',
              currentStatus: 'registered',
            },
          ],
        });
      }
      if (url.endsWith('/results/confirm') && init?.method === 'POST') {
        confirmCalls += 1;
        return jsonRes({ savedCount: 1 });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/officer/results']}>
        <AuthProvider>
          <OfficerResultsPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    const fileInput = await screen.findByLabelText(/results csv file/i);
    await waitFor(() => {
      expect(screen.getByRole('option', { name: /round 1: test/i })).toBeInTheDocument();
    });

    fireEvent.change(fileInput, {
      target: { files: [new File(['register_no,outcome'], 'r1.csv', { type: 'text/csv' })] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Preview results' }));

    expect(await screen.findByText(/registered → selected/i)).toBeInTheDocument();
    expect(screen.getByText(/2026CSE002 \(Rohan\)/i)).toBeInTheDocument();
    expect(confirmCalls).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Save 1 results' }));
    expect(confirmCalls).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm save' }));
    expect(await screen.findByText('Saved 1 round results.')).toBeInTheDocument();
    expect(confirmCalls).toBe(1);
  });

  it('OfficerCompaniesPage creates a company with short dismissible message', async () => {
    const items = [{ id: '1', name: 'Existing Co', website: null, driveCount: 1 }];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const auth = mockOfficerAuth(url);
      if (auth) return auth;

      if (url.startsWith('/api/officer/companies?') && (!init?.method || init.method === 'GET')) {
        return jsonRes({
          items,
          pagination: { page: 1, limit: 20, total: items.length, totalPages: 1 },
        });
      }
      if (url.endsWith('/api/officer/companies') && init?.method === 'POST') {
        items.push({ id: '2', name: 'Nova Labs', website: null, driveCount: 0 });
        return jsonRes({ company: items[1] }, 201);
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/officer/companies']}>
        <AuthProvider>
          <OfficerCompaniesPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    fireEvent.change(await screen.findByLabelText(/company name/i), {
      target: { value: 'Nova Labs' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add company' }));
    expect(await screen.findByText('Company added.')).toBeInTheDocument();

    // Officer name container stays hidden below xl (1280px) and strictly truncates so it never overlaps Prep
    const userInfo = screen.getByTestId('header-user-info');
    expect(userInfo.className).toContain('hidden');
    expect(userInfo.className).toContain('xl:block');
    expect(userInfo.className).toContain('min-w-0');
    expect(userInfo.className).toContain('overflow-hidden');
    expect(userInfo.className).toContain('max-w-[12rem]');
    const nav = screen.getByRole('navigation', { name: /primary navigation/i });
    expect(nav.className).toContain('shrink-0');
    const navLinks = nav.querySelectorAll('a');
    for (const link of navLinks) {
      expect(link.className).toContain('whitespace-nowrap');
    }
  });

  it('DepartmentStreamPicker groups Aided and Unaided courses showing only clean course names without codes or stream suffixes', () => {
    function Harness() {
      const [selected, setSelected] = useState<number[]>([]);
      return (
        <div>
          <span data-testid="selected-count">{selected.join(',')}</span>
          <DepartmentStreamPicker
            departments={[
              { id: 1, code: 'A-BIOC', name: 'B.Sc. Biochemistry', stream: 'aided' },
              { id: 2, code: 'A-CS', name: 'B.Sc. Computer Science (Aided)', stream: 'aided' },
              { id: 3, code: 'U-CS', name: 'B.Sc. Computer Science (Unaided)', stream: 'unaided' },
              { id: 4, code: 'U-BCA', name: 'BCA', stream: 'unaided' },
            ]}
            selectedIds={selected}
            onChange={setSelected}
          />
        </div>
      );
    }

    render(<Harness />);
    expect(screen.getByText(/^Aided \(0\/2 selected\)$/i)).toBeInTheDocument();
    expect(screen.getByText(/^Unaided \(0\/2 selected\)$/i)).toBeInTheDocument();

    // Only clean course names shown — no codes in brackets, no "(Aided)"/"(Unaided)" suffixes
    expect(screen.getByText('B.Sc. Biochemistry')).toBeInTheDocument();
    expect(screen.getAllByText('B.Sc. Computer Science')).toHaveLength(2);
    expect(screen.queryByText(/A-CS|U-CS|A-BIOC|U-BCA/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\(Aided\)|\(Unaided\)/i)).not.toBeInTheDocument();

    // Standalone formatting keeps Aided/Unaided visible for CS
    expect(
      formatCourseStandalone({ name: 'B.Sc. Computer Science', stream: 'aided' }),
    ).toBe('B.Sc. Computer Science (Aided)');
    expect(
      formatCourseStandalone({ name: 'B.Sc. Computer Science', stream: 'unaided' }),
    ).toBe('B.Sc. Computer Science (Unaided)');
    expect(
      formatCourseStandalone({ name: 'B.Sc. Biochemistry', stream: 'aided' }),
    ).toBe('B.Sc. Biochemistry');

    fireEvent.click(screen.getByRole('button', { name: 'Select all aided' }));
    expect(screen.getByTestId('selected-count')).toHaveTextContent('1,2');
    expect(screen.getByText(/^Aided \(2\/2 selected\)$/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Select all unaided' }));
    expect(screen.getByTestId('selected-count')).toHaveTextContent('1,2,3,4');

    fireEvent.click(screen.getByRole('button', { name: 'Clear aided' }));
    expect(screen.getByTestId('selected-count')).toHaveTextContent('3,4');
  });

  it('OfficerDriveDetailPage warns how many consenting students have no resume for ZIP export', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      const auth = mockOfficerAuth(url);
      if (auth) return auth;

      if (url.endsWith('/api/officer/departments')) {
        return jsonRes({ items: [] });
      }
      if (url.endsWith('/api/officer/drives/10')) {
        return jsonRes({
          drive: {
            id: '10',
            companyName: 'Zenith Softworks',
            title: 'Engineer',
            description: null,
            location: 'Bengaluru',
            packageDetails: '8 LPA',
            driveEmail: null,
            driveDate: '2027-02-15',
            deadline: '2027-02-05T17:00:00Z',
            maxArrears: 0,
            status: 'published',
            registrationType: 'in_portal',
            registrationUrl: null,
            matchingStudentCount: 5,
            consentedExportCount: 3,
            consentedMissingResumeCount: 2,
            departments: [],
            batchYears: [2026],
            rounds: [],
            attachments: [],
          },
        });
      }
      if (url.includes('/api/officer/drives/10/applications')) {
        return jsonRes({ items: [] });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/officer/drives/10']}>
        <AuthProvider>
          <Routes>
            <Route path="/officer/drives/:driveId" element={<OfficerDriveDetailPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(
      await screen.findByText(/2 students have no resume uploaded and will be left out of the ZIP\./i),
    ).toBeInTheDocument();
  });
});
