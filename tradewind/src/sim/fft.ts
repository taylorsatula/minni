// Radix-2 complex FFT, 2D, on split real/imag arrays.
// forward:  X[k] = sum_x x[n] e^{-2 pi i k n / N}
// inverse:  x[n] = sum_k X[k] e^{+2 pi i k n / N}   (unnormalized)

export class FFT2D {
  readonly n: number;
  private rev: Uint32Array;
  private cosT: Float64Array;
  private sinT: Float64Array;
  private bRe: Float64Array;
  private bIm: Float64Array;

  constructor(n: number) {
    if ((n & (n - 1)) !== 0) throw new Error('FFT size must be a power of two');
    this.n = n;
    const bits = Math.log2(n);
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cosT = new Float64Array(n / 2);
    this.sinT = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cosT[i] = Math.cos((2 * Math.PI * i) / n);
      this.sinT[i] = Math.sin((2 * Math.PI * i) / n);
    }
    this.bRe = new Float64Array(n);
    this.bIm = new Float64Array(n);
  }

  private pass(sign: number) {
    const n = this.n, re = this.bRe, im = this.bIm, c = this.cosT, s = this.sinT;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = c[k], wi = sign * s[k];
          const a = i + j, b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
  }

  /** In-place 2D transform of row-major n*n arrays. inverse=false: e^{-i}, inverse=true: e^{+i}. */
  transform(re: Float32Array | Float64Array, im: Float32Array | Float64Array, inverse: boolean) {
    const n = this.n, rev = this.rev, bRe = this.bRe, bIm = this.bIm;
    const sign = inverse ? 1 : -1;
    for (let r = 0; r < n; r++) {
      const o = r * n;
      for (let c = 0; c < n; c++) {
        const t = rev[c];
        bRe[t] = re[o + c];
        bIm[t] = im[o + c];
      }
      this.pass(sign);
      for (let c = 0; c < n; c++) {
        re[o + c] = bRe[c];
        im[o + c] = bIm[c];
      }
    }
    for (let c = 0; c < n; c++) {
      for (let r = 0; r < n; r++) {
        const t = rev[r];
        bRe[t] = re[r * n + c];
        bIm[t] = im[r * n + c];
      }
      this.pass(sign);
      for (let r = 0; r < n; r++) {
        re[r * n + c] = bRe[r];
        im[r * n + c] = bIm[r];
      }
    }
  }
}

/** Signed wavenumber index for FFT bin i of size n. */
export function freqIndex(i: number, n: number) {
  return i < n / 2 ? i : i - n;
}
