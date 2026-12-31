import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { MfaSetupPage } from '../pages/MfaSetupPage';
import { MfaVerifyPage } from '../pages/MfaVerifyPage';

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

describe('Two-step login UI', () => {
  it('MfaSetupPage renders QR code, confirms 6-digit code, and shows recovery codes once before continuing', async () => {
    globalThis.fetch = vi.fn(async (input) => {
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
            mfaEnabled: false,
          },
          csrfToken: 'csrf-1',
          mfaRequired: true,
          mfaEnrolled: false,
        });
      }
      if (url.endsWith('/api/auth/mfa/setup/start')) {
        return jsonResponse({
          otpauthUri: 'otpauth://totp/test',
          manualKey: 'JBSWY3DPEHPK3PXP',
          qrDataUrl: 'data:image/png;base64,AAAA',
        });
      }
      if (url.endsWith('/api/auth/mfa/setup/confirm')) {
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
          csrfToken: 'csrf-2',
          recoveryCodes: ['ABCD-1234', 'EFGH-5678'],
        });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    render(
      <MemoryRouter initialEntries={['/mfa-setup']}>
        <AuthProvider>
          <Routes>
            <Route path="/mfa-setup" element={<MfaSetupPage />} />
            <Route path="/officer" element={<div>Officer Workspace</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByAltText(/authenticator app qr code/i)).toBeInTheDocument();
    });
    expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/6-digit code/i), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /verify and enable/i }));

    await waitFor(() => {
      expect(screen.getByText('ABCD-1234')).toBeInTheDocument();
      expect(screen.getByText('EFGH-5678')).toBeInTheDocument();
    });

    const continueBtn = screen.getByRole('button', { name: /continue to workspace/i });
    expect(continueBtn).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /saved these recovery codes/i }));
    expect(continueBtn).toBeEnabled();
    fireEvent.click(continueBtn);

    await waitFor(() => {
      expect(screen.getByText('Officer Workspace')).toBeInTheDocument();
    });
  });

  it('MfaVerifyPage switches between authenticator code and recovery code', async () => {
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/config')) {
        return jsonResponse({ demoMode: false, uploadsEnabled: true, emailEnabled: true });
      }
      if (url.endsWith('/api/auth/me')) {
        return jsonResponse({
          user: {
            id: '2',
            name: 'SA Test',
            email: 'sa@fake.edu',
            role: 'super_admin',
            departmentId: null,
            mustChangePassword: false,
            mfaEnabled: true,
          },
          csrfToken: 'csrf-1',
          mfaRequired: true,
          mfaEnrolled: true,
        });
      }
      if (url.endsWith('/api/auth/mfa/verify')) {
        return jsonResponse({
          user: {
            id: '2',
            name: 'SA Test',
            email: 'sa@fake.edu',
            role: 'super_admin',
            departmentId: null,
            mustChangePassword: false,
            mfaEnabled: true,
          },
          csrfToken: 'csrf-2',
          usedRecoveryCode: true,
          remainingRecoveryCodes: 9,
        });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    render(
      <MemoryRouter initialEntries={['/mfa-verify']}>
        <AuthProvider>
          <Routes>
            <Route path="/mfa-verify" element={<MfaVerifyPage />} />
            <Route path="/admin" element={<div>Admin Workspace</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/6-digit authenticator code/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /use a recovery code instead/i }));
    fireEvent.change(screen.getByLabelText(/one-time recovery code/i), {
      target: { value: 'ABCD-1234' },
    });
    fireEvent.click(screen.getByRole('button', { name: /verify and sign in/i }));

    await waitFor(() => {
      expect(screen.getByText('Admin Workspace')).toBeInTheDocument();
    });
  });
});
