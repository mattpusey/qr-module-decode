import type { QRDecodeErrorCode } from './index.cjs';

export * from './index.cjs';

export declare class QRDecodeError extends Error {
  private readonly entryPoint: void;
  constructor(code: QRDecodeErrorCode, message: string);
  code: QRDecodeErrorCode;
}
