import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { useAuth } from '../auth/useAuth';
import { AuthShell } from '../components/AuthShell';
import { mapAuthError } from '../auth/authErrors';
import { callbackErrorMessage, parseAuthCallback, type AllowedCallbackType } from '../auth/authCallback';

type VerificationResult = { type: AllowedCallbackType };

export const AuthCallbackPage: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { setRecoveryFlow } = useAuth();
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const verificationRef = useRef<Promise<VerificationResult> | null>(null);

  useEffect(() => {
    let active = true;
    const parsed = parseAuthCallback(location.search);
    const cleanUrl = () => window.history.replaceState({}, document.title, location.pathname);

    if (!isSupabaseConfigured || !supabase) {
      cleanUrl();
      queueMicrotask(() => {
        if (active) {
          setErrorMsg('Supabase client chưa được cấu hình.');
          setLoading(false);
        }
      });
      return () => { active = false; };
    }

    if (!parsed.ok) {
      cleanUrl();
      queueMicrotask(() => {
        if (active) {
          setErrorMsg(callbackErrorMessage(parsed.reason));
          setLoading(false);
        }
      });
      return () => { active = false; };
    }

    // Remove the credential from browser history immediately. The promise is
    // retained across StrictMode's effect replay so verifyOtp is called once.
    cleanUrl();
    verificationRef.current ??= supabase.auth.verifyOtp({
      token_hash: parsed.tokenHash,
      type: parsed.type,
    }).then(({ error }) => {
      if (error) throw error;
      return { type: parsed.type };
    });

    verificationRef.current
      .then(({ type }) => {
        if (!active) return;
        if (type === 'recovery') {
          setRecoveryFlow(true);
          navigate('/dat-lai-mat-khau', { replace: true });
        } else {
          navigate('/', {
            replace: true,
            state: { authSuccessMessage: 'Xác nhận tài khoản thành công!' },
          });
        }
      })
      .catch((error: unknown) => {
        if (!active) return;
        console.error('OTP link verification failed.');
        setErrorMsg(mapAuthError(error).message);
        setLoading(false);
      });

    return () => { active = false; };
  }, [location.pathname, location.search, navigate, setRecoveryFlow]);

  return (
    <AuthShell
      title="Xác thực tài khoản"
      subtitle={loading ? 'Vui lòng đợi giây lát trong khi chúng tôi kiểm tra liên kết...' : 'Kết quả xác thực liên kết.'}
    >
      {loading ? (
        <div style={{ textAlign: 'center', padding: '24px 0' }}>
          <div className="avatar-skeleton" style={{ margin: '0 auto 16px', width: '48px', height: '48px' }} />
          <span style={{ fontSize: '14px', color: 'var(--text-secondary)' }}>Đang liên kết với máy chủ...</span>
        </div>
      ) : (
        <div className="auth-form">
          {errorMsg && <div className="auth-alert auth-alert-danger" role="alert">{errorMsg}</div>}
          <div className="auth-footer-links" style={{ marginTop: '12px' }}>
            <Link to="/dang-nhap" className="auth-button" style={{ color: '#fff', textDecoration: 'none' }}>
              Quay lại Đăng nhập
            </Link>
            <Link to="/" className="auth-link">Quay lại Trang chủ</Link>
          </div>
        </div>
      )}
    </AuthShell>
  );
};
