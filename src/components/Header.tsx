import { useEffect, useState } from "react";
import { Link, NavLink } from "react-router-dom";
import { progressStorage } from "../services/storage";
import { applyTheme, THEMES } from "../themes/registry";
import { useAuth } from "../auth/useAuth";
import { AccountMenu } from "./AccountMenu";

export function Header() {
  const [themeId, setThemeId] = useState(() => progressStorage.getThemeId());
  const isDark = THEMES[themeId]?.mode === "dark";
  const { status, user } = useAuth();

  useEffect(() => {
    const syncTheme = () => setThemeId(progressStorage.getThemeId());
    window.addEventListener("novel-theme", syncTheme);
    return () => window.removeEventListener("novel-theme", syncTheme);
  }, []);

  const toggleTheme = () => {
    const nextTheme = isDark ? "light" : "dark";
    if (progressStorage.saveThemeId(nextTheme)) {
      applyTheme(nextTheme);
      setThemeId(nextTheme);
    }
  };

  return (
    <header className="topbar">
      <Link className="brand" to="/">
        <span><img src="/favicon.ico" alt="" /></span> Easy Truyện
      </Link>
      <nav>
        <NavLink to="/">Thư viện</NavLink>
        <a href="/#updated">Mới cập nhật</a>
        {import.meta.env.VITE_PUBLISHER_ENABLED !== "false" && (
          <NavLink to="/dang-truyen">Quản lý truyện</NavLink>
        )}
      </nav>
      <div className="header-actions">
        {status === "authenticated" && user?.app_metadata?.role === "admin" && import.meta.env.VITE_PUBLISHER_ENABLED !== "false" && (
          <NavLink className="publisher-mobile-link" to="/dang-truyen">Quản lý truyện</NavLink>
        )}
        <button
          className="icon-button"
          type="button"
          onClick={toggleTheme}
          aria-label={isDark ? "Chuyển sang giao diện sáng" : "Chuyển sang giao diện tối"}
          aria-pressed={isDark}
          title={isDark ? "Giao diện sáng" : "Giao diện tối"}
        >
          {isDark ? "☀" : "☾"}
        </button>

        {status === "initializing" && <div className="avatar-skeleton" />}
        {status === "authenticated" && <AccountMenu />}
        {(status === "anonymous" || status === "config-unavailable" || status === "error") && (
          <Link
            to="/dang-nhap"
            className="ghost-button"
            style={{
              height: "40px",
              padding: "0 16px",
              display: "inline-flex",
              alignItems: "center",
              borderRadius: "4px",
              fontWeight: 700,
              fontSize: "13px",
              textDecoration: "none",
              border: "1px solid var(--border)",
              background: "var(--surface)",
              color: "var(--text-primary)",
            }}
          >
            Đăng nhập
          </Link>
        )}
      </div>
    </header>
  );
}

