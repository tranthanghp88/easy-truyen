import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { AuthShell } from '../components/AuthShell';

export const SignInPage: React.FC = () => {
  const { signIn, status, error, clearError } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const navigate = useNavigate();
  const location = useLocation();

  // Redirect if already authenticated
  useEffect(() => {
    if (status === 'authenticated') {
      const from = (location.state as { from?: { pathname: string } })?.from?.pathname || '/';
      navigate(from, { replace: true });
    }
  }, [status, navigate, location]);

  // Clear global auth errors when entering/exiting page
  useEffect(() => {
    clearError();
    return () => clearError();
  }, [clearError]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    if (!email.trim() || !password.trim()) {
      setActionError('Vui lòng điền đầy đủ email và mật khẩu.');
      return;
    }

    setLoading(true);
    setActionError(null);

    const result = await signIn({ email, password });
    if (!result.success && result.error) {
      setActionError(result.error.message);
    }
    setLoading(false);
  };

  const isConfigUnavailable = status === 'config-unavailable';

  return (
    <AuthShell
      title="Đăng nhập"
      subtitle={isConfigUnavailable ? 'Tính năng đăng nhập tạm thời không khả dụng.' : 'Chào mừng bạn quay lại với Novel Reader.'}
    >
      {isConfigUnavailable ? (
        <div className="auth-alert auth-alert-danger">
          Chế độ đăng nhập chưa được cấu hình. Bạn vẫn có thể tiếp tục sử dụng website ở chế độ đọc ẩn danh offline bình thường.
          <div style={{ marginTop: '16px', textAlign: 'center' }}>
            <Link to="/" className="auth-link">Về Trang chủ</Link>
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
            <label htmlFor="email">Email</label>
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
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label htmlFor="password">Mật khẩu</label>
              <Link to="/quen-mat-khau" className="auth-link" style={{ fontSize: '11px', fontWeight: 'bold' }}>
                Quên mật khẩu?
              </Link>
            </div>
            <div className="auth-input-wrapper">
              <input
                id="password"
                type={showPassword ? 'text' : 'password'}
                className="auth-input auth-input-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete="current-password"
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

          <button type="submit" className="auth-button" disabled={loading}>
            {loading ? 'Đang kết nối...' : 'Đăng nhập'}
          </button>

          <div className="auth-footer-links">
            <span>
              Chưa có tài khoản?{' '}
              <Link to="/dang-ky" className="auth-link">
                Đăng ký ngay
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
