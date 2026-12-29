declare module 'occt-import-js' {
  export default function init(options?: { locateFile?: (f: string) => string }): Promise<{
    ReadStepFile(data: Uint8Array, params: object | null): { success: boolean; root: any; meshes: any[] };
  }>;
}
