import React, { type ReactNode } from 'react';
import { Link } from 'react-router-dom';

interface AuthShellProps {
  children: ReactNode;
  title: string;
  subtitle: string;
}

export const AuthShell: React.FC<AuthShellProps> = ({ children, title, subtitle }) => {
  return (
    <div className="auth-container">
      <div className="auth-card">
        <div style={{ textAlign: 'center', marginBottom: '24px' }}>
          <Link to="/" style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', textDecoration: 'none' }}>
            <span className="reader-brand" style={{ fontStyle: 'italic', fontWeight: 'bold' }}>N</span>
            <span style={{ fontFamily: 'var(--serif)', fontWeight: 600, fontSize: '18px', color: 'var(--text-primary)' }}>
              Novel Reader
            </span>
          </Link>
        </div>
        <h2>{title}</h2>
        <p className="subtitle">{subtitle}</p>
        {children}
      </div>
    </div>
  );
};
