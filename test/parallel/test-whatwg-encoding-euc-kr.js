'use strict';

const common = require('../common');
if (!common.hasFullICU) common.skip('missing full ICU');
if (!common.hasCrypto) common.skip('missing crypto');

const assert = require('assert');
const { createHash } = require('crypto');

const bytes = (...values) => Uint8Array.from(values);
const invalid = { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' };

// Every pair, compared with https://encoding.spec.whatwg.org/index-euc-kr.txt
{
  const loose = new TextDecoder('euc-kr');
  const fatal = new TextDecoder('euc-kr', { fatal: true });
  const hash = createHash('sha256');
  let count = 0;
  for (let lead = 0x81; lead <= 0xfe; lead++) {
    for (let trail = 0x41; trail <= 0xfe; trail++) {
      const pair = bytes(lead, trail);
      const text = loose.decode(pair);
      if (text.startsWith('\ufffd')) {
        assert.strictEqual(text, trail < 0x80 ? `\ufffd${String.fromCharCode(trail)}` : '\ufffd');
        assert.throws(() => fatal.decode(pair), invalid);
        continue;
      }
      assert.strictEqual(fatal.decode(pair), text);
      const pointer = (lead - 0x81) * 190 + trail - 0x41;
      hash.update(`${pointer} ${text.codePointAt(0)}\n`);
      count++;
    }
  }
  assert.strictEqual(count, 17048);
  assert.strictEqual(hash.digest('hex'), 'a626ac20b444175a1ade7bec5dc0ed3b402b86c2023c07bc60baf4ffa103f2de');
}

// Characters outside of KS X 1001
for (const label of ['euc-kr', 'windows-949', 'ks_c_5601-1987']) {
  const input = bytes(0x8c, 0x63, 0xbe, 0xe4, 0xb2, 0xe1);
  assert.strictEqual(new TextDecoder(label).decode(input), '똠얌꿍');
}

// Invalid input
for (const [input, expected] of [
  [[0x80], '\ufffd'],
  [[0xff], '\ufffd'],
  [[0xb0], '\ufffd'],
  [[0xb0, 0x0a], '\ufffd\n'],
  [[0xc7, 0x41], '\ufffdA'],
  [[0xb0, 0xff, 0x41], '\ufffdA'],
  [[0xc9, 0xa1], '\ufffd'],
  [[0xfe, 0xa1], '\ufffd'],
]) {
  assert.strictEqual(new TextDecoder('euc-kr').decode(bytes(...input)), expected);
  const fatal = new TextDecoder('euc-kr', { fatal: true });
  assert.throws(() => fatal.decode(bytes(...input)), invalid);
  assert.strictEqual(fatal.decode(bytes(0xb0, 0xa1)), '가');
}

// An error clears a lead byte that is waiting for its trail byte
{
  const fatal = new TextDecoder('euc-kr', { fatal: true });
  assert.throws(() => fatal.decode(bytes(0xff, 0xb0), { stream: true }), invalid);
  assert.strictEqual(fatal.decode(bytes(0xb0, 0xa1)), '가');
}

// Streaming
{
  const decoder = new TextDecoder('euc-kr');
  assert.strictEqual(decoder.decode(bytes(0x41, 0xb0), { stream: true }), 'A');
  assert.strictEqual(decoder.decode(bytes(), { stream: true }), '');
  assert.strictEqual(decoder.decode(bytes(0xa1, 0xb0), { stream: true }), '가');
  assert.strictEqual(decoder.decode(bytes(0x0a), { stream: true }), '\ufffd\n');
  assert.strictEqual(decoder.decode(bytes(0xb0), { stream: true }), '');
  assert.strictEqual(decoder.decode(), '\ufffd');
  assert.strictEqual(decoder.decode(), '');
}
