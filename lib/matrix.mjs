import QRDecodeError from './error.mjs';

const WHITE = 1;
const BLACK = 2;
const METADATA = 3;

const masks = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0,
  (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
];

function isModuleArray(value) {
  return Array.isArray(value) || (ArrayBuffer.isView(value) && value.BYTES_PER_ELEMENT === 1);
}

function isModuleRow(value) {
  return typeof value === 'string' || isModuleArray(value);
}

function normalize(input) {
  if (!isModuleArray(input)) {
    throw new TypeError('Expected a 2D QR module array or a flat row-major module array');
  }
  const nested = isModuleRow(input[0]);
  const size = nested ? input.length : Math.sqrt(input.length);
  if (!Number.isInteger(size) || size < 21 || size > 177 || (size - 21) % 4 !== 0) {
    throw new TypeError('Expected a square QR Model 2 symbol with sides of 21, 25, …, 177 modules');
  }

  const modules = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    const row = nested ? input[y] : input;
    if (nested && (!isModuleRow(row) || row.length !== size)) {
      throw new TypeError(`Row ${y} must contain ${size} modules`);
    }
    for (let x = 0; x < size; x++) {
      const index = y * size + x;
      const value = row[nested ? x : index];
      if (typeof row === 'string') {
        if (value !== '0' && value !== '1') {
          throw new TypeError(`Module at (${x}, ${y}) in a string row must be '0' or '1'`);
        }
        modules[index] = Number(value);
        continue;
      }
      if (value !== 0 && value !== 1 && value !== false && value !== true) {
        throw new TypeError(`Module at (${x}, ${y}) must be 0, 1, false, or true`);
      }
      modules[index] = Number(value);
    }
  }
  return { modules, size, version: (size - 17) / 4 };
}

function alignmentCenters(size, version) {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((size - 13) / (2 * (count - 1))) * 2;
  return Array.from({ length: count }, (_, i) => i === 0 ? 6 : size - 7 - (count - 1 - i) * step);
}

function functionModules(size, version) {
  const layout = new Uint8Array(size * size);
  const set = (x, y, dark) => { layout[y * size + x] = dark ? BLACK : WHITE; };

  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        set(x, y, ring !== 2 && ring !== 4);
      }
    }
  }

  const centers = alignmentCenters(size, version);
  const last = centers.at(-1);
  for (const cy of centers) {
    for (const cx of centers) {
      if ((cx === 6 && (cy === 6 || cy === last)) || (cx === last && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  set(8, size - 8, true);
  return layout;
}

function bchCode(value, polynomial, parityBits) {
  let remainder = value << parityBits;
  for (let bit = 31 - Math.clz32(remainder); bit >= parityBits; bit--) {
    if ((remainder >>> bit) & 1) remainder ^= polynomial << (bit - parityBits);
  }
  return (value << parityBits) | remainder;
}

const formatWords = Array.from({ length: 32 }, (_, value) => bchCode(value, 0x537, 10) ^ 0x5412);

function readMetadata(modules, size, version, layout) {
  const read = (x, y) => {
    const index = y * size + x;
    layout[index] = METADATA;
    return modules[index];
  };

  let formatA = 0;
  let formatB = 0;
  for (let bit = 0; bit < 15; bit++) {
    if (bit <= 7) {
      formatA |= read(8, bit < 6 ? bit : bit + 1) << bit;
      formatB |= read(size - 1 - bit, 8) << bit;
    } else {
      formatA |= read(bit === 8 ? 7 : 14 - bit, 8) << bit;
      formatB |= read(8, size - 15 + bit) << bit;
    }
  }
  const format = formatWords.indexOf(formatA);
  if (format < 0 || formatA !== formatB) {
    throw new QRDecodeError('QR_INTEGRITY', 'QR format information failed its BCH or duplicate check');
  }

  if (version >= 7) {
    let versionA = 0;
    let versionB = 0;
    for (let bit = 0; bit < 18; bit++) {
      const x = size - 11 + bit % 3;
      const y = Math.floor(bit / 3);
      versionA |= read(x, y) << bit;
      versionB |= read(y, x) << bit;
    }
    if (versionA !== versionB || versionA !== bchCode(version, 0x1f25, 12)) {
      throw new QRDecodeError('QR_INTEGRITY', 'QR version information failed its BCH or duplicate check');
    }
  }
  return { maskPattern: format & 7, level: ['M', 'L', 'H', 'Q'][format >> 3] };
}

export default function readCodewords(input) {
  const { modules, size, version } = normalize(input);
  const layout = functionModules(size, version);
  const { maskPattern, level } = readMetadata(modules, size, version, layout);
  const mask = masks[maskPattern];

  for (let i = 0; i < layout.length; i++) {
    if ((layout[i] === WHITE || layout[i] === BLACK) && modules[i] !== layout[i] - 1) {
      throw new QRDecodeError('QR_INTEGRITY', `QR function pattern differs at (${i % size}, ${Math.floor(i / size)})`);
    }
  }

  const codewords = [];
  let codeword = 0;
  let bitCount = 0;
  let upwards = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let row = 0; row < size; row++) {
      const y = upwards ? size - 1 - row : row;
      for (let x = right; x >= right - 1; x--) {
        const index = y * size + x;
        if (layout[index]) continue;
        codeword = (codeword << 1) | (modules[index] ^ Number(mask(x, y)));
        bitCount++;
        if (bitCount === 8) {
          codewords.push(codeword);
          codeword = 0;
          bitCount = 0;
        }
      }
    }
    upwards = !upwards;
  }
  if (codeword !== 0) {
    throw new QRDecodeError('QR_INTEGRITY', 'QR remainder bits must be zero after unmasking');
  }
  return { codewords, version, level, maskPattern };
}
