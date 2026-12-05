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

Pass a square array of rows or a flat row-major array. Each module is `1` or `true` for dark and `0` or `false` for light. Flat `Uint8Array` values and typed rows are also accepted. Place the finder patterns at the top left, top right, and bottom left, and pass just the symbol without its quiet zone. Versions 1–40 have side lengths from 21 to 177 modules.

- `bytes` contains the payload as a browser `Uint8Array` or a Node.js `Buffer`. Byte segments retain their original bytes. Numeric and alphanumeric segments produce ASCII, Kanji segments produce Shift JIS, and Hanzi segments produce GB2312.
- `text` is the decoded string. Byte segments without an ECI assignment are interpreted as UTF-8 if valid, falling back to ISO-8859-1. Supported ECI encodings include ISO-8859-1, Shift JIS, Windows-1250/1251/1252/1256, UTF-16BE, UTF-8, ASCII, Big5, GB18030, and EUC-KR. An unsupported ECI encoding or invalid text under an explicit encoding produces `text: null` while preserving `bytes`. Use `bytes` for binary data.
- `version` is the symbol version from 1 to 40. `errorCorrectionLevel` is `L`, `M`, `Q`, or `H`. `maskPattern` is the mask number from 0 to 7.
- `segments` lists encoded segments in symbol order. Data segments have `{ mode, count }`. The mode is `numeric`, `alphanumeric`, `byte`, `kanji`, or `hanzi`. The count is in bytes for byte mode and in characters for the other data modes. ECI segments have `{ mode: 'eci', assignment }`.

To check that a symbol contains only alphanumeric segments:

```js
const alphanumericOnly = segments.length > 0 && segments.every(s => s.mode === 'alphanumeric');
```

The decoder throws `QRDecodeError` with code `QR_INTEGRITY` when a Reed–Solomon syndrome is nonzero, even if the error could be corrected. It also rejects invalid or mismatched BCH-protected metadata, damaged function patterns, and nonzero remainder bits. Integrity checks detect corruption within their mathematical limits.

After checking Reed–Solomon parity, the decoder validates any shortened terminator bits, zero bits used to reach the next byte boundary, and the alternating `0xEC` and `0x11` pad codewords. Invalid padding throws `QRDecodeError` with code `QR_PADDING`, including when the parity matches.

Invalid module arrays throw `TypeError`. Invalid payload syntax and unsupported modes throw `QRDecodeError` with code `QR_PAYLOAD` or `QR_UNSUPPORTED_MODE`. FNC1 and structured append are unsupported.

## Tests

```sh
npm ci
npm test
```

The tests cover all 40 versions, four correction levels, and eight masks, plus ECI and Hanzi fixtures. They inject module errors and generate invalid padding with valid Reed–Solomon parity. [node-qrcode](https://github.com/soldair/node-qrcode) · [Segno](https://github.com/heuer/segno)
