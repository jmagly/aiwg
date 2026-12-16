/** Trusted in-process authority. Never deserialize this from CLI, config, env or MCP. */
export interface AccountContext {
  readonly home: string;
  readonly uid: number;
  readonly platformPaths: { readonly runtimeDirectory: string; readonly keychain: string };
  /** Explicit synthetic-test permission; real OS account contexts always set false. */
  readonly allowTmpfs?: boolean;
}
export function accountContext(context?: AccountContext): AccountContext;
export function withAccountContext<T>(context: AccountContext, callback: () => T): T;
