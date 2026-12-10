// Lookup helpers for the assembled CLI handler registry.
import { allHandlers } from './index.js';
import type { CommandHandler } from './types.js';

/**
 * Build alias map from all handlers
 *
 * Maps command aliases to canonical handler IDs.
 *
 * @returns Map of alias -> handler ID
 */
export function buildAliasMap(): Map<string, string> {
  const aliasMap = new Map<string, string>();

  for (const handler of allHandlers) {
    // Add canonical ID
    aliasMap.set(handler.id, handler.id);

    // Add all aliases
    for (const alias of handler.aliases) {
      aliasMap.set(alias, handler.id);
    }
  }

  return aliasMap;
}

/**
 * Build handler map for O(1) lookup
 *
 * @returns Map of handler ID -> handler
 */
export function buildHandlerMap(): Map<string, CommandHandler> {
  const handlerMap = new Map<string, CommandHandler>();

  for (const handler of allHandlers) {
    handlerMap.set(handler.id, handler);
  }

  return handlerMap;
}

/**
 * Resolve a command to its handler
 *
 * @param command - Raw command from CLI (may be alias)
 * @param aliasMap - Alias map from buildAliasMap()
 * @param handlerMap - Handler map from buildHandlerMap()
 * @returns Handler or undefined if not found
 */
export function resolveHandler(
  command: string,
  aliasMap: Map<string, string>,
  handlerMap: Map<string, CommandHandler>
): CommandHandler | undefined {
  const canonicalId = aliasMap.get(command);
  if (!canonicalId) return undefined;

  return handlerMap.get(canonicalId);
}

/**
 * Get handlers grouped by category
 *
 * Used for generating organized help text.
 *
 * @returns Map of category -> handlers
 */
export function getHandlersByCategory(): Map<string, CommandHandler[]> {
  const categoryMap = new Map<string, CommandHandler[]>();

  for (const handler of allHandlers) {
    const category = handler.category;
    const handlers = categoryMap.get(category) || [];
    handlers.push(handler);
    categoryMap.set(category, handlers);
  }

  return categoryMap;
}

/**
 * Get total handler count
 */
export function getHandlerCount(): number {
  return allHandlers.length;
}

/**
 * Get total alias count (including canonical IDs)
 */
export function getAliasCount(): number {
  return buildAliasMap().size;
}
