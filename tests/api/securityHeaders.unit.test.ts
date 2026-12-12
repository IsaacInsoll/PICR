import { expect, test, vi } from 'vitest';
import type { Request, Response } from 'express';
import { securityHeaders } from '../../backend/express/securityHeaders';

test('every response forbids framing and MIME sniffing', () => {
  const headers = new Map<string, string>();
  const res = {
    set: vi.fn((name: string, value: string) => {
      headers.set(name, value);
      return res;
    }),
  };
  const next = vi.fn();

  securityHeaders({} as Request, res as unknown as Response, next);

  expect(Object.fromEntries(headers)).toEqual({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "frame-ancestors 'none'",
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  expect(next).toHaveBeenCalledOnce();
});
