'use strict';

// Refs: https://encoding.spec.whatwg.org/#euc-kr-decoder
// Refs: https://encoding.spec.whatwg.org/#shift_jis-decoder

const {
  SafeMap,
  StringPrototypeCharCodeAt,
  StringPrototypeIncludes,
  StringPrototypeSplit,
  TypedArrayPrototypeFill,
  Uint16Array,
} = primordials;

const { isAscii } = require('buffer');
const { FastBuffer } = require('internal/buffer');
const {
  ERR_ENCODING_INVALID_ENCODED_DATA,
  ERR_ENCODING_NOT_SUPPORTED,
} = require('internal/errors').codes;
const { isBigEndian } = internalBinding('os');
const { decode, getConverter } = internalBinding('icu');

const kInvalid = 0xfffd;
const kLead = 0xffff; // Not a character, so not in any index

// ICU has every pair of these encodings, but its converters differ from the
// standard for single bytes and invalid input. So only the pairs are used.
const encodings = {
  '__proto__': null,
  'euc-kr': {
    converter: 'windows-949',
    privateUse: false, // ICU has pairs here that the standard does not have
    single: (byte) => (byte > 0x80 && byte < 0xff ? kLead : kInvalid),
  },
  'shift_jis': {
    converter: 'shift_jis',
    privateUse: true,
    single: (byte) => {
      if (byte === 0x80) return byte;
      if (byte > 0xa0 && byte < 0xe0) return 0xff61 - 0xa1 + byte;
      return byte === 0xa0 || byte > 0xfc ? kInvalid : kLead;
    },
  },
};

const tables = new SafeMap();

// Has the single bytes first, then 256 entries for the pairs of each lead byte.
function getTable(encoding) {
  let table = tables.get(encoding);
  if (table !== undefined) return table;

  const { converter: name, privateUse, single } = encodings[encoding];
  const converter = getConverter(name, 0);
  if (converter === undefined) throw new ERR_ENCODING_NOT_SUPPORTED(encoding);

  table = TypedArrayPrototypeFill(new Uint16Array(0x10000), kInvalid);
  const row = new FastBuffer(0x100 * 3);
  for (let byte = 0; byte < 0x100; byte++) {
    table[byte] = byte < 0x80 ? byte : single(byte);
    if (table[byte] !== kLead) continue;

    // A line feed is never a trail byte, so each pair ends up on its own line.
    for (let i = 0; i < 0x100; i++) {
      row[i * 3] = byte;
      row[i * 3 + 1] = i < 0x40 ? 0x20 : i;
      row[i * 3 + 2] = 0x0a;
    }
    const lines = StringPrototypeSplit(decode(converter, row, 1, encoding), '\n');
    for (let i = 0x40; i < 0x100; i++) {
      const code = StringPrototypeCharCodeAt(lines[i], 0);
      const isPrivateUse = code >= 0xe000 && code <= 0xf8ff;
      if (lines[i].length === 1 && (privateUse || !isPrivateUse)) table[(byte << 8) + i] = code;
    }
  }
  tables.set(encoding, table);
  return table;
}

function createDoubleByteDecoder(encoding, fatal) {
  const table = getTable(encoding);
  let lead = 0;

  // Expects type-checked Buffer input
  return (buf, stream) => {
    if (lead === 0 && isAscii(buf)) return buf.latin1Slice();

    // A lead byte kept from the previous chunk can add one more code unit.
    const out = new Uint16Array(buf.length + 1);
    let length = 0;
    for (let i = 0; i < buf.length; i++) {
      const byte = buf[i];
      const code = table[(lead << 8) + byte];
      if (code === kLead) {
        lead = byte;
        continue;
      }
      out[length++] = code;
      if (code === kInvalid && byte < 0x80) out[length++] = byte;
      lead = 0;
    }
    if (!stream && lead !== 0) {
      lead = 0;
      out[length++] = kInvalid;
    }

    const result = new FastBuffer(out.buffer, 0, length * 2);
    if (isBigEndian) result.swap16();
    const string = result.ucs2Slice();
    if (fatal && StringPrototypeIncludes(string, '\ufffd')) {
      lead = 0;
      throw new ERR_ENCODING_INVALID_ENCODED_DATA(encoding, undefined);
    }
    return string;
  };
}

module.exports = { createDoubleByteDecoder };
