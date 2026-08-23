export type AllowedCallbackType = 'signup' | 'recovery';

export type AuthCallbackInput =
  | { ok: true; tokenHash: string; type: AllowedCallbackType }
  | { ok: false; reason: 'provider-error' | 'missing-token' | 'unsupported-type' };

export function parseAuthCallback(search: string): AuthCallbackInput {
  const params = new URLSearchParams(search);
  if (params.has('error')) return { ok: false, reason: 'provider-error' };

  const tokenHash = params.get('token_hash');
  if (!tokenHash) return { ok: false, reason: 'missing-token' };

  const rawType = params.get('type');
  if (rawType === 'email' || rawType === 'signup') {
    return { ok: true, tokenHash, type: 'signup' };
  }
  if (rawType === 'recovery') {
    return { ok: true, tokenHash, type: 'recovery' };
  }
  return { ok: false, reason: 'unsupported-type' };
}

export function callbackErrorMessage(reason: Extract<AuthCallbackInput, { ok: false }>['reason']): string {
  switch (reason) {
    case 'provider-error':
      return 'Liên kết xác thực không hợp lệ hoặc đã hết hạn.';
    case 'missing-token':
      return 'Không tìm thấy mã xác thực trong liên kết.';
    case 'unsupported-type':
      return 'Loại xác thực không được hỗ trợ.';
  }
}
