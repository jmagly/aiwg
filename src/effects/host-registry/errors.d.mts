export class HostRegistryError extends Error {
  code: string;
  exitCode: number;
  constructor(code: string, detail?: string);
}
export function refuse(code: string, detail?: string): never;
export function filesystemMessage(code: string): string;
export function explainRegistryError(code: string, detail: string): string;
