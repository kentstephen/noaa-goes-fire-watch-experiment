declare module "jsfive" {
  export class File {
    constructor(buf: ArrayBuffer, name: string);
    get(path: string): { value: ArrayLike<number>; shape: number[] };
  }
}
