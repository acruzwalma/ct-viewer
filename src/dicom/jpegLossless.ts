// Decodes lossless JPEG (ITU-T T.81 process 14, as DICOM's "JPEG Lossless" transfer syntaxes
// store it): one component, 2 to 16 bits a sample, any of the seven predictors, with or without
// restart intervals. Each sample is a prediction from its neighbours plus a Huffman-coded
// difference, so the result is exactly what the scanner stored.

/** Reads one frame and returns its samples, row by row. */
export function decodeLosslessJpeg(data: Uint8Array): { width: number; height: number; precision: number; samples: Uint16Array } {
  let pos = 0;
  const u16 = () => {
    const v = (data[pos] << 8) | data[pos + 1];
    pos += 2;
    return v;
  };
  if (data[0] !== 0xff || data[1] !== 0xd8) throw new Error('Not a JPEG image.');
  pos = 2;

  let width = 0;
  let height = 0;
  let precision = 0;
  let restart = 0;
  /** Huffman tables by number: for every 16-bit run of input, the length of the code it starts with and its value. */
  const tables: (Uint16Array | undefined)[] = [];
  let table: Uint16Array | undefined;
  let predictor = 1;
  let shift = 0;

  // The headers, up to the start of the compressed data.
  for (;;) {
    while (pos < data.length && data[pos] !== 0xff) pos++;
    while (pos < data.length && data[pos] === 0xff) pos++;
    if (pos >= data.length) throw new Error('JPEG image has no data.');
    const marker = data[pos++];
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
    const length = u16();
    const end = pos + length - 2;
    if (marker === 0xc3) {
      precision = data[pos];
      height = (data[pos + 1] << 8) | data[pos + 2];
      width = (data[pos + 3] << 8) | data[pos + 4];
      if (data[pos + 5] !== 1) throw new Error('Only single-channel lossless JPEG is supported.');
    } else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      throw new Error('This JPEG is not the lossless kind.');
    } else if (marker === 0xc4) {
      let p = pos;
      while (p < end) {
        const id = data[p] & 15;
        const counts = data.subarray(p + 1, p + 17);
        p += 17;
        const lookup = new Uint16Array(65536);
        let code = 0;
        for (let len = 1; len <= 16; len++) {
          for (let n = 0; n < counts[len - 1]; n++) {
            // Every 16-bit run that starts with this code gets its length and value.
            const first = code << (16 - len);
            lookup.fill((len << 8) | data[p++], first, first + (1 << (16 - len)));
            code++;
          }
          code <<= 1;
        }
        tables[id] = lookup;
      }
    } else if (marker === 0xdd) {
      restart = (data[pos] << 8) | data[pos + 1];
    } else if (marker === 0xda) {
      table = tables[data[pos + 2] >> 4];
      const after = pos + 1 + data[pos] * 2;
      predictor = data[after];
      shift = data[after + 2] & 15;
      pos = end;
      break;
    }
    pos = end;
  }
  if (!width || !height || !table) throw new Error('JPEG image is missing its header.');

  // The compressed bits. A 0xFF byte in the data is followed by a zero that is not data; anything
  // else after 0xFF is a marker, which ends the bits there.
  let bits = 0;
  let have = 0;
  const fill = () => {
    while (have <= 24) {
      let b = 0;
      if (pos < data.length) {
        b = data[pos];
        if (b === 0xff) {
          if (data[pos + 1] === 0) pos += 2;
          else b = 0;
        } else pos++;
      }
      bits = ((bits << 8) | b) >>> 0;
      have += 8;
    }
  };
  /** The next difference: a Huffman code for how many bits it takes, then those bits. */
  const difference = (): number => {
    fill();
    const entry = table![(bits >>> (have - 16)) & 0xffff];
    const length = entry >> 8;
    if (!length) throw new Error('JPEG data is damaged.');
    have -= length;
    const size = entry & 0xff;
    if (size === 0) return 0;
    if (size === 16) return 32768;
    fill();
    const v = (bits >>> (have - size)) & ((1 << size) - 1);
    have -= size;
    return v < 1 << (size - 1) ? v - (1 << size) + 1 : v;
  };

  const samples = new Uint16Array(width * height);
  const start = 1 << (precision - shift - 1);
  // Rows between restarts; with none, the whole picture is one run.
  const rowsPerRun = restart ? Math.max(1, Math.round(restart / width)) : height;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    if (restart && y > 0 && y % rowsPerRun === 0) {
      // A restart: drop the unread bits, step over the marker, and predict afresh.
      have = 0;
      bits = 0;
      while (pos < data.length && !(data[pos] === 0xff && data[pos + 1] >= 0xd0 && data[pos + 1] <= 0xd7)) pos++;
      pos += 2;
    }
    const fresh = y % rowsPerRun === 0;
    // The first sample of a run starts from the middle of the range, and the rest of that row
    // from the sample to the left; every later row starts from the sample above.
    samples[row] = (fresh ? start : samples[row - width]) + difference();
    if (fresh || predictor === 1) {
      for (let x = 1; x < width; x++) samples[row + x] = samples[row + x - 1] + difference();
      continue;
    }
    const up = row - width;
    switch (predictor) {
      case 2:
        for (let x = 1; x < width; x++) samples[row + x] = samples[up + x] + difference();
        break;
      case 3:
        for (let x = 1; x < width; x++) samples[row + x] = samples[up + x - 1] + difference();
        break;
      case 4:
        for (let x = 1; x < width; x++) samples[row + x] = samples[row + x - 1] + samples[up + x] - samples[up + x - 1] + difference();
        break;
      case 5:
        for (let x = 1; x < width; x++) samples[row + x] = samples[row + x - 1] + ((samples[up + x] - samples[up + x - 1]) >> 1) + difference();
        break;
      case 6:
        for (let x = 1; x < width; x++) samples[row + x] = samples[up + x] + ((samples[row + x - 1] - samples[up + x - 1]) >> 1) + difference();
        break;
      default:
        for (let x = 1; x < width; x++) samples[row + x] = ((samples[row + x - 1] + samples[up + x]) >> 1) + difference();
    }
  }
  if (shift) for (let i = 0; i < samples.length; i++) samples[i] <<= shift;
  return { width, height, precision, samples };
}
