import { describe, expect, it } from 'vitest';
import { requireHttpUrl } from './url';

describe('requireHttpUrl', () => {
  it('returns the normalized href of an http(s) URL', () => {
    expect(requireHttpUrl('https://a.test/x?y=1')).toBe('https://a.test/x?y=1');
    expect(requireHttpUrl('http://a.test')).toBe('http://a.test/');
    expect(requireHttpUrl('HTTPS://A.test/')).toBe('https://a.test/');
    expect(requireHttpUrl(' \n\thttp://a.test/ \t')).toBe('http://a.test/');
  });

  it.each([
    'file:///etc/passwd',
    'FILE:///etc/passwd',
    ' file:///etc/passwd',
    'data:text/html,<p>x</p>',
    'javascript:alert(1)',
    'ftp://a.test/x',
    'blob:https://a.test/0a0b',
    'C:\\Windows\\win.ini',
  ])('rejects the %s scheme', (raw) => {
    expect(() => requireHttpUrl(raw)).toThrow('Unsupported URL scheme');
  });

  it.each(['/etc/passwd', '../secret', 'not a url', '', 'http//a.test'])(
    'rejects unparseable %j',
    (raw) => {
      expect(() => requireHttpUrl(raw)).toThrow('Invalid URL');
    },
  );
});
