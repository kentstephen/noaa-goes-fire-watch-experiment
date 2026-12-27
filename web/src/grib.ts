/**
 * One field of a GRIB2 message as NOAA packs HRRR: complex packing with spatial differencing (data template 5.3) or
 * without (5.2), and plain packing (5.0), which its winds use. A message may hold several fields (HRRR puts both wind parts in one); all come back, in order.
 */
export function grib(buf: Uint8Array): Float32Array[] {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), out: Float32Array[] = [];
  if (v.getUint32(0) !== 0x47524942) throw new Error("not a GRIB message");
  let p = 16, s5 = 0;
  while (p < buf.length - 4) {
    if (v.getUint32(p) === 0x37373737) break;
    const len = v.getUint32(p), num = buf[p + 4];
    if (num === 5) s5 = p;
    if (num === 7) out.push(unpack(buf, v, s5, p + 5));
    p += len;
  }
  return out;
}

const signed16 = (x: number) => (x & 0x8000 ? -(x & 0x7fff) : x);

function unpack(buf: Uint8Array, v: DataView, s: number, at: number): Float32Array {
  const n = v.getUint32(s + 5), tpl = v.getUint16(s + 9);
  if (tpl !== 0 && tpl !== 2 && tpl !== 3) throw new Error(`GRIB packing 5.${tpl} is not handled`);
  const R = v.getFloat32(s + 11), E = 2 ** signed16(v.getUint16(s + 15)), D = 10 ** -signed16(v.getUint16(s + 17)), bits = buf[s + 19]!;
  if (tpl === 0) {
    const flat = new Float32Array(n);
    let acc = 0, have = 0, q = at;
    for (let i = 0; i < n; i++) {
      while (have < bits) (acc = acc * 256 + buf[q++]!), (have += 8);
      const low = 2 ** (have - bits), x = Math.floor(acc / low);
      acc -= x * low;
      have -= bits;
      flat[i] = (R + x * E) * D;
    }
    return flat;
  }
  if (buf[s + 22]) throw new Error("GRIB missing values are not handled");
  const ng = v.getUint32(s + 31), wRef = buf[s + 35]!, wBits = buf[s + 36]!, lRef = v.getUint32(s + 37), lInc = buf[s + 41]!, lLast = v.getUint32(s + 42), lBits = buf[s + 46]!;
  const order = tpl === 3 ? buf[s + 47]! : 0, extra = tpl === 3 ? buf[s + 48]! : 0;
  let bit = at * 8;
  const read = (k: number) => {
    let r = 0;
    while (k > 0) {
      const o = bit & 7, take = Math.min(8 - o, k);
      r = r * 2 ** take + ((buf[bit >> 3]! >> (8 - o - take)) & ((1 << take) - 1));
      bit += take;
      k -= take;
    }
    return r;
  };
  const sm = () => {
    const neg = read(1), m = read(extra * 8 - 1);
    return neg ? -m : m;
  };
  const first: number[] = [];
  for (let i = 0; i < order; i++) first.push(sm());
  const min = order ? sm() : 0;
  const block = (k: number) => {
    const a = new Uint32Array(ng);
    if (k) for (let i = 0; i < ng; i++) a[i] = read(k);
    bit = (bit + 7) & ~7;
    return a;
  };
  const refs = block(bits), widths = block(wBits), lens = block(lBits), out = new Float32Array(n);
  const scale = (x: number) => (R + x * E) * D;
  let i = 0, a = 0, b = 0;
  for (let g = 0; g < ng; g++) {
    const w = widths[g]! + wRef, m = g === ng - 1 ? lLast : lRef + lInc * lens[g]!, ref = refs[g]!;
    for (let k = 0; k < m; k++, i++) {
      let x = ref + (w ? read(w) : 0);
      if (order) {
        if (i < order) x = first[i]!;
        else x += min + (order === 1 ? b : 2 * b - a);
        a = b;
        b = x;
      }
      out[i] = scale(x);
    }
  }
  return out;
}
