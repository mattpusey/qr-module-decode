/** A module is 0 or false for light, and 1 or true for dark. */
export type QRModule = number | boolean;
export type QRModuleArray = readonly QRModule[] | Uint8Array | Uint8ClampedArray | Int8Array;
export type QRModuleRow = QRModuleArray | string;
export type QRModules = QRModuleArray | readonly QRModuleRow[];

export type QRErrorCorrectionLevel = 'L' | 'M' | 'Q' | 'H';
export type QRMaskPattern = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type QRDataMode = 'numeric' | 'alphanumeric' | 'byte' | 'kanji' | 'hanzi';
export type QRSegment =
  | { mode: QRDataMode; count: number }
  | { mode: 'eci'; assignment: number };

export interface QRDecodeResult {
  bytes: Uint8Array;
  text: string | null;
  segments: QRSegment[];
  version: number;
  errorCorrectionLevel: QRErrorCorrectionLevel;
  maskPattern: QRMaskPattern;
}

export type QRDecodeErrorCode =
  | 'QR_INTEGRITY'
  | 'QR_PADDING'
  | 'QR_PAYLOAD'
  | 'QR_UNSUPPORTED_MODE';

export declare class QRDecodeError extends Error {
  private readonly entryPoint: void;
  constructor(code: QRDecodeErrorCode, message: string);
  code: QRDecodeErrorCode;
}

export declare function decode(modules: QRModules): QRDecodeResult;
