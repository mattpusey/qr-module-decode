'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const QRCode = require('qrcode');
const toSJIS = require('qrcode/helper/to-sjis');
const ReedSolomonEncoder = require('qrcode/lib/core/reed-solomon-encoder');
const { decode, QRDecodeError } = require('qr-module-decode');
const segnoFixtures = require('./fixtures/segno.json');

function createSymbol(payload, options) {
  return QRCode.create(payload, options).modules;
}

function corrupt(symbol, ...coordinates) {
  const modules = symbol.data.slice();
  for (const [x, y] of coordinates) modules[y * symbol.size + x] ^= 1;
  return modules;
}

function expectIntegrityError(modules, message) {
  assert.throws(() => decode(modules), error => {
    assert.ok(error instanceof QRDecodeError);
    assert.equal(error.code, 'QR_INTEGRITY');
    if (message) assert.match(error.message, message);
    return true;
  });
}

function assertPayload(modules, bytes, text, message) {
  const result = decode(modules);
  assert.deepEqual({ bytes: result.bytes, text: result.text }, { bytes: Uint8Array.from(bytes), text }, message);
  return result;
}

function reencodeWithChangedData(payload, changeData, {
  version = 1, errorCorrectionLevel = 'L', parityLength = 7,
} = {}) {
  const symbol = createSymbol(payload, { version, errorCorrectionLevel, maskPattern: 0 });
  const positions = [];
  let upwards = true;
  for (let right = symbol.size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let row = 0; row < symbol.size; row++) {
      const y = upwards ? symbol.size - 1 - row : row;
      for (const x of [right, right - 1]) {
        if (!symbol.isReserved(y, x)) positions.push([x, y]);
      }
    }
    upwards = !upwards;
  }

  // This test helper uses single-block symbols. Leave any remainder modules untouched.
  const data = new Uint8Array(Math.floor(positions.length / 8) - parityLength);
  for (const [i, [x, y]] of positions.slice(0, data.length * 8).entries()) {
    const bit = symbol.get(y, x) ^ Number((x + y) % 2 === 0);
    data[i >> 3] |= bit << (7 - i % 8);
  }
  changeData(data);
  const codewords = [...data, ...new ReedSolomonEncoder(parityLength).encode(data)];

  const modules = symbol.data.slice();
  for (const [i, [x, y]] of positions.slice(0, codewords.length * 8).entries()) {
    const bit = (codewords[i >> 3] >> (7 - i % 8)) & 1;
    modules[y * symbol.size + x] = bit ^ Number((x + y) % 2 === 0);
  }
  return modules;
}

function symbolFromFields(...fields) {
  const payloadBits = fields.map(([value, width]) => value.toString(2).padStart(width, '0')).join('');
  return reencodeWithChangedData('1', data => {
    const alignedLength = Math.ceil((payloadBits.length + 4) / 8) * 8;
    const bits = payloadBits.padEnd(alignedLength, '0');
    const dataLength = alignedLength / 8;
    for (let i = 0; i < dataLength; i++) data[i] = Number.parseInt(bits.slice(i * 8, (i + 1) * 8), 2);
    for (let i = dataLength; i < data.length; i++) data[i] = (i - dataLength) % 2 ? 0x11 : 0xec;
  });
}

test('decodes node-qrcode matrices across every version and correction level', () => {
  const payload = [
    { data: '00123405', mode: 'numeric' },
    { data: 'HELLO $%*+-./:', mode: 'alphanumeric' },
    { data: ' café 雪', mode: 'byte' },
  ];
  const shortPayload = [{ data: '012Aé', mode: 'byte' }];
  for (let version = 1; version <= 40; version++) {
    for (const [i, errorCorrectionLevel] of ['L', 'M', 'Q', 'H'].entries()) {
      const segments = version <= 3 ? shortPayload : payload;
      const expected = segments.map(segment => segment.data).join('');
      const expectedSegments = segments.map(({ mode, data }) => ({
        mode,
        count: mode === 'byte' ? Buffer.byteLength(data) : data.length,
      }));
      const maskPattern = (version + i) % 8;
      const symbol = createSymbol(segments, { version, errorCorrectionLevel, maskPattern });
      assert.deepEqual(
        decode(symbol.data),
        {
          text: expected,
          bytes: new TextEncoder().encode(expected),
          segments: expectedSegments,
          version,
          errorCorrectionLevel,
          maskPattern,
        },
        `version ${version}, level ${errorCorrectionLevel}, mask ${maskPattern}`,
      );
    }
  }
});

