// Turns the untrusted text inside a QR code into something safe to display.
// Everything returned here must still be written with textContent, never innerHTML.

// Control characters and the invisible/bidirectional marks used to disguise text.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

export function visible(text, max = 2000) {
  const shown = text.replace(HIDDEN, (c) => `[U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`);
  return shown.length > max ? `${shown.slice(0, max)}… (${shown.length} characters)` : shown;
}

const OTHER_KINDS = {
  'wifi:': 'Joins a Wi-Fi network',
  'otpauth:': 'Sets up a two-factor login code',
  'otpauth-migration:': 'Transfers your two-factor login codes',
  'tel:': 'Calls a phone number',
  'sms:': 'Sends a text message',
  'smsto:': 'Sends a text message',
  'mailto:': 'Writes an email',
  'bitcoin:': 'Requests a cryptocurrency payment',
  'ethereum:': 'Requests a cryptocurrency payment',
  'upi:': 'Requests a payment',
  'begin:': 'Adds a contact or calendar event',
  'mecard:': 'Adds a contact',
  'javascript:': 'Contains program code',
  'data:': 'Contains an embedded file',
  'file:': 'Points to a file on this computer',
};

function httpUrl(text) {
  try {
    const url = new URL(text);
    return ['http:', 'https:'].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

// "example.com", "example.com/x" and "example.com:8080" in any alphabet.
const BARE_SITE = /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:\p{L}{2,}|xn--[a-z0-9-]+)\.?(?::\d+)?(?:[/?#]\S*)?$/iu;

// Finds the address a phone would offer to open, erring towards showing one.
function findLink(text) {
  const trimmed = text.trim().replace(/^(?:urlto|url):/i, '');
  if (/^https?:\S*$/i.test(trimmed)) return { url: httpUrl(trimmed), whole: true };
  if (BARE_SITE.test(trimmed)) return { url: httpUrl(`https://${trimmed}`), whole: true };
  const kind = /^([a-z][a-z0-9+.-]*:)/i.exec(trimmed)?.[1].toLowerCase();
  const inside = kind in OTHER_KINDS ? null : /https?:\/\/[^\s"'<>]+/i.exec(trimmed);
  return { url: inside && httpUrl(inside[0]), whole: false, kind };
}

// `content` is what to display as the code's contents.
export function describe(text) {
  const { url, whole, kind } = findLink(text);
  if (url) return { url, whole, label: url.host, content: whole ? url.href : text, cautions: cautions(url) };
  const label = OTHER_KINDS[kind] ?? (kind ? 'Opens an app or other non-web action' : 'Contains plain text');
  return { url: null, whole, label, content: text, cautions: [] };
}

export function cautions(url) {
  const found = [];
  if (url.protocol === 'http:') found.push('The connection is not encrypted (http).');
  if (url.username || url.password) {
    found.push(`Text before the @ sign is not the site. The real site is ${url.hostname}.`);
  }
  if (/(^|\.)xn--/.test(url.hostname)) found.push('The site name uses special letters that can imitate another site.');
  if (/^[\d.]+$/.test(url.hostname) || url.hostname.startsWith('[')) {
    found.push('The address is a bare number instead of a site name.');
  }
  if (url.port) found.push(`It uses an unusual port (${url.port}).`);
  return found;
}

// Splits a web address into the text before its site, the site, and the rest.
// The parser has already escaped any "/" or "@" that is not a real separator.
export function splitAtSite(url) {
  const start = url.protocol.length + 2;
  const site = url.href.lastIndexOf('@', url.href.indexOf('/', start)) + 1 || start;
  return [url.href.slice(0, site), url.host, url.href.slice(site + url.host.length)];
}
