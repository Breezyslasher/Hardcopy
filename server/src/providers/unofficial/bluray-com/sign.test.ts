import { describe, expect, it } from 'vitest';
import { canonicalQuery, javaFormEncode, md5, sha256, sha512, signParams, signedQuery } from './sign.js';

const SECRET = 'test-secret-not-the-real-one';

describe('bluray-com signing', () => {
  it('java form encoding matches URLEncoder rules', () => {
    expect(javaFormEncode('the matrix')).toBe('the+matrix');
    expect(javaFormEncode('a*b-c_d.e')).toBe('a*b-c_d.e');
    expect(javaFormEncode('a&b=c?/')).toBe('a%26b%3Dc%3F%2F');
    expect(javaFormEncode('café')).toBe('caf%C3%A9');
  });

  it('canonical query is sorted, encoded and drops empties', () => {
    expect(canonicalQuery({ b: '2', a: '1', c: '' })).toBe('a=1&b=2');
    expect(canonicalQuery({ keyword: 'the matrix', section: 'bluraymovies' })).toBe(
      'keyword=the+matrix&section=bluraymovies',
    );
  });

  it('hashes are standard hex digests', () => {
    expect(md5('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(sha256('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha512('').startsWith('cf83e1357eefb8bd')).toBe(true);
  });

  it('is deterministic for a fixed nonce and timestamp', () => {
    const base = { params: { gtin: '085391163926', imgsz: '1' }, secret: SECRET, appVersion: '2026.2.0', nonceValue: 'abcdef0123456789', timestamp: 1700000000 };
    const a = signParams(base);
    const b = signParams(base);
    expect(a).toEqual(b);
    expect(a.au).toBe('abcdef0123456789');
    expect(a.at).toBe('1700000000');
    expect(a.an).toBe(md5('MyMovies Android 2026.2.0'));
    expect(a.ah).toBe(sha256('abcdef0123456789' + a.an + '1700000000' + SECRET));
    // rs is sha512 over the other params (sorted, encoded) + secret
    const { rs, ...rest } = a;
    expect(rs).toBe(sha512(canonicalQuery(rest) + SECRET));
    expect(rs).toHaveLength(128);
  });

  it('a different nonce or secret changes the signature', () => {
    const p = { params: { gtin: '1' }, appVersion: '2026.2.0', timestamp: 1700000000 };
    const one = signParams({ ...p, secret: SECRET, nonceValue: 'aaaaaaaaaaaaaaaa' });
    const two = signParams({ ...p, secret: SECRET, nonceValue: 'bbbbbbbbbbbbbbbb' });
    const three = signParams({ ...p, secret: 'other', nonceValue: 'aaaaaaaaaaaaaaaa' });
    expect(one.rs).not.toBe(two.rs);
    expect(one.rs).not.toBe(three.rs);
  });

  it('signedQuery includes rs and is sorted', () => {
    const q = signedQuery({ params: { gtin: '1', imgsz: '1' }, secret: SECRET, appVersion: '2026.2.0', nonceValue: 'abcdef0123456789', timestamp: 1700000000 });
    expect(q).toMatch(/^ah=.*&an=.*&at=1700000000&au=abcdef0123456789&gtin=1&imgsz=1&rs=/);
  });
});