test('accepts arrays, byte-sized typed arrays, and string rows without changing the input', () => {
  const symbol = createSymbol('MODULES', { version: 1, errorCorrectionLevel: 'M', maskPattern: 2 });
  const rows = Array.from({ length: symbol.size }, (_, row) =>
    Array.from(symbol.data.subarray(row * symbol.size, (row + 1) * symbol.size), Boolean));
  const snapshot = rows.map(row => row.slice());
  const expected = {
    bytes: new TextEncoder().encode('MODULES'),
    text: 'MODULES',
    segments: [{ mode: 'alphanumeric', count: 7 }],
    version: 1,
    errorCorrectionLevel: 'M',
    maskPattern: 2,
  };
  assert.deepEqual(decode(rows), expected);
  assert.deepEqual(decode(Array.from(symbol.data)), expected);
  for (const ArrayType of [Uint8Array, Uint8ClampedArray, Int8Array]) {
    assert.deepEqual(decode(ArrayType.from(symbol.data)), expected);
    assert.deepEqual(decode(rows.map(row => ArrayType.from(row))), expected);
  }
  assert.deepEqual(decode(rows.map(row => row.map(Number).join(''))), expected);
  assert.deepEqual(rows, snapshot);
});

test('reports the encoded mode even when different modes produce the same payload', () => {
  const text = 'ABC 123';
  for (const mode of ['alphanumeric', 'byte']) {
    const symbol = createSymbol([{ data: text, mode }]);
    const result = decode(symbol.data);
    assert.equal(result.text, text);
    assert.deepEqual(result.segments, [{ mode, count: text.length }]);
  }
});

test('preserves arbitrary bytes and joins consecutive byte segments before decoding text', () => {
  const binary = Buffer.from([0, 0xff, 0x80, 0xec, 0x11]);
  const symbol = createSymbol([{ data: binary, mode: 'byte' }]);
  assert.deepEqual(decode(symbol.data).bytes, Uint8Array.from(binary));

  const utf8 = Buffer.from('雪');
  const split = createSymbol([
    { data: utf8.subarray(0, 2), mode: 'byte' },
    { data: utf8.subarray(2), mode: 'byte' },
  ]);
  assertPayload(split.data, utf8, '雪');
  assert.deepEqual(decode(split.data).segments, [
    { mode: 'byte', count: 2 },
    { mode: 'byte', count: 1 },
  ]);
});

test('handles shortened terminators, exact capacity and byte counts larger than 255', () => {
  const text = '01234567890123456789012345678901234567890';
  const fullNumeric = createSymbol(text, { version: 1, errorCorrectionLevel: 'L' });
  assertPayload(fullNumeric.data, Buffer.from(text), text);

  // Two byte segments each use a 12-bit header and 64 data bits, filling the 152 available bits.
  const exact = createSymbol([
    { data: 'abcdefgh', mode: 'byte' },
    { data: 'ijklmnop', mode: 'byte' },
  ], { version: 1, errorCorrectionLevel: 'L' });
  assertPayload(exact.data, Buffer.from('abcdefghijklmnop'), 'abcdefghijklmnop');

  const bytes = Buffer.alloc(260, 0x61);
  const longByte = createSymbol([{ data: bytes, mode: 'byte' }], { version: 10, errorCorrectionLevel: 'L' });
  assertPayload(longByte.data, bytes, bytes.toString('ascii'));
});

test('decodes Kanji mode and reconstructs the Shift JIS payload bytes', () => {
  const text = '茨漢字熙';
  const symbol = createSymbol([{ data: text, mode: 'kanji' }], { toSJISFunc: toSJIS });
  const bytes = Buffer.alloc(text.length * 2);
  for (const [i, character] of Array.from(text).entries()) bytes.writeUInt16BE(toSJIS(character), i * 2);
  assertPayload(symbol.data, bytes, text);
  assert.deepEqual(decode(symbol.data).segments, [{ mode: 'kanji', count: 4 }]);
});

test('decodes Hanzi and ECI byte segments from independently encoded Segno fixtures', () => {
  for (const { options, rows, hex, text, segments } of segnoFixtures) {
    const result = assertPayload(rows, Buffer.from(hex, 'hex'), text, options);
    assert.deepEqual(result.segments, segments, options);
  }
});

test('rejects unassigned Kanji and Hanzi pairs with valid parity', () => {
  for (const value of [0x3f, 0x49e, 0x1fff]) {
    assert.throws(() => decode(symbolFromFields([8, 4], [1, 8], [value, 13])),
      { code: 'QR_PAYLOAD', message: /Invalid QR kanji/ });
  }
  for (const value of [0x5e, 0x5f, 0x60, 0x1fff]) {
    assert.throws(() => decode(symbolFromFields([13, 4], [1, 4], [1, 8], [value, 13])),
      { code: 'QR_PAYLOAD', message: /Invalid QR hanzi/ });
  }
});

