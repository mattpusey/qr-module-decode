'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const QRCode = require('qrcode');
const toSJIS = require('qrcode/helper/to-sjis');
const { decode, QRDecodeError } = require('..');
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
      const maskPattern = (version + i) % 8;
      const symbol = createSymbol(segments, { version, errorCorrectionLevel, maskPattern });
      assert.deepEqual(
        decode(symbol.data),
        { text: expected, bytes: Buffer.from(expected) },
        `version ${version}, level ${errorCorrectionLevel}, mask ${maskPattern}`,
      );
    }
  }
});

test('accepts boolean matrices and flat numeric arrays without changing the input', () => {
  const symbol = createSymbol('MODULES');
  const rows = Array.from({ length: symbol.size }, (_, row) =>
    Array.from(symbol.data.subarray(row * symbol.size, (row + 1) * symbol.size), Boolean));
  const snapshot = rows.map(row => row.slice());
  const expected = { bytes: Buffer.from('MODULES'), text: 'MODULES' };
  assert.deepEqual(decode(rows), expected);
  assert.deepEqual(decode(Array.from(symbol.data)), expected);
  assert.deepEqual(decode(rows.map(row => Uint8Array.from(row))), expected);
  assert.deepEqual(rows, snapshot);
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
  assert.deepEqual(decode(split.data), { bytes: utf8, text: '雪' });
});

test('handles a shortened terminator and byte counts larger than 255', () => {
  const text = '01234567890123456789012345678901234567890';
  const fullNumeric = createSymbol(text, { version: 1, errorCorrectionLevel: 'L' });
  assert.deepEqual(decode(fullNumeric.data), { bytes: Buffer.from(text), text });

  const bytes = Buffer.alloc(260, 0x61);
  const longByte = createSymbol([{ data: bytes, mode: 'byte' }], { version: 10, errorCorrectionLevel: 'L' });
  assert.deepEqual(decode(longByte.data), { bytes, text: bytes.toString('ascii') });
});

test('decodes Kanji mode and reconstructs the Shift JIS payload bytes', () => {
  const text = '茨漢字熙';
  const symbol = createSymbol([{ data: text, mode: 'kanji' }], { toSJISFunc: toSJIS });
  const bytes = Buffer.alloc(text.length * 2);
  for (const [i, character] of Array.from(text).entries()) bytes.writeUInt16BE(toSJIS(character), i * 2);
  assert.deepEqual(decode(symbol.data), { bytes, text });
});

test('decodes Hanzi and ECI byte segments from independently encoded Segno fixtures', () => {
  for (const { options, rows, hex, text } of segnoFixtures) {
    const matrix = rows.map(row => Array.from(row, Number));
    assert.deepEqual(decode(matrix), { bytes: Buffer.from(hex, 'hex'), text }, options);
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
