'use strict';

const { blockCounts, parityLengths } = require('./block-layout');
const QRDecodeError = require('./error');

// QR Reed–Solomon uses GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1.
const exponent = new Uint8Array(510);
const logarithm = new Uint8Array(256);
let fieldValue = 1;
for (let i = 0; i < 255; i++) {
  exponent[i] = exponent[i + 255] = fieldValue;
  logarithm[fieldValue] = i;
  fieldValue <<= 1;
  if (fieldValue & 0x100) fieldValue ^= 0x11d;
}

function checkSyndromes(block, parityLength, blockIndex) {
  for (let root = 0; root < parityLength; root++) {
    let syndrome = 0;
    for (const byte of block) {
      syndrome = byte ^ (syndrome === 0 ? 0 : exponent[logarithm[syndrome] + root]);
    }
    if (syndrome !== 0) {
      throw new QRDecodeError('QR_INTEGRITY', `QR Reed–Solomon parity check failed in block ${blockIndex + 1}`);
    }
  }
}

function readData({ codewords, version, level }) {
  const blockCount = blockCounts[level][version - 1];
  const parityLength = parityLengths[level][version - 1];
  const shortDataLength = Math.floor(codewords.length / blockCount) - parityLength;
  const shortBlockCount = blockCount - codewords.length % blockCount;
  const blocks = Array.from({ length: blockCount }, (_, i) => {
    const dataLength = shortDataLength + Number(i >= shortBlockCount);
    return { dataLength, bytes: new Uint8Array(dataLength + parityLength) };
  });

  // Data columns are interleaved first, with the extra byte present only in long blocks.
  let offset = 0;
  for (let column = 0; column <= shortDataLength; column++) {
    for (const block of blocks) {
      if (column < block.dataLength) block.bytes[column] = codewords[offset++];
    }
  }
  for (let column = 0; column < parityLength; column++) {
    for (const block of blocks) {
      block.bytes[block.dataLength + column] = codewords[offset++];
    }
  }

  const data = Buffer.alloc(codewords.length - blockCount * parityLength);
  offset = 0;
  for (const [i, block] of blocks.entries()) {
    checkSyndromes(block.bytes, parityLength, i);
    data.set(block.bytes.subarray(0, block.dataLength), offset);
    offset += block.dataLength;
  }
  return data;
}

module.exports = readData;
