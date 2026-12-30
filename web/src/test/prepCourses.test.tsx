import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { OfficerPrepPage } from '../pages/OfficerPrepPage';
import { StudentPrepPage } from '../pages/StudentPrepPage';

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Course-wise preparation UI', () => {
  it('OfficerPrepPage assigns a new link to selected courses using Aided/Unaided groups', async () => {
    let postedBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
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
      if (url.includes('/api/officer/departments')) {
        return jsonRes({
          items: [
            { id: 1, name: 'B.Sc. Computer Science (Aided)', stream: 'aided' },
            { id: 2, name: 'B.Sc. Computer Science (Unaided)', stream: 'unaided' },
            { id: 3, name: 'B.Com. Banking & Insurance', stream: 'unaided' },
          ],
        });
      }
      if (url.includes('/api/prep') && init?.method === 'POST') {
        postedBody = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        return jsonRes(
          {
            material: {
              id: '50',
              title: postedBody.title,
              category: postedBody.category,
              contentUrl: postedBody.contentUrl,
              fileId: null,
              isFile: false,
              isAllCourses: postedBody.isAllCourses,
              departments: [{ id: 3, name: 'B.Com. Banking & Insurance', stream: 'unaided' }],
            },
          },
          201,
        );
      }
      if (url.includes('/api/prep')) {
        return jsonRes({
          items: [
            {
              id: '10',
              title: 'RBI KYC FAQs',
              category: 'technical',
              contentUrl: 'https://www.rbi.org.in/commonman/Upload/English/FAQs/PDFs/KYC09062025.pdf',
              fileId: null,
              isFile: false,
              isAllCourses: false,
              departments: [{ id: 3, name: 'B.Com. Banking & Insurance', stream: 'unaided' }],
            },
          ],
        });
      }
      return jsonRes({}, 404);
    });

    render(
      <MemoryRouter initialEntries={['/officer/prep']}>
        <AuthProvider>
          <OfficerPrepPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('RBI KYC FAQs')).toBeInTheDocument();
    expect(screen.getByText('B.Com. Banking & Insurance')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'RBI Banking Basics' } });
    fireEvent.change(screen.getByLabelText(/website url/i), {
      target: { value: 'https://www.rbi.org.in/financialeducation/Home.aspx' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Selected courses' }));
    expect(screen.getByText(/assign to courses/i)).toBeInTheDocument();
    fireEvent.click(screen.getByText('B.Com. Banking & Insurance', { selector: 'label span' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add resource' }));

    await waitFor(() => {
      expect(postedBody).toMatchObject({
        title: 'RBI Banking Basics',
        category: 'aptitude',
        isAllCourses: false,
        departmentIds: [3],
      });
    });
  });

  it('StudentPrepPage groups resources under For your course first, then For all courses, keeping tabs, search, and pagination working', async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('/api/auth/me')) {
        return jsonRes({
          user: {
            id: '1',
            name: 'Student One',
            email: 'student@fake.edu',
            role: 'student',
            departmentId: 2,
            mustChangePassword: false,
          },
          csrfToken: 'csrf-token',
        });
      }
      if (url.startsWith('/api/prep')) {
        const isPage2 = url.includes('page=2');
        return jsonRes({
          items: isPage2
            ? [
                {
                  id: '3',
                  title: 'HR Interview Questions and Answers (IndiaBIX)',
                  category: 'interview',
                  contentUrl: 'https://www.indiabix.com/hr-interview/questions-and-answers/',
                  fileId: null,
                  isFile: false,
                  isAllCourses: true,
                  createdAt: '2026-12-30T00:00:00Z',
                },
              ]
            : [
                {
                  id: '2',
                  title: 'Harvard CS50x — Intro to Computer Science (Full course)',
                  category: 'technical',
                  contentUrl: 'https://cs50.harvard.edu/x/',
                  fileId: null,
                  isFile: false,
                  isAllCourses: false,
                  createdAt: '2026-12-30T00:00:00Z',
                },
                {
                  id: '1',
                  title: 'Quantitative Aptitude Practice (IndiaBIX)',
                  category: 'aptitude',
                  contentUrl: 'https://www.indiabix.com/aptitude/questions-and-answers/',
                  fileId: null,
                  isFile: false,
                  isAllCourses: true,
                  createdAt: '2026-12-30T00:00:00Z',
                },
              ],
          pagination: { page: isPage2 ? 2 : 1, limit: 20, total: 3, totalPages: 2 },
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

    const courseHeading = await screen.findByRole('heading', { name: 'For your course' });
    const allHeading = screen.getByRole('heading', { name: 'For all courses' });
    expect(courseHeading.compareDocumentPosition(allHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(
      screen.getByText('Harvard CS50x — Intro to Computer Science (Full course)'),
    ).toBeInTheDocument();
    expect(screen.getByText('Quantitative Aptitude Practice (IndiaBIX)')).toBeInTheDocument();

    // Pagination still works
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(
      await screen.findByText('HR Interview Questions and Answers (IndiaBIX)'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'For your course' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'For all courses' })).toBeInTheDocument();
    expect(requestedUrls.some((u) => u.includes('page=2'))).toBe(true);

    // Switching category resets back to page 1
    fireEvent.click(screen.getByRole('button', { name: 'Technical' }));
    await waitFor(() => {
      expect(
        requestedUrls.some((u) => u.includes('page=1') && u.includes('category=technical')),
      ).toBe(true);
    });

    // Searching resets back to page 1 with query
    fireEvent.change(screen.getByLabelText(/search preparation resources/i), {
      target: { value: 'cs50' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes('page=1') && u.includes('q=cs50'))).toBe(true);
    });
  });
});
