import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import PasswordField, { eyeLabel, passwordInputType } from './PasswordField';

describe('PasswordField', () => {
  it('shows the password as dots until the eye is pressed, and names the button for what it does next', () => {
    expect(passwordInputType(false)).toBe('password');
    expect(passwordInputType(true)).toBe('text');
    expect(eyeLabel(false)).toBe('Show password');
    expect(eyeLabel(true)).toBe('Hide password');
  });

  it('starts hidden, with an eye button that is a real button (it must not submit the sign-in form)', () => {
    const html = renderToStaticMarkup(<PasswordField value="hunter2" onChange={() => undefined} />);
    expect(html).toContain('type="password"');
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-label="Show password"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('autoComplete="current-password"');
  });

  it('keeps the phone from capitalising or correcting what is typed', () => {
    const html = renderToStaticMarkup(<PasswordField value="" onChange={() => undefined} />);
    expect(html).toContain('autoCapitalize="none"');
    expect(html).toContain('autoCorrect="off"');
    expect(html).toContain('spellcheck="false"');
  });
});
