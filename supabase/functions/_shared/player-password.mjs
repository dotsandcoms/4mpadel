// Match the character groups accepted by the web and mobile sign-up forms.
export const playerPasswordRules = 'Use at least 6 characters with uppercase and lowercase letters, a number and a symbol such as @ or #.';

export function playerPasswordError(password) {
  if (typeof password !== 'string' || !password) return 'Enter a new password.';
  if (password.length < 6) return 'Use at least 6 characters.';
  if (!/[A-Z]/.test(password)) return 'Add an uppercase letter.';
  if (!/[a-z]/.test(password)) return 'Add a lowercase letter.';
  if (!/[0-9]/.test(password)) return 'Add a number.';
  if (!/[@#$%^&*\-+=|<>?/,.'~]/.test(password)) return 'Add a symbol such as @ or #.';
  return '';
}
