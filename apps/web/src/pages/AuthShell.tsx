import { ReactNode } from 'react';

export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="login-page">
      <div className="login-card">
        <img src="/icons/icon.svg" alt="" className="login-logo" />
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
        {children}
      </div>
    </div>
  );
}

export const PASSWORD_HINT = 'At least 12 characters. A few unrelated words work well. Passwords found in known data breaches are refused.';
