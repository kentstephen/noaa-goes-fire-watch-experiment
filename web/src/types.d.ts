declare module "jsfive" {
  type Inside = { chunks: number[]; filter_pipeline: Map<string, number>[] | null; _chunk_address: number; _get_chunk_params(): void };
  export class File {
    constructor(buf: ArrayBuffer, name: string);
    get(path: string): { value: ArrayLike<number>; shape: number[]; dtype: string; _dataobjects: Inside };
  }
}
