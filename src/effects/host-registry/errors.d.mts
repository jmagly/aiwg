export class HostRegistryError extends Error {
  code: string;
  exitCode: number;
  constructor(code: string, detail?: string);
}
export function refuse(code: string, detail?: string): never;
