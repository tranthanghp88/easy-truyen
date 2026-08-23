import React, { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { AuthShell } from '../components/AuthShell';

export const SignUpPage: React.FC = () => {
  const { signUp, status, error, clearError } = useAuth();
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [signupSuccess, setSignupSuccess] = useState(false);

  const navigate = useNavigate();

  // Redirect if already authenticated
  useEffect(() => {
    if (status === 'authenticated') {
      navigate('/', { replace: true });
    }
  }, [status, navigate]);

  // Clear errors on enter/exit
  useEffect(() => {
    clearError();
    return () => clearError();
  }, [clearError]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    if (!email.trim() || !password.trim()) {
      setActionError('Vui lòng điền đầy đủ các thông tin bắt buộc.');
      return;
    }

    if (password.length < 8) {
      setActionError('Mật khẩu phải có độ dài tối thiểu 8 ký tự.');
      return;
    }

    if (password !== confirmPassword) {
      setActionError('Mật khẩu xác nhận không khớp.');
      return;
    }

    setLoading(true);
    setActionError(null);

    const result = await signUp({
      email,
      password,
      displayName: displayName.trim() || undefined,
    });

    if (result.success) {
      setSignupSuccess(true);
    } else if (result.error) {
      setActionError(result.error.message);
    }
    setLoading(false);
  };

  const isConfigUnavailable = status === 'config-unavailable';

  return (
    <AuthShell
      title="Đăng ký tài khoản"
      subtitle={isConfigUnavailable ? 'Đăng ký tạm thời không khả dụng.' : 'Tạo tài khoản để đồng bộ tiến độ đọc trên mọi thiết bị.'}
    >
      {isConfigUnavailable ? (
        <div className="auth-alert auth-alert-danger">
          Chế độ đăng ký chưa được cấu hình.
          <div style={{ marginTop: '16px', textAlign: 'center' }}>
            <Link to="/" className="auth-link">Về Trang chủ</Link>
          </div>
        </div>
      ) : signupSuccess ? (
        <div className="auth-form">
          <div className="auth-alert auth-alert-success" role="status">
            Đăng ký thành công! Một thư xác nhận đã được gửi đến địa chỉ <strong>{email}</strong>. Vui lòng kiểm tra hộp thư (và mục thư rác) để kích hoạt tài khoản.
          </div>
          <div className="auth-footer-links" style={{ marginTop: '12px' }}>
            <Link to="/dang-nhap" className="auth-button" style={{ color: '#fff', textDecoration: 'none' }}>
              Đi tới Đăng nhập
            </Link>
            <Link to="/" className="auth-link">
              Quay lại Trang chủ
            </Link>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="auth-form" noValidate>
          {(actionError || error) && (
            <div className="auth-alert auth-alert-danger" role="alert">
              {actionError || error?.message}
            </div>
          )}

          <div className="auth-group">
            <label htmlFor="email">Email *</label>
            <input
              id="email"
              type="email"
              className="auth-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nhap@email.cua.ban"
              autoComplete="email"
              disabled={loading}
              required
            />
          </div>

          <div className="auth-group">
            <label htmlFor="displayName">Tên hiển thị</label>
            <input
              id="displayName"
              type="text"
              className="auth-input"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Tên của bạn"
              autoComplete="name"
              disabled={loading}
            />
          </div>

          <div className="auth-group">
            <label htmlFor="password">Mật khẩu *</label>
            <div className="auth-input-wrapper">
              <input
                id="password"
                type={showPassword ? 'text' : 'password'}
                className="auth-input auth-input-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Tối thiểu 8 ký tự"
                autoComplete="new-password"
                disabled={loading}
                required
              />
              <button
                type="button"
                className="password-toggle-btn"
                onClick={() => setShowPassword(!showPassword)}
                aria-pressed={showPassword}
                aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiển thị mật khẩu'}
              >
                {showPassword ? 'Ẩn' : 'Hiện'}
              </button>
            </div>
          </div>

          <div className="auth-group">
            <label htmlFor="confirmPassword">Xác nhận mật khẩu *</label>
            <input
              id="confirmPassword"
              type={showPassword ? 'text' : 'password'}
              className="auth-input"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Nhập lại mật khẩu"
              autoComplete="new-password"
              disabled={loading}
              required
            />
          </div>

          <button type="submit" className="auth-button" disabled={loading}>
            {loading ? 'Đang gửi thông tin...' : 'Đăng ký tài khoản'}
          </button>

          <div className="auth-footer-links">
            <span>
              Đã có tài khoản?{' '}
              <Link to="/dang-nhap" className="auth-link">
                Đăng nhập ngay
              </Link>
            </span>
            <Link to="/" className="auth-link">
              Quay lại Trang chủ
            </Link>
          </div>
        </form>
      )}
    </AuthShell>
  );
};
