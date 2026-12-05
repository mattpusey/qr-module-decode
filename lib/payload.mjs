import QRDecodeError from './error.mjs';

const ALPHANUMERIC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const textEncoder = new TextEncoder();
const NUMERIC = 1;
const ALPHA = 2;
const BYTE = 4;
const ECI = 7;
const KANJI = 8;
const HANZI = 13;

const dataModes = {
  [NUMERIC]: { name: 'numeric', countWidths: [10, 12, 14] },
  [ALPHA]: { name: 'alphanumeric', countWidths: [9, 11, 13] },
  [BYTE]: { name: 'byte', countWidths: [8, 16, 16] },
  [KANJI]: { name: 'kanji', countWidths: [8, 10, 12] },
  [HANZI]: { name: 'hanzi', countWidths: [8, 10, 12] },
};

const eciEncodings = new Map([
  [1, 'latin1'],
  [3, 'latin1'],
  [20, 'shift_jis'],
  [21, 'windows-1250'],
  [22, 'windows-1251'],
  [23, 'windows-1252'],
  [24, 'windows-1256'],
  [25, 'utf-16be'],
  [26, 'utf-8'],
  [27, 'ascii'],
  [28, 'big5'],
  [29, 'gb18030'],
  [30, 'euc-kr'],
  [170, 'ascii'],
]);

class BitReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.offset = 0;
  }

  get remaining() {
    return this.bytes.length * 8 - this.offset;
  }

  read(width) {
    if (width > this.remaining) {
      throw new QRDecodeError('QR_PAYLOAD', 'QR payload ends inside a segment');
    }
    let value = 0;
    for (let i = 0; i < width; i++) {
      const byte = this.bytes[this.offset >> 3];
      const bit = 7 - (this.offset & 7);
      value = (value << 1) | ((byte >> bit) & 1);
      this.offset++;
    }
    return value;
  }
}

function checkPadding(bits) {
  const alignmentBits = (8 - bits.offset % 8) % 8;
  if (bits.read(alignmentBits) !== 0) {
    throw new QRDecodeError('QR_PADDING', 'QR byte-alignment padding must be zero');
  }

  let expected = 0xec;
  while (bits.remaining > 0) {
    if (bits.read(8) !== expected) {
      throw new QRDecodeError('QR_PADDING', 'QR pad codewords must alternate 0xEC and 0x11');
    }
    expected = expected === 0xec ? 0x11 : 0xec;
  }
}

function readECI(bits) {
  const lead = bits.read(8);
  if ((lead & 0x80) === 0) return lead;
  if ((lead & 0xc0) === 0x80) return ((lead & 0x3f) << 8) | bits.read(8);
  if ((lead & 0xe0) === 0xc0) {
    const assignment = ((lead & 0x1f) << 16) | bits.read(16);
    if (assignment <= 999999) return assignment;
  }
  throw new QRDecodeError('QR_PAYLOAD', 'Invalid QR ECI assignment');
}

function readNumeric(bits, count) {
  let text = '';
  for (let offset = 0; offset < count; offset += 3) {
    const digits = Math.min(3, count - offset);
    const value = bits.read(digits * 3 + 1);
    if (value >= 10 ** digits) {
      throw new QRDecodeError('QR_PAYLOAD', 'Invalid QR numeric group');
    }
    text += String(value).padStart(digits, '0');
  }
  return textEncoder.encode(text);
}

function readAlphanumeric(bits, count) {
  let text = '';
  for (let offset = 0; offset < count; offset += 2) {
    const pair = offset + 1 < count;
    const value = bits.read(pair ? 11 : 6);
    if (value >= (pair ? 45 * 45 : 45)) {
      throw new QRDecodeError('QR_PAYLOAD', 'Invalid QR alphanumeric group');
    }
    text += pair ? ALPHANUMERIC[Math.floor(value / 45)] + ALPHANUMERIC[value % 45] : ALPHANUMERIC[value];
  }
  return textEncoder.encode(text);
}

function readBytes(bits, count) {
  const bytes = new Uint8Array(count);
  for (let i = 0; i < count; i++) bytes[i] = bits.read(8);
  return bytes;
}

