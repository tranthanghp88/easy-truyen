import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "../auth/useAuth";
import { Header } from "../components/Header";

export function AccountPage() {
  const { status, user, profile, updatePassword, updateAvatar } = useAuth();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [passwordMessage, setPasswordMessage] = useState("");
  const [avatarMessage, setAvatarMessage] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);
  const [savingAvatar, setSavingAvatar] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  if (status === "initializing") return <main className="loading-page">Đang tải tài khoản...</main>;
  if (status !== "authenticated" || !user) return <Navigate to="/dang-nhap" replace />;

  const displayName = profile?.displayName || user.email?.split("@")[0] || "User";
  const initial = displayName.charAt(0).toUpperCase();

  const submitPassword = async (event: FormEvent) => {
    event.preventDefault();
    setPasswordMessage("");
    if (password.length < 8) return setPasswordMessage("Mật khẩu phải có ít nhất 8 ký tự.");
    if (password !== confirmation) return setPasswordMessage("Hai mật khẩu chưa trùng nhau.");
    setSavingPassword(true);
    const result = await updatePassword(password);
    setSavingPassword(false);
    if (result.success) {
      setPassword("");
      setConfirmation("");
      setPasswordMessage("Đã đổi mật khẩu.");
    } else setPasswordMessage(result.error?.message || "Không thể đổi mật khẩu.");
  };

  const selectAvatar = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setAvatarMessage("");
    setSavingAvatar(true);
    const result = await updateAvatar(file);
    setSavingAvatar(false);
    setAvatarMessage(result.success ? "Đã cập nhật ảnh đại diện." : result.error?.message || "Không thể cập nhật ảnh.");
    event.target.value = "";
  };

  return (
    <div className="app-shell account-page-shell">
      <Header />
      <main className="account-page">
        <header><p className="eyebrow">TÀI KHOẢN</p><h1>Thông tin tài khoản</h1></header>
        <section className="account-panel" aria-labelledby="profile-title">
          <h2 id="profile-title">Hồ sơ</h2>
          <div className="account-avatar-row">
            <div className="account-avatar-large" aria-label="Ảnh đại diện hiện tại">
              {profile?.avatarUrl ? <img src={profile.avatarUrl} alt="Ảnh đại diện" /> : initial}
            </div>
            <div>
              <button className="ghost-button" type="button" onClick={() => fileRef.current?.click()} disabled={savingAvatar}>
                {savingAvatar ? "Đang tải ảnh..." : "Đổi ảnh đại diện"}
              </button>
              <input ref={fileRef} className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" onChange={selectAvatar} />
              <p className="account-help">JPG, PNG hoặc WebP, tối đa 2 MB.</p>
              {avatarMessage && <p className="account-form-message" role="status">{avatarMessage}</p>}
            </div>
          </div>
          <dl className="account-details">
            <div><dt>Tên hiển thị</dt><dd>{displayName}</dd></div>
            <div><dt>Email</dt><dd>{user.email}</dd></div>
            <div><dt>Ngày tạo</dt><dd>{user.created_at ? new Date(user.created_at).toLocaleDateString("vi-VN") : "—"}</dd></div>
          </dl>
        </section>
        <section className="account-panel" aria-labelledby="password-title">
          <h2 id="password-title">Đổi mật khẩu</h2>
          <form className="account-password-form" onSubmit={submitPassword}>
            <label htmlFor="account-new-password">Mật khẩu mới</label>
            <input id="account-new-password" className="auth-input" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} />
            <label htmlFor="account-confirm-password">Nhập lại mật khẩu mới</label>
            <input id="account-confirm-password" className="auth-input" type="password" autoComplete="new-password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} required minLength={8} />
            <button className="primary-button" type="submit" disabled={savingPassword}>{savingPassword ? "Đang lưu..." : "Đổi mật khẩu"}</button>
            {passwordMessage && <p className="account-form-message" role="status">{passwordMessage}</p>}
          </form>
        </section>
      </main>
    </div>
  );
}