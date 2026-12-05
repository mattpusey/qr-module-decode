import QRDecodeError from './lib/error.mjs';
import readCodewords from './lib/matrix.mjs';
import readPayload from './lib/payload.mjs';
import readData from './lib/reed-solomon.mjs';

export function decode(modules) {
  const symbol = readCodewords(modules);
  const { bytes, text, segments } = readPayload(readData(symbol), symbol.version);
  return {
    bytes: typeof Buffer === 'undefined' ? bytes : Buffer.from(bytes),
    text,
    segments,
    version: symbol.version,
    errorCorrectionLevel: symbol.level,
    maskPattern: symbol.maskPattern,
  };
}

export { QRDecodeError };
