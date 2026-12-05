'use strict';

const QRDecodeError = require('./lib/error');
const readCodewords = require('./lib/matrix');
const readPayload = require('./lib/payload');
const readData = require('./lib/reed-solomon');

function decode(modules) {
  const symbol = readCodewords(modules);
  return readPayload(readData(symbol), symbol.version);
}

exports.decode = decode;
exports.QRDecodeError = QRDecodeError;
