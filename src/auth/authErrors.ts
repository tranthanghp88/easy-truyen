export type AuthErrorCode =
  | 'invalid-credentials'
  | 'email-not-confirmed'
  | 'email-already-registered'
  | 'weak-password'
  | 'rate-limited'
  | 'expired-link'
  | 'network'
  | 'configuration'
  | 'unknown';

export interface AuthUiError {
  code: AuthErrorCode;
  message: string;
}

export function isAccountEnumerationError(error: AuthUiError): boolean {
  return error.code === 'invalid-credentials';
}

export function mapAuthError(error: unknown): AuthUiError {
  if (!error) {
    return { code: 'unknown', message: 'Đã xảy ra lỗi không xác định. Vui lòng thử lại sau.' };
  }

  // Handle configuration error directly
  if (error instanceof Error && error.message === 'configuration_missing') {
    return {
      code: 'configuration',
      message: 'Tính năng đăng nhập chưa được cấu hình trên hệ thống.',
    };
  }

  if (error instanceof Error && (
    error.message === 'missing_callback_state' ||
    error.message === 'invalid_or_expired_callback' ||
    error.message === 'unsupported-type'
  )) {
    return {
      code: 'expired-link',
      message: error.message === 'unsupported-type'
        ? 'Loại xác thực không được hỗ trợ.'
        : 'Liên kết xác thực đã hết hạn hoặc không hợp lệ. Vui lòng yêu cầu một liên kết mới.',
    };
  }

  const err = error as { message?: string; status?: number; code?: string };
  const message = err.message || '';
  const status = err.status;
  const dbCode = err.code;

  // 1. Network / connection errors
  if (
    message.includes('fetch') ||
    message.includes('Failed to fetch') ||
    message.includes('NetworkError') ||
    status === 0
  ) {
    return {
      code: 'network',
      message: 'Không thể kết nối tới máy chủ. Vui lòng kiểm tra kết nối mạng của bạn.',
    };
  }

  if (
    message.includes('Invalid login credentials') ||
    message.includes('invalid_grant') ||
    message.includes('User not found') ||
    message.includes('user_not_found') ||
    message.includes('user-not-found')
  ) {
    return {
      code: 'invalid-credentials',
      message: 'Email hoặc mật khẩu không chính xác.',
    };
  }

  if (message.includes('Email not confirmed') || message.includes('Email link is invalid or expired')) {
    return {
      code: 'email-not-confirmed',
      message: 'Email chưa được xác nhận hoặc liên kết không hợp lệ. Vui lòng kiểm tra hộp thư của bạn.',
    };
  }

  if (message.includes('User already registered') || message.includes('already exists')) {
    return {
      code: 'email-already-registered',
      message: 'Email này đã được sử dụng để đăng ký tài khoản khác.',
    };
  }

  if (message.includes('Signup requires a valid password') || message.includes('should be at least') || message.includes('password_too_weak')) {
    return {
      code: 'weak-password',
      message: 'Mật khẩu quá yếu. Vui lòng nhập mật khẩu có độ dài tối thiểu 8 ký tự.',
    };
  }

  if (status === 429 || message.includes('rate limit') || message.includes('Rate limit exceeded')) {
    return {
      code: 'rate-limited',
      message: 'Yêu cầu quá nhanh. Vui lòng đợi vài phút trước khi thử lại.',
    };
  }

  if (message.includes('Token has expired') || message.includes('expired') || dbCode === '22008') {
    return {
      code: 'expired-link',
      message: 'Liên kết xác thực đã hết hạn hoặc đã được sử dụng. Vui lòng yêu cầu một liên kết mới.',
    };
  }

  // Generic unknown error - NEVER return raw messages to UI to prevent token leaks
  return {
    code: 'unknown',
    message: 'Đã xảy ra lỗi không xác định trong quá trình xác thực. Vui lòng thử lại sau.',
  };
}
