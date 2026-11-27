import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isLoopbackAddress, resolveClientIp } from '#/server/ws/ClientIp.js';

const CF_IPV4 = '203.0.113.7';
const CF_IPV6 = '2001:db8::7';

test('isLoopbackAddress accepts only the loopback socket forms', () => {
    assert.equal(isLoopbackAddress('127.0.0.1'), true);
    assert.equal(isLoopbackAddress('::1'), true);
    assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
    assert.equal(isLoopbackAddress(undefined), false);
    assert.equal(isLoopbackAddress(''), false);
    assert.equal(isLoopbackAddress('198.51.100.4'), false);
    assert.equal(isLoopbackAddress('::ffff:198.51.100.4'), false);
    assert.equal(isLoopbackAddress('2001:db8::1'), false);
});

test('disabled trust returns the socket address and ignores the header', () => {
    assert.equal(resolveClientIp('127.0.0.1', { 'cf-connecting-ip': CF_IPV4 }, false), '127.0.0.1');
    assert.equal(resolveClientIp('198.51.100.4', { 'cf-connecting-ip': CF_IPV4 }, false), '198.51.100.4');
    assert.equal(resolveClientIp(undefined, { 'cf-connecting-ip': CF_IPV4 }, false), 'unknown');
});

test('loopback peers with trust enabled use a valid IPv4 header', () => {
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
        assert.equal(resolveClientIp(peer, { 'cf-connecting-ip': CF_IPV4 }, true), CF_IPV4, peer);
    }
});

test('loopback peers with trust enabled use a valid IPv6 header', () => {
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
        assert.equal(resolveClientIp(peer, { 'cf-connecting-ip': CF_IPV6 }, true), CF_IPV6, peer);
    }
});

test('surrounding whitespace in the header is trimmed', () => {
    assert.equal(resolveClientIp('127.0.0.1', { 'cf-connecting-ip': `  ${CF_IPV4}\t` }, true), CF_IPV4);
});

test('non-loopback peers never trust the header (anti-spoofing)', () => {
    assert.equal(resolveClientIp('198.51.100.4', { 'cf-connecting-ip': CF_IPV4 }, true), '198.51.100.4');
    assert.equal(resolveClientIp('::ffff:198.51.100.4', { 'cf-connecting-ip': CF_IPV4 }, true), '::ffff:198.51.100.4');
    assert.equal(resolveClientIp('2001:db8::1', { 'cf-connecting-ip': CF_IPV6 }, true), '2001:db8::1');
    assert.equal(resolveClientIp(undefined, { 'cf-connecting-ip': CF_IPV4 }, true), 'unknown');
});

test('malformed header values fall back to the socket address', () => {
    for (const value of ['', '   ', 'not-an-ip', '203.0.113.7, 198.51.100.9', '203.0.113.256', '203.0.113.7:443', 'unknown']) {
        assert.equal(resolveClientIp('127.0.0.1', { 'cf-connecting-ip': value }, true), '127.0.0.1', JSON.stringify(value));
    }
});

test('IPv6 zone IDs in the header fall back to the socket address', () => {
    for (const value of ['fe80::1%lo0', '2001:db8::7%arbitrary', '::ffff:127.0.0.1%lo0', ' fe80::1%1 ']) {
        assert.equal(resolveClientIp('::1', { 'cf-connecting-ip': value }, true), '::1', JSON.stringify(value));
    }
});

test('array header values are rejected, even with one element', () => {
    assert.equal(resolveClientIp('127.0.0.1', { 'cf-connecting-ip': [CF_IPV4, '198.51.100.9'] }, true), '127.0.0.1');
    assert.equal(resolveClientIp('::1', { 'cf-connecting-ip': [CF_IPV4] }, true), '::1');
    assert.equal(resolveClientIp('::1', { 'cf-connecting-ip': [] }, true), '::1');
});

test('missing header falls back to the socket address', () => {
    assert.equal(resolveClientIp('127.0.0.1', {}, true), '127.0.0.1');
    assert.equal(resolveClientIp('::1', { 'cf-connecting-ip': undefined }, true), '::1');
    assert.equal(resolveClientIp('127.0.0.1', { 'x-forwarded-for': CF_IPV4 }, true), '127.0.0.1');
});
