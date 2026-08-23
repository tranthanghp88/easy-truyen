import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '../auth/useAuth';

export const AccountMenu: React.FC = () => {
  const { profile, user, signOut } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const displayName = profile?.displayName || user?.email?.split('@')[0] || 'User';
  const email = user?.email || '';
  const initial = displayName.charAt(0).toUpperCase();

  // Close dropdown on click outside or Escape key (F-07 Accessibility)
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const handleSignOut = async () => {
    setIsOpen(false);
    await signOut();
  };

  return (
    <div className="account-menu-container" ref={menuRef}>
      <button
        ref={triggerRef}
        type="button"
        className="avatar account-menu-trigger"
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        aria-haspopup="true"
        title="Menu tài khoản"
      >
        {initial}
      </button>

      {isOpen && (
        <div className="account-dropdown" role="menu">
          <div className="account-dropdown-info">
            <span className="account-dropdown-name">{displayName}</span>
            <span className="account-dropdown-email">{email}</span>
          </div>

          <button
            type="button"
            className="account-dropdown-action account-dropdown-signout"
            onClick={handleSignOut}
            role="menuitem"
          >
            Đăng xuất
          </button>
        </div>
      )}
    </div>
  );
};
