import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { AuthShell } from '../components/AuthShell';

export const ForgotPasswordPage: React.FC = () => {
  const { requestPasswordReset, status, error, clearError } = useAuth();
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState(false);

  // Clear errors
  useEffect(() => {
    clearError();
    return () => clearError();
  }, [clearError]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    if (!email.trim()) {
      setActionError('Vui lòng nhập địa chỉ email.');
      return;
    }

    setLoading(true);
    setActionError(null);

    const result = await requestPasswordReset(email);
    if (result.success) {
      setSubmitSuccess(true);
    } else if (result.error) {
      setActionError(result.error.message);
    }
    setLoading(false);
  };

  const isConfigUnavailable = status === 'config-unavailable';

  return (
    <AuthShell
      title="Khôi phục mật khẩu"
      subtitle={isConfigUnavailable ? 'Khôi phục mật khẩu tạm thời không khả dụng.' : 'Chúng tôi sẽ gửi một liên kết đổi mật khẩu tới email của bạn.'}
    >
      {isConfigUnavailable ? (
        <div className="auth-alert auth-alert-danger">
          Chế độ khôi phục mật khẩu chưa được cấu hình.
          <div style={{ marginTop: '16px', textAlign: 'center' }}>
            <Link to="/" className="auth-link">Về Trang chủ</Link>
          </div>
        </div>
      ) : submitSuccess ? (
        <div className="auth-form">
          <div className="auth-alert auth-alert-success" role="status">
            Nếu email <strong>{email}</strong> tồn tại trên hệ thống, một thư chứa liên kết khôi phục mật khẩu sẽ sớm được gửi tới bạn. Vui lòng kiểm tra hộp thư của bạn.
          </div>
          <div className="auth-footer-links" style={{ marginTop: '12px' }}>
            <Link to="/dang-nhap" className="auth-link">
              Quay lại trang Đăng nhập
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
            <label htmlFor="email">Địa chỉ Email</label>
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

          <button type="submit" className="auth-button" disabled={loading}>
            {loading ? 'Đang gửi yêu cầu...' : 'Gửi liên kết khôi phục'}
          </button>

          <div className="auth-footer-links">
            <Link to="/dang-nhap" className="auth-link">
              Quay lại trang Đăng nhập
            </Link>
            <Link to="/" className="auth-link">
              Quay lại Trang chủ
            </Link>
          </div>
        </form>
      )}
    </AuthShell>
  );
};
