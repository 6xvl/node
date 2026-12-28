'use strict';

// Refs: https://encoding.spec.whatwg.org/#euc-kr-decoder

const {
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

let table;

// ICU's windows-949 converter has every character of the WHATWG index, but it
// also maps some unassigned pairs to the private use area and drops an ASCII
// byte that follows an invalid lead byte. So only its table is used.
function createTable() {
  const converter = getConverter('windows-949', 0);
  if (converter === undefined) throw new ERR_ENCODING_NOT_SUPPORTED('euc-kr');

  const codes = TypedArrayPrototypeFill(new Uint16Array(0x8000), 0xfffd);
  const row = new FastBuffer(190 * 3); // Trail bytes 0x41 to 0xfe
  for (let lead = 0x81; lead < 0xff; lead++) {
    // A line feed is never a trail byte, so each pair ends up on its own line.
    for (let i = 0; i < 190; i++) {
      row[i * 3] = lead;
      row[i * 3 + 1] = 0x41 + i;
      row[i * 3 + 2] = 0x0a;
    }
    const lines = StringPrototypeSplit(decode(converter, row, 1, 'euc-kr'), '\n');
    for (let i = 0; i < 190; i++) {
      const code = StringPrototypeCharCodeAt(lines[i], 0);
      const isPrivateUse = code >= 0xe000 && code <= 0xf8ff;
      if (lines[i].length === 1 && !isPrivateUse) codes[((lead - 0x80) << 8) + 0x41 + i] = code;
    }
  }
  return codes;
}

function createEucKrDecoder(fatal) {
  table ??= createTable();
  let lead = 0;

  // Expects type-checked Buffer input
  return (buf, stream) => {
    if (lead === 0 && isAscii(buf)) return buf.latin1Slice();

    // A lead byte kept from the previous chunk can add one more code unit.
    const out = new Uint16Array(buf.length + 1);
    let length = 0;
    for (let i = 0; i < buf.length; i++) {
      const byte = buf[i];
      if (lead !== 0) {
        const code = table[((lead - 0x80) << 8) + byte];
        lead = 0;
        out[length++] = code;
        if (code === 0xfffd && byte < 0x80) out[length++] = byte;
      } else if (byte > 0x80 && byte < 0xff) {
        lead = byte;
      } else {
        out[length++] = byte < 0x80 ? byte : 0xfffd;
      }
    }
    if (!stream && lead !== 0) {
      lead = 0;
      out[length++] = 0xfffd;
    }

    const result = new FastBuffer(out.buffer, 0, length * 2);
    if (isBigEndian) result.swap16();
    const string = result.ucs2Slice();
    if (fatal && StringPrototypeIncludes(string, '\ufffd')) {
      lead = 0;
      throw new ERR_ENCODING_INVALID_ENCODED_DATA('euc-kr', undefined);
    }
    return string;
  };
}

module.exports = { createEucKrDecoder };
