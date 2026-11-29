import { useState } from 'react';

/** The input's type for a password field that can be shown. */
export const passwordInputType = (visible: boolean): 'text' | 'password' => (visible ? 'text' : 'password');

/** What the eye button is called, for screen readers and the tooltip. */
export const eyeLabel = (visible: boolean): string => (visible ? 'Hide password' : 'Show password');

interface PasswordFieldProps {
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
  autoFocus?: boolean;
}

/**
 * A password input with an eye button that shows or hides what was typed (a tap on a phone works too). The button
 * keeps the page's focus on the input, and the field is hidden again whenever it is remounted.
 */
export default function PasswordField({ value, onChange, autoComplete = 'current-password', autoFocus }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <span className="password-field">
      <input
        type={passwordInputType(visible)}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <button
        type="button"
        className="password-eye"
        aria-label={eyeLabel(visible)}
        aria-pressed={visible}
        title={eyeLabel(visible)}
        // Keep the keyboard open and the caret in the input when the button is pressed.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setVisible((v) => !v)}
      >
        {visible ? (
          // Eye with a slash: the password is showing, press to hide it.
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M17.94 17.94A10.94 10.94 0 0 1 12 20C5 20 1 12 1 12a18.5 18.5 0 0 1 5.06-5.94" />
            <path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
            <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
            <line x1="1" y1="1" x2="23" y2="23" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        )}
      </button>
    </span>
  );
}
