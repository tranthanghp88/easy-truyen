import React, { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { AuthShell } from '../components/AuthShell';

export const ResetPasswordPage: React.FC = () => {
  const { updatePassword, isPasswordRecoveryFlow, status, error, clearError } = useAuth();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const navigate = useNavigate();

  // Clear errors
  useEffect(() => {
    clearError();
    return () => clearError();
  }, [clearError]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    if (!password.trim() || !confirmPassword.trim()) {
      setActionError('Vui lòng nhập mật khẩu mới.');
      return;
    }

    if (password.length < 8) {
      setActionError('Mật khẩu mới phải có độ dài tối thiểu 8 ký tự.');
      return;
    }

    if (password !== confirmPassword) {
      setActionError('Mật khẩu xác nhận không khớp.');
      return;
    }

    setLoading(true);
    setActionError(null);

    const result = await updatePassword(password);
    if (result.success) {
      navigate('/', {
        replace: true,
        state: { authSuccessMessage: 'Đổi mật khẩu thành công!' },
      });
    } else if (result.error) {
      setActionError(result.error.message);
    }
    setLoading(false);
  };

  const isConfigUnavailable = status === 'config-unavailable';

  // If F5 refreshed or direct visit without recovery flow, display invalid flow alert
  if (!isPasswordRecoveryFlow) {
    return (
      <AuthShell
        title="Liên kết không hợp lệ"
        subtitle="Chúng tôi không thể xác minh yêu cầu đổi mật khẩu của bạn."
      >
        <div className="auth-form">
          <div className="auth-alert auth-alert-danger" role="alert">
            Liên kết đổi mật khẩu đã hết hạn hoặc không hợp lệ. Vui lòng gửi một yêu cầu đặt lại mật khẩu mới.
          </div>
          <div className="auth-footer-links" style={{ marginTop: '16px' }}>
            <Link to="/quen-mat-khau" className="auth-button" style={{ color: '#fff', textDecoration: 'none' }}>
              Yêu cầu liên kết mới
            </Link>
            <Link to="/" className="auth-link">
              Quay lại Trang chủ
            </Link>
          </div>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Đặt lại mật khẩu"
      subtitle={isConfigUnavailable ? 'Tính năng đổi mật khẩu tạm thời không khả dụng.' : 'Nhập mật khẩu mới cho tài khoản của bạn.'}
    >
      {isConfigUnavailable ? (
        <div className="auth-alert auth-alert-danger">
          Chế độ đổi mật khẩu chưa được cấu hình.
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
            <label htmlFor="password">Mật khẩu mới</label>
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
            <label htmlFor="confirmPassword">Xác nhận mật khẩu mới</label>
            <input
              id="confirmPassword"
              type={showPassword ? 'text' : 'password'}
              className="auth-input"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Nhập lại mật khẩu mới"
              autoComplete="new-password"
              disabled={loading}
              required
            />
          </div>

          <button type="submit" className="auth-button" disabled={loading}>
            {loading ? 'Đang cập nhật mật khẩu...' : 'Cập nhật mật khẩu'}
          </button>

          <div className="auth-footer-links">
            <Link to="/" className="auth-link">
              Quay lại Trang chủ
            </Link>
          </div>
        </form>
      )}
    </AuthShell>
  );
};
