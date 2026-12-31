import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { OfficerDeletedItemsPage } from '../pages/OfficerDeletedItemsPage';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('OfficerDeletedItemsPage', () => {
  it('lists deleted placement items, confirms restore, and shows conflict error cleanly', async () => {
    let restoreAttempt = 0;
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/config')) {
        return jsonResponse({ demoMode: false, uploadsEnabled: true, emailEnabled: true });
      }
      if (url.endsWith('/api/auth/me')) {
        return jsonResponse({
          user: {
            id: '1',
            name: 'Officer Test',
            email: 'officer@fake.edu',
            role: 'admin',
            departmentId: null,
            mustChangePassword: false,
            mfaEnabled: true,
          },
          csrfToken: 'csrf-1',
          mfaRequired: false,
          mfaEnrolled: true,
        });
      }
      if (url.endsWith('/api/officer/deleted')) {
        return jsonResponse({
          companies: [{ id: '10', name: 'OldCorp', website: null, deletedAt: '2026-12-30T10:00:00Z' }],
          drives: [],
          rounds: [],
          results: [],
          prepMaterials: [],
        });
      }
      if (url.endsWith('/api/officer/companies/10/restore') && init?.method === 'POST') {
        restoreAttempt += 1;
        if (restoreAttempt === 1) {
          return jsonResponse({ error: 'An active company with that name already exists.' }, 409);
        }
        return jsonResponse({ message: 'Company restored.' });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    render(
      <MemoryRouter>
        <AuthProvider>
          <OfficerDeletedItemsPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('OldCorp')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /^restore$/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm restore/i }));

    await waitFor(() => {
      expect(screen.getByText(/active company with that name already exists/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /confirm restore/i }));
    await waitFor(() => {
      expect(screen.getByText('Company restored.')).toBeInTheDocument();
    });
  });
});