test('decodes Windows-31J Kanji extensions, including aliases', () => {
  const kanji = symbolFromFields([8, 4], [3, 8], [0x1f, 13], [0x480, 13], [0x4d0, 13]);
  assertPayload(kanji, [0x81, 0x5f, 0x87, 0x40, 0x87, 0x90], '＼①≒');
});

test('uses the same Hanzi text mappings as byte segments under ECI 29', () => {
  const bytes = [0xa1, 0xa4, 0xa1, 0xaa];
  const hanzi = symbolFromFields([13, 4], [1, 4], [2, 8], [3, 13], [9, 13]);
  const eci = symbolFromFields([7, 4], [29, 8], [4, 4], [4, 8], [0xa1a4, 16], [0xa1aa, 16]);
  assertPayload(hanzi, bytes, '·—');
  assertPayload(eci, bytes, '·—');
});

test('chooses a single encoding for all default byte segments and preserves BOMs', () => {
  const mixed = createSymbol([
    { data: Buffer.of(0xe9), mode: 'byte' },
    { data: '5', mode: 'numeric' },
    { data: Buffer.of(0xc3, 0xa9), mode: 'byte' },
  ]);
  assertPayload(mixed.data, [0xe9, 0x35, 0xc3, 0xa9], 'é5Ã©');
  const bom = createSymbol([{ data: '\ufeffA', mode: 'byte' }]);
  assertPayload(bom.data, [0xef, 0xbb, 0xbf, 0x41], '\ufeffA');
});

test('decodes CP437 and ISO-8859 ECI and preserves bytes for unknown or invalid text', () => {
  const samples = [
    [0, 0x82, 'é'], [2, 0x82, 'é'], [4, 0xa1, 'Ą'], [5, 0xa1, 'Ħ'],
    [6, 0xa1, 'Ą'], [7, 0xa1, 'Ё'], [8, 0xac, '،'], [9, 0xa1, '‘'],
    [10, 0xaa, '×'], [11, 0xd0, 'Ğ'], [12, 0xa1, 'Ą'], [13, 0xa1, 'ก'],
    [15, 0xa1, '”'], [16, 0xa1, 'Ḃ'], [17, 0xa4, '€'], [18, 0xa1, 'Ą'],
    [4, 0x80, '\u0080'], [5, 0xa5, null], [14, 0xa1, null],
  ];
  for (const [assignment, byte, text] of samples) {
    const modules = symbolFromFields([7, 4], [assignment, 8], [4, 4], [1, 8], [byte, 8]);
    assertPayload(modules, [byte], text, `ECI ${assignment}, byte ${byte}`);
  }
});

test('accepts legal two- and three-byte ECI forms and keeps numeric bytes as ASCII', () => {
  for (const [value, width] of [[0x801a, 16], [0xc0001a, 24]]) {
    const utf8 = symbolFromFields([7, 4], [value, width], [4, 4], [2, 8], [0xc3a9, 16]);
    const result = assertPayload(utf8, [0xc3, 0xa9], 'é');
    assert.deepEqual(result.segments, [{ mode: 'eci', assignment: 26 }, { mode: 'byte', count: 2 }]);
  }
  const withNumeric = symbolFromFields(
    [7, 4], [25, 8], [4, 4], [4, 8], [0xfeff, 16], [0x0041, 16],
    [1, 4], [1, 10], [5, 4],
  );
  assertPayload(withNumeric, [0xfe, 0xff, 0, 0x41, 0x35], '\ufeffA5');
});

test('handles empty, unsupported and truncated symbols with valid parity', () => {
  const empty = assertPayload(symbolFromFields(), [], '');
  assert.deepEqual(empty.segments, []);
  for (const mode of [3, 5, 9]) {
    assert.throws(() => decode(symbolFromFields([mode, 4])), { code: 'QR_UNSUPPORTED_MODE' });
  }
  const truncated = symbolFromFields([4, 4], [18, 8]);
  assert.throws(() => decode(truncated), { code: 'QR_PAYLOAD', message: /ends inside a segment/ });
});

