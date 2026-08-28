export type AllowedCallbackType = 'signup' | 'recovery';

export type AuthCallbackInput =
  | { ok: true; tokenHash?: string; code?: string; type: AllowedCallbackType }
  | { ok: false; reason: 'provider-error' | 'missing-token' | 'unsupported-type' };

export function parseAuthCallback(search: string): AuthCallbackInput {
  const params = new URLSearchParams(search);
  if (params.has('error')) return { ok: false, reason: 'provider-error' };

  const tokenHash = params.get('token_hash');
  const code = params.get('code');

  if (!tokenHash && !code) return { ok: false, reason: 'missing-token' };

  const rawType = params.get('type');
  let type: AllowedCallbackType = 'signup';

  if (rawType) {
    if (rawType === 'email' || rawType === 'signup') {
      type = 'signup';
    } else if (rawType === 'recovery') {
      type = 'recovery';
    } else {
      return { ok: false, reason: 'unsupported-type' };
    }
  } else if (code) {
    // PKCE code flow default type
    type = 'signup';
  } else {
    return { ok: false, reason: 'missing-token' };
  }

  if (code) {
    return { ok: true, code, type };
  }
  return { ok: true, tokenHash: tokenHash!, type };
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
