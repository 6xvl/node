'use strict';

// Refs: https://encoding.spec.whatwg.org/#euc-kr-decoder

const {
  StringPrototypeCharCodeAt,
  StringPrototypeSplit,
  TypedArrayPrototypeSubarray,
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

const kReplacement = 0xfffd;
const kRowLength = 190; // Trail bytes 0x41 to 0xfe
const kRows = 126; // Lead bytes 0x81 to 0xfe

let index;

// ICU's windows-949 converter has every character of the WHATWG index, but it
// also maps some unassigned pairs to the private use area and drops an ASCII
// byte that follows an invalid lead byte. So only its table is used.
function getIndex() {
  if (index !== undefined) return index;

  const converter = getConverter('windows-949', 0);
  if (converter === undefined) throw new ERR_ENCODING_NOT_SUPPORTED('euc-kr');

  // A line feed is never a trail byte, so each pair ends up on its own line.
  const pairs = new FastBuffer(kRows * kRowLength * 3);
  let offset = 0;
  for (let lead = 0x81; lead <= 0xfe; lead++) {
    for (let trail = 0x41; trail <= 0xfe; trail++) {
      pairs[offset++] = lead;
      pairs[offset++] = trail;
      pairs[offset++] = 0x0a;
    }
  }

  const lines = StringPrototypeSplit(decode(converter, pairs, 1, 'euc-kr'), '\n');
  const table = new Uint16Array(kRows * kRowLength);
  for (let i = 0; i < table.length; i++) {
    const code = lines[i].length === 1 ? StringPrototypeCharCodeAt(lines[i], 0) : kReplacement;
    const isPrivateUse = code >= 0xe000 && code <= 0xf8ff;
    table[i] = isPrivateUse ? kReplacement : code;
  }
  index = table;
  return index;
}

function createEucKrDecoder(fatal) {
  const table = getIndex();
  let lead = 0;

  // Expects type-checked Buffer input
  return (buf, stream) => {
    if (lead === 0 && isAscii(buf)) return buf.latin1Slice();

    // A lead byte kept from the previous chunk can add one more code unit.
    const out = new Uint16Array(buf.length + 1);
    let length = 0;
    let invalid = false;

    for (let i = 0; i < buf.length; i++) {
      const byte = buf[i];
      if (lead !== 0) {
        const code = byte >= 0x41 && byte <= 0xfe ?
          table[(lead - 0x81) * kRowLength + byte - 0x41] : kReplacement;
        lead = 0;
        out[length++] = code;
        if (code === kReplacement) {
          invalid = true;
          if (byte < 0x80) out[length++] = byte;
        }
      } else if (byte < 0x80) {
        out[length++] = byte;
      } else if (byte >= 0x81 && byte <= 0xfe) {
        lead = byte;
      } else {
        out[length++] = kReplacement;
        invalid = true;
      }
    }

    if (!stream && lead !== 0) {
      lead = 0;
      out[length++] = kReplacement;
      invalid = true;
    }

    if (fatal && invalid) {
      lead = 0;
      throw new ERR_ENCODING_INVALID_ENCODED_DATA('euc-kr', undefined);
    }

    const units = TypedArrayPrototypeSubarray(out, 0, length);
    const result = new FastBuffer(units.buffer, units.byteOffset, units.byteLength);
    if (isBigEndian) result.swap16();
    return result.ucs2Slice();
  };
}

module.exports = { createEucKrDecoder };
