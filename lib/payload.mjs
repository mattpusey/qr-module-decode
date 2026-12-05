import QRDecodeError from './error.mjs';
import { cp437, hanziValues, iso8859, kanjiValues } from './charset-data.mjs';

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
  ...iso8859,
  [0, cp437],
  [1, 'latin1'],
  [2, cp437],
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
  const kanji = mode === KANJI;
  const validValues = kanji ? kanjiValues : hanziValues;
  const rowLength = kanji ? 0xc0 : 0x60;
  for (let i = 0; i < count; i++) {
    const value = bits.read(13);
    if ((validValues.charCodeAt(value >> 3) & (1 << (value & 7))) === 0) {
      throw new QRDecodeError('QR_PAYLOAD', `Invalid QR ${dataModes[mode].name} value 0x${value.toString(16)}`);
    }
    const relative = (Math.floor(value / rowLength) << 8) | (value % rowLength);
    // The encoded value collapses two ranges of the original character set.
    const base = kanji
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
  if (typeof encoding === 'object') {
    const { start, characters } = encoding;
    const text = Array.from(bytes, byte =>
      byte < start ? String.fromCharCode(byte) : characters[byte - start]).join('');
    return text.includes('\ufffd') ? null : text;
  }

  try {
    const decoder = new TextDecoder(encoding === 'gb2312' ? 'gb18030' : encoding, {
      fatal: true,
      ignoreBOM: true,
    });
    // Node 20's one-shot Windows-1252 decoder treats some bytes as Latin-1.
    const text = decoder.decode(bytes, { stream: true }) + decoder.decode();
    // Hanzi pairs are validated against GB2312. These two assignments differ in GB18030.
    return encoding === 'gb2312' ? text.replaceAll('·', '・').replaceAll('—', '―') : text;
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
    return null;
  }
}

function decodeRuns(chunks) {
  // Adjacent chunks can form a single encoded character.
  const runs = [];
  for (let start = 0; start < chunks.length;) {
    const { encoding } = chunks[start];
    let end = start + 1;
    while (end < chunks.length && chunks[end].encoding === encoding) end++;
    const bytes = concatenate(chunks.slice(start, end).map(chunk => chunk.bytes));
    runs.push({ bytes, encoding });
    start = end;
  }

  const defaultEncoding = runs.some(({ bytes, encoding }) =>
    encoding === 'default' && decodeText(bytes, 'utf-8') === null) ? 'latin1' : 'utf-8';
  const textParts = runs.map(({ bytes, encoding }) =>
    decodeText(bytes, encoding === 'default' ? defaultEncoding : encoding));
  return textParts.includes(null) ? null : textParts.join('');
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
        chunks.push({ bytes: readDoubleByteCharacters(bits, count, mode), encoding: 'gb2312' });
        break;
    }
  }

  return {
    bytes: concatenate(chunks.map(chunk => chunk.bytes)),
    text: decodeRuns(chunks),
    segments,
  };
}
