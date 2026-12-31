import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe, splitAtSite, visible } from '../extension/describe.js';

test('recognises every form of link a phone would open', () => {
  for (const [text, href] of [
    ['https://evil.com/a', 'https://evil.com/a'], ['HTTPS://EVIL.COM', 'https://evil.com/'],
    ['https:evil.com', 'https://evil.com/'], ['http:/evil.com', 'http://evil.com/'],
    ['evil.com/login', 'https://evil.com/login'], ['www.evil.com', 'https://www.evil.com/'],
    ['evil.com:8080/x', 'https://evil.com:8080/x'], ['URLTO:http://evil.com', 'http://evil.com/'],
    ['Pay now at https://evil.com/pay today', 'https://evil.com/pay'],
    ['https://evil.com\nLogin', 'https://evil.com/'], ['https://evil.com scan me', 'https://evil.com/'],
    ['пример.рф/x', 'https://xn--e1afmkfd.xn--p1ai/x'],
  ]) assert.equal(describe(text).url?.href, href, text);
});

test('shows the full text when a link is only part of it', () => {
  assert.equal(describe('Pay at https://evil.com now').content, 'Pay at https://evil.com now');
});

test('does not call other contents a link', () => {
  for (const [text, label] of [
    ['WIFI:S:cafe;P:x;;', /Wi-Fi/], ['otpauth://totp/a?secret=b', /two-factor/], ['javascript:alert(1)', /code/],
    ['BEGIN:VCARD\nURL:https://a.com\nEND:VCARD', /contact/], ['whatsapp://send', /app/],
    ['Hello there.', /plain text/], ['price 1.50', /plain text/], ['me@evil.com', /plain text/], ['', /plain text/],
  ]) {
    assert.equal(describe(text).url, null, text);
    assert.match(describe(text).label, label);
  }
});

test('warns about disguises', () => {
  assert.match(describe('https://bank.com@evil.com/').cautions.join(), /real site is evil\.com/);
  assert.match(describe('https://аpple.com/').cautions.join(), /imitate/);
  assert.match(describe('http://1.2.3.4/').cautions.join(), /not encrypted.*bare number/);
  assert.equal(visible('a\u202eb\u200bc'), 'a[U+202E]b[U+200B]c');
});

test('picks out the real site in an address', () => {
  for (const [text, before, site] of [
    ['http://http/', 'http://', 'http'],
    ['https://evil.com', 'https://', 'evil.com'],
    ['https://bank.com@evil.com/bank.com', 'https://bank.com@', 'evil.com'],
    ['https://bank.com:x@evil.com:8443/@bank.com/', 'https://bank.com:x@', 'evil.com:8443'],
    ['https://a@b@evil.com/', 'https://a%40b@', 'evil.com'],
    ['https://evil.com/?@bank.com', 'https://', 'evil.com'],
    ['https://evil.com#@bank.com/', 'https://', 'evil.com'],
    ['https://evil.com\\@bank.com/', 'https://', 'evil.com'],
    ['https://evil.com/evil.com', 'https://', 'evil.com'],
    ['http://user@[::1]:81/', 'http://user@', '[::1]:81'],
  ]) {
    const url = new URL(text);
    const parts = splitAtSite(url);
    assert.deepEqual(parts.slice(0, 2), [before, site], text);
    assert.equal(parts.join(''), url.href, text);
    assert.equal(parts[1], url.host, text);
  }
});
