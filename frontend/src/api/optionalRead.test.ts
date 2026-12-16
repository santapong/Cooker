import { afterEach, expect, it, vi } from 'vitest';
import { triggerSignIn } from '../auth/OIDCProvider';
import { get, getOptional } from './client';

vi.mock('../auth/OIDCProvider', () => ({ getAccessToken: () => 'fixture', triggerSignIn: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('denies optional storage without interrupting the graph and keeps MFA for an explicit retry', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(
    { error: 'mfa_required', acr_values: ['step-up'] }, { status: 403 },
  )));
  await expect(getOptional('/admin/system/storage')).rejects.toMatchObject({ status: 403 });
  expect(triggerSignIn).not.toHaveBeenCalled();
  await expect(get('/admin/system/storage')).rejects.toThrow('MFA required');
  expect(triggerSignIn).toHaveBeenCalledWith({ acrValues: 'step-up' });
});
