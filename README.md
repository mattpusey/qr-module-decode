# qr-module-decode

Decode a QR Code Model 2 symbol directly from its modules in modern browsers and Node.js 20 or later. The library has no runtime dependencies.

## Usage

In Node.js, use `require('qr-module-decode')` or a named ES module import.

```js
import { decode } from 'qr-module-decode';

const { bytes, text, version, errorCorrectionLevel, maskPattern, segments } = decode(modules);
```

ES module imports from Git work with `--ignore-scripts`, including `import { decode } from 'qr-module-decode/index.mjs'`. CommonJS from Git uses the output of `npm run build`.

In a browser, serve `index.mjs` and its `lib/` directory together. The browser can load them directly as ES modules.

```html
<script type="module">
  import { decode } from './qr-module-decode/index.mjs';

  const payload = decode(modules);
</script>
```

Pass a square array of rows or a flat row-major array. Each module is `1` or `true` for dark and `0` or `false` for light. Flat inputs and individual rows can use `Uint8Array`, `Uint8ClampedArray`, or `Int8Array`. Rows can also be strings of `0` and `1`. Place the finder patterns at the top left, top right, and bottom left, and pass just the symbol without its quiet zone. Versions 1–40 have side lengths from 21 to 177 modules.

- `bytes` is always a `Uint8Array`. Byte segments retain their original bytes. Numeric and alphanumeric segments produce ASCII, Kanji segments produce Windows-31J byte pairs within the QR Kanji ranges, and Hanzi segments produce GB2312. The combined bytes can mix encodings. For example, a UTF-16BE byte segment for `A` followed by numeric `5` produces `00 41 35`. Use `text` for decoded characters or `bytes` to preserve binary data.
- `text` is the decoded string. All byte segments without an ECI assignment use the same encoding for the symbol. If every contiguous run of those segments is valid UTF-8, they use UTF-8. Otherwise they use ISO-8859-1. UTF-8 and UTF-16BE byte-order marks are retained as U+FEFF. Kanji text follows WHATWG Shift JIS mappings, including U+FF3C for bytes `81 5F`. Hanzi text follows WHATWG GB18030 mappings, including U+00B7 for `A1 A4` and U+2014 for `A1 AA`.
- Supported ECI encodings include CP437, ISO-8859-1 through -11 and -13 through -16, Shift JIS, Windows-1250/1251/1252/1256, UTF-16BE, UTF-8, ASCII, Big5, GB18030, and EUC-KR. The decoder accepts the legal one-, two-, and three-byte ECI designators. An unsupported ECI encoding or invalid text under an explicit encoding produces `text: null` while preserving `bytes`.
- `version` is the symbol version from 1 to 40. `errorCorrectionLevel` is `L`, `M`, `Q`, or `H`. `maskPattern` is the mask number from 0 to 7.
- `segments` lists encoded segments in symbol order. Data segments have `{ mode, count }`. The mode is `numeric`, `alphanumeric`, `byte`, `kanji`, or `hanzi`. The count is in bytes for byte mode and in characters for the other data modes. ECI segments have `{ mode: 'eci', assignment }`.

To check that a symbol contains only alphanumeric segments:

```js
const alphanumericOnly = segments.length > 0 && segments.every(s => s.mode === 'alphanumeric');
```

The decoder throws `QRDecodeError` with code `QR_INTEGRITY` when a Reed–Solomon syndrome is nonzero, even if the error could be corrected. It also rejects invalid or mismatched BCH-protected metadata, damaged function patterns, and nonzero remainder bits. Integrity checks detect corruption within their mathematical limits.

After checking Reed–Solomon parity, the decoder validates any shortened terminator bits, zero bits used to reach the next byte boundary, and the alternating `0xEC` and `0x11` pad codewords. Invalid padding throws `QRDecodeError` with code `QR_PADDING`, including when the parity matches.

Invalid module arrays throw `TypeError`. Invalid payload syntax, including unassigned Kanji or Hanzi values, throws `QRDecodeError` with code `QR_PAYLOAD`. FNC1 and structured append throw `QR_UNSUPPORTED_MODE`. Use the `code` field to identify decode errors across CommonJS and ESM entry points, which have separate error constructors.

## Tests

```sh
npm ci
npm test
```

The tests cover all 40 versions, four correction levels, and eight masks, plus ECI and Hanzi fixtures. They inject module errors and generate invalid padding with valid Reed–Solomon parity. [node-qrcode](https://github.com/soldair/node-qrcode) · [Segno](https://github.com/heuer/segno)
