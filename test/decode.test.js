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
  assert.deepEqual({ bytes: result.bytes, text: result.text }, { bytes, text }, message);
}

function reencodeWithChangedData(payload, changeData) {
  const symbol = createSymbol(payload, { version: 1, errorCorrectionLevel: 'L', maskPattern: 0 });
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

  // Version 1-L has one block with 19 data codewords and 7 parity codewords.
  const data = new Uint8Array(19);
  for (const [i, [x, y]] of positions.slice(0, data.length * 8).entries()) {
    const bit = symbol.get(y, x) ^ Number((x + y) % 2 === 0);
    data[i >> 3] |= bit << (7 - i % 8);
  }
  changeData(data);
  const codewords = [...data, ...new ReedSolomonEncoder(7).encode(data)];

  const modules = symbol.data.slice();
  for (const [i, [x, y]] of positions.entries()) {
    const bit = (codewords[i >> 3] >> (7 - i % 8)) & 1;
    modules[y * symbol.size + x] = bit ^ Number((x + y) % 2 === 0);
  }
  return modules;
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
          bytes: Buffer.from(expected),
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

test('accepts boolean matrices and flat numeric arrays without changing the input', () => {
  const symbol = createSymbol('MODULES', { version: 1, errorCorrectionLevel: 'M', maskPattern: 2 });
  const rows = Array.from({ length: symbol.size }, (_, row) =>
    Array.from(symbol.data.subarray(row * symbol.size, (row + 1) * symbol.size), Boolean));
  const snapshot = rows.map(row => row.slice());
  const expected = {
    bytes: Buffer.from('MODULES'),
    text: 'MODULES',
    segments: [{ mode: 'alphanumeric', count: 7 }],
    version: 1,
    errorCorrectionLevel: 'M',
    maskPattern: 2,
  };
  assert.deepEqual(decode(rows), expected);
  assert.deepEqual(decode(Array.from(symbol.data)), expected);
  assert.deepEqual(decode(rows.map(row => Uint8Array.from(row))), expected);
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
  assert.deepEqual(decode(symbol.data).bytes, binary);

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
    const matrix = rows.map(row => Array.from(row, Number));
    assertPayload(matrix, Buffer.from(hex, 'hex'), text, options);
    assert.deepEqual(decode(matrix).segments, segments, options);
  }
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
});

test('supports named Node ESM imports and a native browser module without Buffer', async () => {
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
  const nodeBuffer = globalThis.Buffer;
  try {
    globalThis.Buffer = undefined;
    assert.deepEqual(browserEntry.decode(symbol.data), expected);
  } finally {
    globalThis.Buffer = nodeBuffer;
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
});
