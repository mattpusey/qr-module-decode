'use strict';

class QRDecodeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'QRDecodeError';
    this.code = code;
  }
}

module.exports = QRDecodeError;
