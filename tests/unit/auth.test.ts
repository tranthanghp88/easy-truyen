import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAccountEnumerationError, mapAuthError } from '../../src/auth/authErrors';
import { isSupabaseConfigured, parseInitialCallbackState } from '../../src/lib/supabase';
import { callbackErrorMessage, parseAuthCallback } from '../../src/auth/authCallback';

// 1. Config & Client Initialization Tests
test('supabase client - checks configuration flag type', () => {
  assert.strictEqual(typeof isSupabaseConfigured, 'boolean');
});

test('authErrors - maps user-not-found to invalid credentials to prevent scanning', () => {
  const errors = [
    { message: 'User not found', status: 400 },
    { message: 'user_not_found', status: 400 },
    { message: 'user-not-found', status: 400 },
  ];
  for (const err of errors) {
    const mapped = mapAuthError(err);
    assert.strictEqual(mapped.code, 'invalid-credentials');
    assert.match(mapped.message, /Email hoặc mật khẩu không chính xác/);
  }
});

test('authErrors - maps rate limit errors', () => {
  const errorObj = { message: 'Rate limit exceeded', status: 429 };
  const mapped = mapAuthError(errorObj);
  assert.strictEqual(mapped.code, 'rate-limited');
  assert.match(mapped.message, /Yêu cầu quá nhanh/);
});

test('authErrors - maps network errors', () => {
  const errorObj = new Error('Failed to fetch');
  const mapped = mapAuthError(errorObj);
  assert.strictEqual(mapped.code, 'network');
  assert.match(mapped.message, /Không thể kết nối/);
});

test('authErrors - maps missing configuration error', () => {
  const errorObj = new Error('configuration_missing');
  const mapped = mapAuthError(errorObj);
  assert.strictEqual(mapped.code, 'configuration');
  assert.match(mapped.message, /chưa được cấu hình/);
});

test('authErrors - handles unknown database and server errors without leaking information', () => {
  const errorObj = { message: 'Internal server error 500', code: 'P0001' };
  const mapped = mapAuthError(errorObj);
  assert.strictEqual(mapped.code, 'unknown');
  assert.match(mapped.message, /lỗi không xác định/);
  assert.doesNotMatch(mapped.message, /Internal/);
});

test('authErrors - maps email confirmation links correctly', () => {
  const errorObj = { message: 'Email not confirmed yet', status: 400 };
  const mapped = mapAuthError(errorObj);
  assert.strictEqual(mapped.code, 'email-not-confirmed');
  assert.match(mapped.message, /Email chưa được xác nhận/);
});

test('authErrors - maps weak password error correctly', () => {
  const errorObj = { message: 'Signup requires a valid password: should be at least 8 characters', status: 400 };
  const mapped = mapAuthError(errorObj);
  assert.strictEqual(mapped.code, 'weak-password');
  assert.match(mapped.message, /Mật khẩu quá yếu/);
});

test('authErrors - maps expired links', () => {
  const errorObj = { message: 'Token has expired', status: 400 };
  const mapped = mapAuthError(errorObj);
  assert.strictEqual(mapped.code, 'expired-link');
  assert.match(mapped.message, /Liên kết xác thực đã hết hạn/);
});

test('password reset only masks account-enumeration failures', () => {
  assert.equal(isAccountEnumerationError(mapAuthError({ message: 'User not found' })), true);
  assert.equal(isAccountEnumerationError(mapAuthError(new Error('Failed to fetch'))), false);
  assert.equal(isAccountEnumerationError(mapAuthError({ message: 'Internal server error' })), false);
  assert.equal(isAccountEnumerationError(mapAuthError({ message: 'Rate limit exceeded', status: 429 })), false);
});

test('auth callback parser accepts only signup/email and recovery', () => {
  assert.deepEqual(parseAuthCallback('?token_hash=a&type=signup'), { ok: true, tokenHash: 'a', type: 'signup' });
  assert.deepEqual(parseAuthCallback('?token_hash=b&type=email'), { ok: true, tokenHash: 'b', type: 'signup' });
  assert.deepEqual(parseAuthCallback('?token_hash=c&type=recovery'), { ok: true, tokenHash: 'c', type: 'recovery' });
  assert.deepEqual(parseAuthCallback('?token_hash=d&type=email_change'), { ok: false, reason: 'unsupported-type' });
});

test('auth callback parser rejects provider errors and missing credentials without echoing URL text', () => {
  assert.deepEqual(parseAuthCallback('?error=denied&error_description=attacker-text'), { ok: false, reason: 'provider-error' });
  assert.deepEqual(parseAuthCallback('?type=signup'), { ok: false, reason: 'missing-token' });
  assert.doesNotMatch(callbackErrorMessage('provider-error'), /attacker-text/);
});

test('initial callback parser captures intent without retaining implicit credentials', () => {
  assert.deepEqual(
    parseInitialCallbackState({ pathname: '/auth/callback', search: '?code=pkce&type=recovery', hash: '' }),
    { hasIntent: true, type: 'recovery', code: 'pkce', tokenHash: null, error: null },
  );
  const implicit = parseInitialCallbackState({
    pathname: '/auth/callback',
    search: '?type=signup',
    hash: '#access_token=secret&refresh_token=secret2',
  });
  assert.equal(implicit.hasIntent, true);
  assert.equal(implicit.type, 'signup');
  assert.equal(JSON.stringify(implicit).includes('secret'), false);
});
