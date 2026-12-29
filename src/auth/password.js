export const PASSWORD_SUGGESTION = '建议包含特殊符号';
export const PASSWORD_RULES = [
  { id: 'length', label: '8–64 位', test: (value) => value.length >= 8 && value.length <= 64 },
  { id: 'upper', label: '大写字母', test: (value) => /[A-Z]/.test(value) },
  { id: 'lower', label: '小写字母', test: (value) => /[a-z]/.test(value) },
  { id: 'number', label: '数字', test: (value) => /[0-9]/.test(value) },
];

export const passwordIsStrong = (value) => PASSWORD_RULES.every((rule) => rule.test(value));

export function formatInviteInput(value) {
  const code = value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  return code.replace(/(.{4})(?=.)/g, '$1-');
}
