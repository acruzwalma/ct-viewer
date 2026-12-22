// Which DICOM encodings the viewer can decode (uncompressed, and JPEG Lossless), and readable
// names for the ones it cannot.

const UNCOMPRESSED: Record<string, true> = {
  '1.2.840.10008.1.2': true, // implicit VR little endian
  '1.2.840.10008.1.2.1': true, // explicit VR little endian
  '1.2.840.10008.1.2.2': true, // explicit VR big endian (retired)
};

const COMPRESSION_NAMES: Record<string, string> = {
  '1.2.840.10008.1.2.1.99': 'Deflated',
  '1.2.840.10008.1.2.4.50': 'JPEG Baseline',
  '1.2.840.10008.1.2.4.51': 'JPEG Extended',
  '1.2.840.10008.1.2.4.57': 'JPEG Lossless',
  '1.2.840.10008.1.2.4.70': 'JPEG Lossless',
  '1.2.840.10008.1.2.4.80': 'JPEG-LS Lossless',
  '1.2.840.10008.1.2.4.81': 'JPEG-LS',
  '1.2.840.10008.1.2.4.90': 'JPEG 2000 Lossless',
  '1.2.840.10008.1.2.4.91': 'JPEG 2000',
  '1.2.840.10008.1.2.5': 'RLE Lossless',
};

export function isUncompressed(transferSyntax: string): boolean {
  return UNCOMPRESSED[transferSyntax] === true;
}

/** JPEG Lossless, in either of its two forms: any predictor, or the first one only. */
export function isJpegLossless(transferSyntax: string): boolean {
  return transferSyntax === '1.2.840.10008.1.2.4.57' || transferSyntax === '1.2.840.10008.1.2.4.70';
}

/** True for the encodings this viewer can read. */
export function canDecode(transferSyntax: string): boolean {
  return isUncompressed(transferSyntax) || isJpegLossless(transferSyntax);
}

export function compressionName(transferSyntax: string): string {
  return COMPRESSION_NAMES[transferSyntax] ?? `transfer syntax ${transferSyntax}`;
}
