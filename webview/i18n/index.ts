import en from './en.json';

export function t(key: string, args?: Record<string, string | number | boolean>): string {
  const injected = (window as unknown as { __AT_DB_STRINGS__?: Record<string, string> }).__AT_DB_STRINGS__;
  let message = injected?.[key] ?? (en as Record<string, string>)[key] ?? key;

  if (args) {
    for (const [placeholder, value] of Object.entries(args)) {
      message = message.replaceAll(`{${placeholder}}`, String(value));
    }
  }

  return message;
}
