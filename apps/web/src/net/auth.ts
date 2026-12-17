import { startAuthentication, startRegistration, browserSupportsWebAuthn } from '@simplewebauthn/browser';
import { api, User } from './api';

export const passkeysSupported = () => browserSupportsWebAuthn();

export async function me(): Promise<User> {
  return (await api<{ user: User }>('GET', '/api/auth/me')).user;
}

export async function signInWithPasskey(): Promise<User> {
  const { flow, options } = await api<{ flow: string; options: Parameters<typeof startAuthentication>[0]['optionsJSON'] }>('POST', '/api/auth/passkey-login/options', {});
  const response = await startAuthentication({ optionsJSON: options });
  await api('POST', '/api/auth/passkey-login', { flow, response });
  return me();
}

export async function addPasskey(name: string): Promise<void> {
  const options = await api<Parameters<typeof startRegistration>[0]['optionsJSON']>('POST', '/api/auth/passkeys/options', {});
  const response = await startRegistration({ optionsJSON: options });
  await api('POST', '/api/auth/passkeys', { response, name });
}

/** Friendlier text for WebAuthn errors (cancelled prompts are the common case). */
export function passkeyError(e: unknown): string {
  const err = e as Error & { name?: string };
  if (err.name === 'NotAllowedError' || err.name === 'AbortError') return 'The passkey prompt was closed or timed out.';
  if (err.name === 'InvalidStateError') return 'This device already has a passkey for your account.';
  return err.message;
}