test('rejects incorrect padding even when the Reed–Solomon parity matches', () => {
  // Numeric "1" uses 18 payload bits, 4 terminator bits and 2 zero alignment bits.
  const good = reencodeWithChangedData('1', data => {
    assert.deepEqual([...data.slice(2, 6)], [0x40, 0xec, 0x11, 0xec]);
  });
  assertPayload(good, Buffer.from('1'), '1');

  const wrongAlignment = reencodeWithChangedData('1', data => { data[2] |= 1; });
  assert.throws(() => decode(wrongAlignment), { code: 'QR_PADDING', message: /byte-alignment/ });

  const wrongFirstPad = reencodeWithChangedData('1', data => { data[3] = 0; });
  const wrongLaterPad = reencodeWithChangedData('1', data => { data[4] = 0xec; });
  for (const modules of [wrongFirstPad, wrongLaterPad]) {
    assert.throws(() => decode(modules), { code: 'QR_PADDING', message: /alternate/ });
  }

  const fullNumeric = '01234567890123456789012345678901234567890';
  const wrongTerminator = reencodeWithChangedData(fullNumeric, data => { data[18] |= 1; });
  assert.throws(() => decode(wrongTerminator), { code: 'QR_PADDING', message: /shortened terminator/ });

  const versionTwoPayload = [{ data: 'A', mode: 'byte' }];
  const versionTwoOptions = { version: 2, errorCorrectionLevel: 'H', parityLength: 28 };
  const wrongVersionTwoPad = reencodeWithChangedData(versionTwoPayload, data => {
    assert.equal(data[3], 0xec);
    data[3] = 0;
  }, versionTwoOptions);
  assert.throws(() => decode(wrongVersionTwoPad), { code: 'QR_PADDING', message: /alternate/ });
});

test('exposes the native ES module through both package imports and matches CommonJS results', async () => {
  const nodeEntry = await import('qr-module-decode');
  const directEntry = await import('qr-module-decode/index.mjs');
  const browserEntry = await import('../index.mjs');
  assert.equal(nodeEntry, browserEntry);
  assert.equal(directEntry, browserEntry);

  const text = 'browser café 雪';
  const symbol = createSymbol([{ data: text, mode: 'byte' }], { version: 3, errorCorrectionLevel: 'Q', maskPattern: 4 });
  assert.deepEqual(nodeEntry.decode(symbol.data), decode(symbol.data));
  const expected = {
    bytes: new TextEncoder().encode(text),
    text,
    segments: [{ mode: 'byte', count: Buffer.byteLength(text) }],
    version: 3,
    errorCorrectionLevel: 'Q',
    maskPattern: 4,
  };
  assert.deepEqual(browserEntry.decode(symbol.data), expected);
  const bad = corrupt(symbol, [symbol.size - 1, symbol.size - 1]);
  for (const entry of [decode, nodeEntry.decode]) {
    assert.throws(() => entry(bad), { code: 'QR_INTEGRITY' });
  }
});

test('rejects errors in both data and parity codewords, including correctable errors', () => {
  const symbol = createSymbol('HELLO', { version: 1, errorCorrectionLevel: 'L', maskPattern: 0 });
  // A version 1-L block has 19 data codewords followed by 7 parity codewords.
  expectIntegrityError(corrupt(symbol, [20, 20]), /Reed–Solomon/);
  expectIntegrityError(corrupt(symbol, [10, 9]), /Reed–Solomon/);
  // Identical bit errors in two codewords cancel at the first polynomial root only.
  expectIntegrityError(corrupt(symbol, [20, 20], [20, 16]), /Reed–Solomon/);
});

test('rejects a flip in either copy of the BCH-protected format or version information', () => {
  const symbol = createSymbol('METADATA', { version: 7 });
  expectIntegrityError(corrupt(symbol, [8, 0]), /format/);
  expectIntegrityError(corrupt(symbol, [symbol.size - 1, 8]), /format/);
  expectIntegrityError(corrupt(symbol, [symbol.size - 11, 0]), /version/);
  expectIntegrityError(corrupt(symbol, [0, symbol.size - 11]), /version/);
});

test('rejects every single-module flip in a symbol with interleaved blocks and remainder bits', () => {
  const symbol = createSymbol('INTEGRITY', { version: 5, errorCorrectionLevel: 'Q' });
  assert.equal(decode(symbol.data).text, 'INTEGRITY');
  for (let y = 0; y < symbol.size; y++) {
    for (let x = 0; x < symbol.size; x++) {
      expectIntegrityError(corrupt(symbol, [x, y]));
    }
  }
});

test('rejects invalid dimensions, ragged rows and values outside the module alphabet', () => {
  assert.throws(() => decode('not a matrix'), TypeError);
  assert.throws(() => decode(new Uint8Array(22 * 22)), /square QR Model 2/);
  assert.throws(() => decode(Array.from({ length: 21 }, () => [0])), /Row 0/);
  const bad = new Uint8Array(21 * 21);
  bad[15] = 2;
  assert.throws(() => decode(bad), /Module at \(15, 0\)/);
  const strings = Array(21).fill('0'.repeat(21));
  strings[8] = 'x' + '0'.repeat(20);
  assert.throws(() => decode(strings), /Module at \(0, 8\) in a string row/);
});
