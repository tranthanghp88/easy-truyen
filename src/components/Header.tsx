import { useEffect, useState } from "react";
import { Link, NavLink } from "react-router-dom";
import { progressStorage } from "../services/storage";
import { applyTheme, THEMES } from "../themes/registry";

export function Header() {
  const [themeId, setThemeId] = useState(() => progressStorage.getThemeId());
  const isDark = THEMES[themeId]?.mode === "dark";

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
        <span>V</span> Văn phòng đọc
      </Link>
      <nav>
        <NavLink to="/">Thư viện</NavLink>
        <a href="/#updated">Mới cập nhật</a>
      </nav>
      <div className="header-actions">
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
        <div className="avatar">TP</div>
      </div>
    </header>
  );
}
