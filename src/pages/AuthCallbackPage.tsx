import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { supabase, isSupabaseConfigured, initialCallbackState } from '../lib/supabase';
import { useAuth } from '../auth/useAuth';
import { AuthShell } from '../components/AuthShell';
import { mapAuthError } from '../auth/authErrors';
import type { AllowedCallbackType } from '../auth/authCallback';

type VerificationResult = { type: AllowedCallbackType };

let callbackProcessingPromise: Promise<VerificationResult> | null = null;

function processCallback(): Promise<VerificationResult> {
  if (callbackProcessingPromise) return callbackProcessingPromise;

  callbackProcessingPromise = (async () => {
    const supabaseClient = supabase;
    if (!isSupabaseConfigured || !supabaseClient) throw new Error('configuration_missing');
    if (initialCallbackState.error) throw new Error(initialCallbackState.error);
    if (!initialCallbackState.hasIntent) throw new Error('missing_callback_state');

    if (initialCallbackState.tokenHash) {
      if (!initialCallbackState.type) throw new Error('missing_callback_state');
      const { error } = await supabaseClient.auth.verifyOtp({
        token_hash: initialCallbackState.tokenHash,
        type: initialCallbackState.type,
      });
      if (error) throw error;
    } else {
      // The configured client owns implicit/PKCE URL consumption. Waiting here
      // avoids racing detectSessionInUrl or exchanging the same code twice.
      const deadline = Date.now() + 3000;
      let session = (await supabaseClient.auth.getSession()).data.session;
      while (!session && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        session = (await supabaseClient.auth.getSession()).data.session;
      }
      if (!session) throw new Error('invalid_or_expired_callback');
    }

    const { data: { user }, error: userError } = await supabaseClient.auth.getUser();
    if (userError || !user) throw userError ?? new Error('invalid_or_expired_callback');
    return { type: initialCallbackState.type ?? 'signup' };
  })();

  return callbackProcessingPromise;
}

export const AuthCallbackPage: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { setRecoveryFlow } = useAuth();
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const cleanUrl = () => {
      if (typeof window !== 'undefined' && (window.location.search || window.location.hash)) {
        window.history.replaceState({}, document.title, location.pathname);
      }
    };

    if (!isSupabaseConfigured || !supabase) {
      cleanUrl();
      queueMicrotask(() => {
        if (active) {
          setErrorMsg('Supabase client chưa được cấu hình.');
          setLoading(false);
        }
      });
      return () => {
        active = false;
      };
    }

    if (initialCallbackState.error) {
      cleanUrl();
      queueMicrotask(() => {
        if (active) {
          setErrorMsg(
            initialCallbackState.error === 'unsupported-type'
              ? 'Loại xác thực không được hỗ trợ.'
              : 'Liên kết xác thực không hợp lệ hoặc đã hết hạn.'
          );
          setLoading(false);
        }
      });
      return () => {
        active = false;
      };
    }

    if (!initialCallbackState.hasIntent) {
      cleanUrl();
      queueMicrotask(() => {
        if (active) {
          setErrorMsg('Không tìm thấy mã xác thực trong liên kết.');
          setLoading(false);
        }
      });
      return () => {
        active = false;
      };
    }

    cleanUrl();
    processCallback()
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
      .catch((err: unknown) => {
        if (!active) return;
        console.error('Callback link verification failed.');
        setErrorMsg(mapAuthError(err).message);
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [location.pathname, navigate, setRecoveryFlow]);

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