function readDoubleByteCharacters(bits, count, mode) {
  const bytes = new Uint8Array(count * 2);
  const view = new DataView(bytes.buffer);
  const rowLength = mode === KANJI ? 0xc0 : 0x60;
  for (let i = 0; i < count; i++) {
    const value = bits.read(13);
    const relative = (Math.floor(value / rowLength) << 8) | (value % rowLength);
    // The encoded value collapses two ranges of the original character set.
    const base = mode === KANJI
      ? (relative < 0x1f00 ? 0x8140 : 0xc140)
      : (relative < 0x0a00 ? 0xa1a1 : 0xa6a1);
    view.setUint16(i * 2, base + relative);
  }
  return bytes;
}

function concatenate(chunks) {
  const bytes = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function decodeText(bytes, encoding) {
  if (encoding === null) return null;
  if (encoding === 'latin1') return String.fromCharCode(...bytes);
  if (encoding === 'ascii') {
    return bytes.some(byte => byte > 0x7f) ? null : String.fromCharCode(...bytes);
  }

  try {
    const decoder = new TextDecoder(encoding === 'default' ? 'utf-8' : encoding, {
      fatal: true,
      ignoreBOM: true,
    });
    // Node 20's one-shot Windows-1252 decoder treats some bytes as Latin-1.
    return decoder.decode(bytes, { stream: true }) + decoder.decode();
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
    return encoding === 'default' ? String.fromCharCode(...bytes) : null;
  }
}

export default function readPayload(data, version) {
  const bits = new BitReader(data);
  const versionGroup = version <= 9 ? 0 : version <= 26 ? 1 : 2;
  const segments = [];
  const chunks = [];
  let byteEncoding = 'default';

  while (bits.remaining > 0) {
    if (bits.remaining < 4) {
      if (bits.read(bits.remaining) !== 0) {
        throw new QRDecodeError('QR_PADDING', 'QR shortened terminator bits must be zero');
      }
      break;
    }
    const mode = bits.read(4);
    if (mode === 0) {
      checkPadding(bits);
      break;
    }
    if (mode === ECI) {
      const assignment = readECI(bits);
      byteEncoding = eciEncodings.get(assignment) ?? null;
      segments.push({ mode: 'eci', assignment });
      continue;
    }
    const dataMode = dataModes[mode];
    if (!dataMode) {
      throw new QRDecodeError('QR_UNSUPPORTED_MODE', `Unsupported QR mode ${mode}`);
    }
    if (mode === HANZI && bits.read(4) !== 1) {
      throw new QRDecodeError('QR_UNSUPPORTED_MODE', 'Unsupported QR Hanzi subset');
    }
    const count = bits.read(dataMode.countWidths[versionGroup]);
    segments.push({ mode: dataMode.name, count });
    switch (mode) {
      case NUMERIC:
        chunks.push({ bytes: readNumeric(bits, count), encoding: 'ascii' });
        break;
      case ALPHA:
        chunks.push({ bytes: readAlphanumeric(bits, count), encoding: 'ascii' });
        break;
      case BYTE:
        chunks.push({ bytes: readBytes(bits, count), encoding: byteEncoding });
        break;
      case KANJI:
        chunks.push({ bytes: readDoubleByteCharacters(bits, count, mode), encoding: 'shift_jis' });
        break;
      case HANZI:
        chunks.push({ bytes: readDoubleByteCharacters(bits, count, mode), encoding: 'gb18030' });
        break;
    }
  }

  // Decode adjacent segments of the same encoding together in case a character spans segments.
  const textParts = [];
  for (let start = 0; start < chunks.length;) {
    const { encoding } = chunks[start];
    let end = start + 1;
    while (end < chunks.length && chunks[end].encoding === encoding) end++;
    const bytes = concatenate(chunks.slice(start, end).map(chunk => chunk.bytes));
    textParts.push(decodeText(bytes, encoding));
    start = end;
  }

  return {
    bytes: concatenate(chunks.map(chunk => chunk.bytes)),
    text: textParts.includes(null) ? null : textParts.join(''),
    segments,
  };
}
