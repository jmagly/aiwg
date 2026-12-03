import { parseClaudeEnvironment } from '../../sessions/claude-desktop.js';
import { assertClaudeManifestBoundary } from '../../sessions/source-boundary.js';
import {
  existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  basename, dirname, isAbsolute, join, resolve,
} from 'node:path';
import { pathToFileURL } from 'node:url';
import { providerScopeWarnings } from '../../sessions/coverage-preflight.js';
import {
  CLAUDE_ADAPTER_VERSION,
  ClaudeSessionAdapter,
  CODEX_ADAPTER_VERSION,
  CodexSessionAdapter,
  COPILOT_ADAPTER_VERSION,
  CopilotSessionAdapter,
  CURSOR_ADAPTER_VERSION,
  CursorSessionAdapter,
  FACTORY_ADAPTER_VERSION,
  FactorySessionAdapter,
  HERMES_ADAPTER_VERSION,
  HermesSessionAdapter,
  OPENCODE_ADAPTER_VERSION,
  OpenCodeSessionAdapter,
  OPENCLAW_ADAPTER_VERSION,
  OpenClawSessionAdapter,
  OPENHUMAN_ADAPTER_VERSION,
  OpenHumanSessionAdapter,
  GROKBOT_ADAPTER_VERSION,
  GROKBOT_NATIVE_REPLICA_LOCATOR_CLASS,
  GrokbotSessionAdapter,
  GROK_BUILD_ADAPTER_VERSION,
  GROK_BUILD_CLI_EXPORT_LOCATOR_CLASS,
  GROK_BUILD_NATIVE_LOCATOR_CLASS,
  GrokBuildSessionAdapter, grokBuildNativeAvailability,
  grokBuildList,
  grokBuildSearch,
  grokBuildExport,
  grokHeadlessSessionIdFromFile,
  MUSE_ADAPTER_VERSION,
  MuseSessionAdapter,
  PI_ADAPTER_VERSION,
  PiSessionAdapter,
  DEEPSEEK_HARNESS_ADAPTER_VERSION,
  DeepSeekHarnessSessionAdapter,
  OmpSessionAdapter,
  OMP_ADAPTER_VERSION,
  WARP_ADAPTER_VERSION,
  WarpSessionAdapter,
  DEVIN_DESKTOP_ADAPTER_VERSION,
  DevinDesktopSessionAdapter,
  CandidateExtractionService,
  GENERIC_ADAPTER_VERSION,
  GenericSessionInterchangeAdapter,
  IncrementalSessionImporter,
  ImportLeaseContentionError,
  FilesystemMemoryDestination,
  FilesystemPromotionDispositionCoordinator,
  MemoryPromotionGateway,
  SESSION_CONTRACT_VERSION,
  SessionContractError,
  SessionRepository,
  SessionSourceSchema,
  StructuralCandidateExtractor,
  resolveMemoryConsumerManifest,
  assertSessionProviderId,
  acquireImportLease,
  countUniqueSessionsAcrossCatalogs,
  defaultDiscoveryManifestPath,
  defaultHostCatalogPath,
  HOST_CATALOG_WORKSPACE_ID,
  indexIdentitiesBySessionId,
  manifestNeedsHostCatalog,
  mergeCrossCatalogRows,
  mergeSessionLists,
  resolveHostReferences,
  summarizeSessionAnalyticsFacts,
  discoverWorkspaceHistories,
  createSessionAdapterRegistry,
  providerDiscoveryCapability,
  coveragePreflight,
  expectedSessionProviders,
  deriveSessionTimeline,
  importDiscoveryManifest,
  previewDiscoveryImport,
  publicDiscoveryManifest,
  readDiscoveryManifest,
  redactSourceLocator,
  sha256,
  parseTimelineGap,
  writeDiscoveryManifest,
  buildSessionExportPlan,
  reverifySessionExportPlan,
  buildSessionAiwgFortemiIndexExport,
  recoverAiwgFortemiIndexFromFullV1Shard,
  embedAttachmentsInFullV1Shard,
  recoverEmbeddedAttachments,
  SESSION_EXPORT_PLAN_SCHEMA_VERSION,
  type SessionExportPlan,
  type HostSessionReference,
  type Session,
  type SessionIdentityRow,
  type SessionProviderId,
  type SessionAuthorizationContext,
  type SessionSearchHit,
  type SessionSearchOptions,
  type SessionAnalyticsCategory,
  type SessionAnalyticsFact,
  type SessionAnalyticsQuery,
  type SessionAnalyticsStatus,
  type MemoryPromotionDestination,
  type SessionSourceAdapter,
  type SelectedSource,
  type SourceProbe,
} from '../../sessions/index.js';
import { resolveImportExclusions } from '../../sessions/import-exclusions.js';
import { resolveImportLimits } from '../../sessions/import-limits.js';
import { classifyGrokbotBlobName } from '../../sessions/adapters/grokbot-locator.js';
import { readAiwgConfig } from '../../config/aiwg-config.js';
import type { CommandHandler, HandlerContext, HandlerResult } from './types.js';
import { importFromDir } from './sessions-intake.js';
import { executeSessionsTail } from './sessions-tail.js';
import { SessionReferenceError, findSessionReferences, resolveSessionReference, selectOptionalSessionReference, sessionReferenceOptions } from './sessions-reference.js';

const JSON_CONTRACT_VERSION = '1.0.0';

async function createLineMemoryPromotionDestination(
  projectRoot: string,
  manifestPath: string,
): Promise<MemoryPromotionDestination> {
  const modulePath = resolve(dirname(manifestPath), 'commands', 'line-memory.mjs');
  if (!existsSync(modulePath)) {
    throw new SessionContractError(
      'UNSUPPORTED_OPERATION',
      'line-memory promotion adapter is missing from the installed addon',
    );
  }
  const loaded = await import(pathToFileURL(modulePath).href) as {
    LineMemoryPromotionDestination?: new (input: {
      projectRoot: string;
      consumer: string;
    }) => MemoryPromotionDestination;
  };
  if (!loaded.LineMemoryPromotionDestination) {
    throw new SessionContractError(
      'UNSUPPORTED_OPERATION',
      'line-memory addon does not export its promotion adapter',
    );
  }
  return new loaded.LineMemoryPromotionDestination({
    projectRoot,
    consumer: 'line-memory',
  });
}

const EXIT = {
  ok: 0, usage: 2, unsupported: 3, unavailable: 4, contract: 5, storage: 6,
  locked: 7, coverage: 8,
} as const;

export interface Envelope {
  contractVersion: typeof JSON_CONTRACT_VERSION;
  command: string;
  status: 'ok' | 'error' | 'preview';
  data: unknown;
  error: { code: string; message: string; details?: unknown } | null;
}

const HELP = `Usage: aiwg sessions <command> [options]

Commands:
  sources                         Show all canonical provider dispositions
  discover --workspace <path>     Inventory authorized workspace histories
  import-discovered --workspace <path>  Import the exact saved manifest
  grok-list --workspace <path>    List Grok Build CLI session IDs for a workspace
  grok-search <query> --workspace <path>  Search Grok Build CLI session IDs
  grok-export <id> --workspace <path> --out <dir>  Export one CLI transcript
  grok-id <file> --format json|streaming-json  Read a headless session ID
  import <file> --source-id <id>  Import a supported provider JSONL source
  import --from-dir <dir> [--source-id <prefix>]  Batch-import every recognised export in a directory
  list [--workspace <path-or-id>] [--limit N] [--cursor N]  List normalized sessions
  timeline [--workspace <path-or-id>] [--gap 30m]  Report chronological activity segments
  show <session-id> [--workspace <path-or-id>]  Show a session with events and tags
  tail <session-id> | --provider <p> --latest [--workspace <path-or-id>] [--follow] [--json] [--import]
                                  Read new native events; --follow polls every 500 ms
                                  Read-only unless --import; --input <file> authorizes older direct imports
  search <query> [--workspace <path-or-id>]  Search authorized normalized content
  extract [session-id] --workspace <id> Extract structural candidates
  export plan --workspace <id> --out <file> <session-id...>  Select sessions into a reviewable plan
  export build --plan <file> --out <dir>  Build a Fortemi Knowledge Shard from a plan
  export verify --input <shard>   Validate a shard and its receipt
  export unpack --input <shard> --out <dir>  Recover a shard's records to disk
  candidates [--state <state>]    List the candidate review queue
  review <id> <version> <state>   Record an explicit review transition
  promote <id> <version>          Preview promotion; use --confirm to write
  tag <session-id> <tag>          Add a catalog tag
  relocate <source-id> <file>     Update AIWG source-location metadata
  reindex --workspace <path-or-id> | --all-workspaces  Rebuild catalog indexes
  delete <session-id>             Preview deletion; use --confirm to tombstone
  restore <session-id>            Restore a reversible catalog tombstone
  purge <session-id>              Preview terminal AIWG-copy purge
  audit --workspace <id>          Read content-free mutation events
  analytics <view> --workspace <id>  Summary, tool-calls, escalations, or HITL
  forensics <view> --workspace <id>  Authorized timeline, indicators, or evidence
  doctor                          Check catalog integrity and configured provider scope

Options:
  --json          Emit the versioned JSON contract
  --dry-run       Preview a mutation without changing state
  --all-workspaces  Reindex every workspace in the selected catalog (reindex only)
  --db <path>     Select a catalog; relative paths resolve from cwd
  --workspace <path-or-id>  Select the workspace within that catalog for reads
                   (default: current project, matching cwd, or sole catalog workspace)
                   Catalog defaults to <project-or-cwd>/.aiwg/sessions/catalog.sqlite
                   Imports for other workspaces stay in the selected catalog;
                   use --db to read that catalog from another directory
  --expected-providers <ids>  Explicit scope for this invocation; refresh re-reads workspace config
  --claude-environment <local|cloud|ssh|wsl>  Declare the execution environment
  --carry-forward <catalog>  Rebuild from sources plus re-redacted stored history (import-discovered)
  --claude-project-dir <directory>  Strict Claude root (repeatable; saved for import)
  --manifest <path>  Override the discovery manifest path
  --provider-home <path>  Override the provider home root (testing/portable homes)
  --codex-root <path>  Authorize a shared Codex sessions/export root (repeatable)
                   Adds to defaults separately authorized by --provider-home
  --omp-root <path>  Explicitly authorize an OMP profile sessions root
  --muse-root <path>  Explicitly authorize a Muse Code sessions root
  --dsh-root <path>  Explicitly authorize a DeepSeek Harness sessions root
  --grokbot-root <path>  Explicitly authorize a Grok Bot sand-client-persistence root
  --grok-root <path>  Authorize experimental Grok Build native sessions (requires AIWG_GROK_BUILD_NATIVE_EXPERIMENTAL=1; unqualified)
  --grok-active-sessions <path>  Authorize experimental active_sessions.json live detection (same opt-in; requires --grok-root)
  --hermes-root <path>  Explicitly authorize a Hermes home for a read-only state.db backup snapshot
  --grok-bin <path>  Absolute Grok Build CLI path for grok-list/grok-search/grok-export
                   (default: grok on PATH, then $GROK_HOME/bin/grok)
  --confirm, --yes  Confirm a persistent discovered batch import
  --lock-wait-ms <n>  Maximum import-lease wait (default 5000)
  --exclude <id-or-glob>  Skip a session ID or absolute path glob (repeatable); adds to sessions.import.exclude and AIWG_SESSIONS_IMPORT_EXCLUDE
  --max-record-bytes <n>  Import record limit (default 67108864); overrides AIWG_SESSIONS_IMPORT_MAX_RECORD_BYTES and sessions.import.max_record_bytes
  --max-source-bytes <n>  Import source limit (default 1073741824, 1 GiB; 0 unlimited); overrides AIWG_SESSIONS_IMPORT_MAX_SOURCE_BYTES and sessions.import.max_source_bytes
  Import limit precedence: CLI flag > env var > workspace config > default.
  --inactivity-threshold <duration>  Historical inactivity threshold (default 24h)
  --min-coverage <0..1>  Fail list/report commands below a coverage ratio
  --provider <id> Filter list or select an import adapter
  --from-dir <dir>  Batch-import every recognised export file in a directory (import only);
                   --source-id becomes an optional per-file source-ID prefix;
                   files already imported are skipped by content digest
  --consumer <id> Select a named memory consumer for promotion
  --tag <tag>, --limit <n>, --cursor <n>
  --page-size <n>  Extraction scan page size (default 250, maximum 500)
  --max-documents <n>  Explicit extraction safety limit; returns a partial receipt
  --include-bytes  Embed registered-output bytes in session export shards
  --max-attachment-bytes <n>  Maximum bytes per embedded output (default 67108864)
  --force         Permit replacing an existing export or recovery output

Search filters:
  --date-from <rfc3339>, --date-to <rfc3339>
  --participant <actor>, --model <id>, --role <role>, --tool <name>
  --entity <entity>, --sensitivity <class>, --extraction-state <state>
  --control-events exclude|include|only (default: exclude)
  Query syntax: FTS5 terms, quoted phrases, prefixes, AND/OR/NOT
  Follow the opaque nextCursor with the same query and filters

Session identifiers (show, extract, tail, tag, delete, restore, purge, export and --session):
  Internal session_ IDs, exact provider-native IDs, or unique prefixes
  For show, native IDs search the selected catalog unless --workspace is explicit
  Internal session_ IDs retain the default workspace scope
  Ambiguous IDs list candidates; select --workspace or an internal ID from list
  Exact Grok Bot display names require --grokbot-root and workspace scope
  Names prefer nonempty roster title, falling back to name; ambiguous names fail
  show reports replica file update time separately from catalog update time

Analytics / forensics:
  --session <id>, --date-from <rfc3339>, --date-to <rfc3339>
  --actor <id>, --participant <id>, --tool <name>, --status <status>
  --provider <id>, --tag <tag>, --sensitivity <class>, --extraction-state <state>
  --group-by tool|session|provider, --limit <1..5000>
  --authorize-forensics  Required for each authorized forensic invocation
  --markdown      Render a sanitized forensic timeline table`;

async function printHelp(ctx: HandlerContext, exitCode: number = EXIT.ok): Promise<HandlerResult> {
  if (ctx.args.includes('--json')) await emit(envelope('sessions.help', 'ok', { usage: HELP }, null));
  else console.log(HELP);
  return { exitCode };
}

export const sessionsHandler: CommandHandler = {
  id: 'sessions',
  name: 'Sessions',
  description: 'Manage the normalized session catalog (the singular `session` command remains the launcher)',
  category: 'project',
  aliases: [],

  async help(ctx) {
    return printHelp(ctx);
  },

  async execute(ctx: HandlerContext): Promise<HandlerResult> {
    const json = ctx.args.includes('--json');
    let parsed: ParsedArgs;
    try {
      parsed = parseArgs(ctx.args);
    } catch (error) {
      const normalized = normalizeError(error);
      const output = envelope('sessions', 'error', null, normalized.error);
      if (json) await emit(output);
      else console.error(`${normalized.error.code}: ${normalized.error.message}`);
      return { exitCode: normalized.exitCode, message: normalized.error.message };
    }
    if (!parsed.command || parsed.flags.has('--help') || parsed.flags.has('-h')) {
      const explicitHelp = parsed.flags.has('--help') || parsed.flags.has('-h');
      return printHelp(ctx, explicitHelp ? EXIT.ok : EXIT.usage);
    }
    if (parsed.command === 'tail') return executeSessionsTail(ctx, parsed, { databasePath, readAuthorizationContext });
    try {
      const result = await executeCommand(ctx, parsed);
      if (json) await emit(result.envelope);
      else printHuman(result.envelope);
      return { exitCode: result.exitCode };
    } catch (error) {
      const normalized = normalizeError(error);
      const output = envelope(`sessions.${parsed.command}`, 'error', null, normalized.error);
      if (json) await emit(output);
      else console.error(`${normalized.error.code}: ${normalized.error.message}`);
      return { exitCode: normalized.exitCode, message: normalized.error.message };
    }
  },
};

export interface ParsedArgs {
  command?: string;
  positionals: string[];
  flags: Set<string>;
  values: Map<string, string>;
  codexRoots: string[];
  claudeProjectDirs: string[];
  exclude: string[];
}

async function executeCommand(
  ctx: HandlerContext,
  args: ParsedArgs,
): Promise<{ envelope: Envelope; exitCode: number }> {
  const command = args.command!;
  if (command === 'sources') {
    const registry = createSessionAdapterRegistry();
    const reports = registry.list().map((adapter) => ({
      ...providerDisposition(adapter.provider),
      discovery: providerDiscoveryCapability(adapter.provider, adapter.supportedOperations),
    }));
    const preflight = coveragePreflight({ expectedProviders: requestedProviders(args), registry });
    return ok(command, { providers: reports, count: reports.length, preflight });
  }
  if (command === 'import') return importSource(ctx, args);
  if (command === 'discover') return discoverWorkspace(ctx, args);
  if (command === 'import-discovered') return importDiscovered(ctx, args);
  if (command === 'grok-list' || command === 'grok-search' || command === 'grok-export') {
    const workspace = resolve(ctx.cwd, requiredValue(args, '--workspace'));
    const options = { cwd: workspace, binary: args.values.get('--grok-bin') };
    if (command === 'grok-list') {
      return ok(command, { sessionIds: await grokBuildList(options, boundedInteger(args.values.get('--limit'), 20, 1, 500, '--limit')) });
    }
    if (command === 'grok-search') {
      return ok(command, { sessionIds: await grokBuildSearch(options, requiredPositional(args, 0, 'query'), boundedInteger(args.values.get('--limit'), 20, 1, 500, '--limit')) });
    }
    if (isDryRun(ctx, args)) {
      return preview(command, { sessionId: requiredPositional(args, 0, 'session ID'), wouldExport: true });
    }
    const output = await grokBuildExport(options, requiredPositional(args, 0, 'session ID'), resolve(ctx.cwd, requiredValue(args, '--out')));
    return ok(command, { source: output, provider: 'grok-build', sourceId: `grok-build-${basename(output, '.md')}` });
  }
  if (command === 'grok-id') {
    const format = args.values.get('--format');
    if (format !== 'json' && format !== 'streaming-json') {
      throw new SessionContractError('INVALID_ARGUMENT', '--format must be json or streaming-json');
    }
    return ok(command, { sessionId: await grokHeadlessSessionIdFromFile(resolve(ctx.cwd, requiredPositional(args, 0, 'file')), format) });
  }

  const repository = openRepository(ctx, args);
  try {
    switch (command) {
      case 'list': {
        const { workspaceId } = readAuthorizationContext(ctx, args, command, repository);
        const limit = boundedInteger(args.values.get('--limit'), 50, 1, 500, '--limit');
        const cursor = args.values.get('--cursor');
        const providerInput = args.values.get('--provider');
        const provider = providerInput ? assertSessionProviderId(providerInput) : undefined;
        const result = repository.listSessions({
          provider,
          workspaceId,
          tag: args.values.get('--tag'),
          limit,
          cursor,
        });
        // Account-scoped sessions live once in the host catalog; the
        // workspace holds references (#3232). Read through them on the
        // opening page so the workspace lists its referenced sessions.
        // Cursor pages continue the local snapshot. Totals dedupe legacy
        // copied rows against references, counting each session once.
        const hostView = cursor
          ? null
          : readHostReferencedSessions(repository, { provider, tag: args.values.get('--tag') });
        const items = hostView && hostView.sessions.length > 0
          ? mergeSessionLists(result.items, hostView.sessions).slice(0, limit)
          : result.items;
        const total = hostView && hostView.references.length > 0
          ? countUniqueSessionsAcrossCatalogs([{
            identities: repository.listSessionIdentities(workspaceId),
            references: hostView.resolvedReferences,
          }])
          : result.total;
        const coverage = {
          ...repository.getCoverage(workspaceId),
          catalogScope: catalogScope(ctx, args, repository, workspaceId),
        };
        const response = {
          items,
          page: {
            limit,
            cursor: cursor ?? null,
            nextCursor: result.nextCursor,
            snapshotRowid: result.snapshotRowid,
            total,
          },
          coverage,
        };
        const minimum = args.values.has('--min-coverage')
          ? boundedNumber(args.values.get('--min-coverage'), 0, 0, 1, '--min-coverage')
          : null;
        if (minimum !== null
          && (coverage.coverageRatio === null || coverage.coverageRatio < minimum)) {
          return {
            envelope: envelope(
              `sessions.${command}`,
              'error',
              response,
              {
                code: 'COVERAGE_BELOW_THRESHOLD',
                message: `session coverage is below the requested threshold ${minimum}`,
                details: coverage,
              },
            ),
            exitCode: EXIT.coverage,
          };
        }
        return ok(command, response);
      }
      case 'timeline': {
        const { workspaceId } = readAuthorizationContext(ctx, args, command, repository);
        const gapMs = timelineGap(args.values.get('--gap'));
        const items = deriveSessionTimeline(repository.listTimelineInputs(workspaceId), gapMs);
        const coverage = {
          ...repository.getCoverage(workspaceId),
          catalogScope: catalogScope(ctx, args, repository, workspaceId),
        };
        const response = {
          schemaVersion: '1.0.0',
          workspaceId,
          gapMs,
          items,
          count: items.length,
          coverage,
        };
        const minimum = args.values.has('--min-coverage')
          ? boundedNumber(args.values.get('--min-coverage'), 0, 0, 1, '--min-coverage')
          : null;
        if (minimum !== null
          && (coverage.coverageRatio === null || coverage.coverageRatio < minimum)) {
          return {
            envelope: envelope(
              `sessions.${command}`,
              'error',
              response,
              {
                code: 'COVERAGE_BELOW_THRESHOLD',
                message: `session coverage is below the requested threshold ${minimum}`,
                details: coverage,
              },
            ),
            exitCode: EXIT.coverage,
          };
        }
        return ok(command, response);
      }
      case 'show': {
        const id = requiredPositional(args, 0, 'session-id');
        const explicit = args.values.has('--workspace');
        const catalogMatches = explicit ? undefined : repository.findSessionsByReference(id);
        // Provider-native IDs and their prefixes may themselves start with
        // session_. Exact internal IDs still take precedence.
        const scoped = explicit || catalogMatches?.some((session) => session.sessionId === id)
          || (id.startsWith('session_')
            && !catalogMatches?.some((session) => session.nativeSessionId.startsWith(id)));
        const workspaceId = scoped
          ? readAuthorizationContext(ctx, args, command, repository).workspaceId
          : projectRootCandidate(ctx.cwd) ?? normalizeWorkspaceId(ctx.cwd, '.');
        const scope = catalogScope(ctx, args, repository, workspaceId);
        // Native IDs identify provider transcripts across this local catalog.
        // Explicit workspace selection and internal IDs retain workspace scope.
        const { session, nativeMetadata } = await resolveSessionReference(repository, id, {
          workspaceId: scoped ? workspaceId : undefined,
          nameWorkspaceId: workspaceId,
          grokbotRoot: args.values.has('--grokbot-root') ? resolve(ctx.cwd, args.values.get('--grokbot-root')!) : undefined,
        }, scope);
        // Image references resolve against the blob store: available blobs
        // report their reference, missing ones an explicit unavailable
        // state. Bytes stay out of the response; fetch by digest (#3265).
        const events = repository.listEvents(session.sessionId, session.workspaceId)
          .map((event) => ({ ...event, images: repository.resolveEventImages(event) }));
        return ok(command, {
          session: nativeMetadata?.displayName ? { ...session, title: nativeMetadata.displayName } : session,
          ...(nativeMetadata ? { nativeMetadata } : {}),
          tags: repository.listTags(session.sessionId, session.workspaceId),
          events,
          catalogScope: catalogScope(ctx, args, repository, session.workspaceId),
        });
      }
      case 'search': {
        const query = requiredPositional(args, 0, 'query');
        const { workspaceId } = readAuthorizationContext(ctx, args, command, repository);
        const providerInput = args.values.get('--provider');
        const provider = providerInput ? assertSessionProviderId(providerInput) : undefined;
        const limit = boundedInteger(args.values.get('--limit'), 50, 1, 500, '--limit');
        const searchOptions = {
          query,
          workspaceId,
          providers: provider ? [provider] : undefined,
          dateFrom: args.values.get('--date-from'),
          dateTo: args.values.get('--date-to'),
          participant: args.values.get('--participant'),
          model: args.values.get('--model'),
          role: args.values.get('--role'),
          tool: args.values.get('--tool'),
          tag: args.values.get('--tag'),
          entity: args.values.get('--entity'),
          sensitivity: args.values.get('--sensitivity'),
          extractionState: args.values.get('--extraction-state'),
          controlEvents: controlEventMode(args.values.get('--control-events')),
          limit,
          cursor: args.values.get('--cursor'),
        };
        const result = repository.search(searchOptions);
        // Read through host references on the opening page so workspace
        // search finds referenced account-scoped sessions. Each session
        // counts once: host hits for sessions already present locally
        // (legacy copied rows) are dropped by provider + native session.
        const hostRead = searchOptions.cursor
          ? null
          : searchHostReferencedSessions(repository, searchOptions, provider);
        const items = hostRead && hostRead.hits.length > 0
          ? mergeCrossCatalogRows(
            result.items,
            hostRead.hits,
            indexIdentitiesBySessionId(repository.listSessionIdentities(workspaceId)),
            indexIdentitiesBySessionId(hostRead.hostIdentities),
            (hit) => [hit.provider, hit.eventId].join(' '),
          ).slice(0, limit)
          : result.items;
        return ok(command, {
          items,
          catalogScope: catalogScope(ctx, args, repository, workspaceId),
          page: { limit,
            nextCursor: result.nextCursor },
        });
      }
      case 'analytics': {
        const view = requiredPositional(args, 0, 'analytics view');
        const { workspaceId } = readAuthorizationContext(ctx, args, command, repository);
        const query = await resolvedAnalyticsQuery(ctx, args, repository, workspaceId);
        // Host references resolve to facts stored under the host catalog;
        // each session counts once by provider + native session id. Without
        // references the single-catalog path below is unchanged.
        const mergedFacts = readWorkspaceAnalyticsFacts(repository, query);
        if (view === 'summary') {
          return ok(command, {
            view,
            summary: mergedFacts
              ? summarizeSessionAnalyticsFacts(mergedFacts, workspaceId)
              : repository.analyticsSummary(query),
          });
        }
        const categories = analyticsCategories(view);
        const items = mergedFacts
          ? mergedFacts.filter((fact) => categories.includes(fact.category))
          : repository.listAnalyticsFacts({ ...query, categories });
        return ok(command, {
          analyticsVersion: '1.0.0',
          view,
          items,
          count: items.length,
          groupBy: analyticsGrouping(items, args.values.get('--group-by')),
        });
      }
      case 'forensics': {
        if (!args.flags.has('--authorize-forensics')) {
          throw new CliError(
            'OPERATION_NOT_AUTHORIZED',
            'forensic extraction requires --authorize-forensics for this invocation',
            EXIT.usage,
          );
        }
        const view = requiredPositional(args, 0, 'forensics view');
        const { workspaceId } = authorizationContext(ctx, args, command);
        const query = await resolvedAnalyticsQuery(ctx, args, repository, workspaceId);
        if (view === 'indicators') {
          const items = repository.listAnalyticsFacts({
            ...query,
            categories: ['indicator'],
          });
          return ok(command, forensicOutput(view, items, args));
        }
        if (view === 'timeline') {
          const target = requiredPositional(args, 1, 'session-id or query');
          const direct = selectOptionalSessionReference(await findSessionReferences(repository, target,
            sessionReferenceOptions(ctx, args, workspaceId)), target);
          const sessionIds = direct
            ? [direct.sessionId]
            : [...new Set(repository.search({
                query: target,
                workspaceId,
                limit: boundedInteger(args.values.get('--limit'), 50, 1, 500, '--limit'),
              }).items.map((item) => item.sessionId))];
          const items = sessionIds.flatMap((sessionId) =>
            repository.listAnalyticsFacts({ ...query, sessionId }));
          return ok(command, forensicOutput(view, items, args));
        }
        if (view === 'evidence') {
          const id = requiredPositional(args, 1, 'event-id, fact-id, or candidate-id');
          const evidence = repository.getAnalyticsEvidence(id, workspaceId);
          if (evidence.fact && evidence.event) {
            return ok(command, {
              analyticsVersion: '1.0.0',
              view,
              fact: evidence.fact,
              event: {
                eventId: evidence.event.eventId,
                sessionId: evidence.event.sessionId,
                sourceId: evidence.event.sourceId,
                importRunId: evidence.event.importRunId,
                sequence: evidence.event.sequence,
                kind: evidence.event.kind,
                occurredAt: evidence.event.occurredAt,
                sensitivity: evidence.event.sensitivity,
                rawReference: evidence.event.rawReference,
                digest: evidence.event.digest,
              },
            });
          }
          const candidate = repository.getCandidate(id, undefined, workspaceId);
          if (!candidate) {
            throw new CliError(
              'EVIDENCE_NOT_FOUND',
              `authorized analytics evidence not found: ${id}`,
              EXIT.unavailable,
            );
          }
          return ok(command, {
            analyticsVersion: '1.0.0',
            view,
            candidate: {
              candidateId: candidate.candidateId,
              version: candidate.version,
              type: candidate.type,
              evidence: candidate.evidence.map(({ quote: _quote, ...citation }) => citation),
              sensitivity: candidate.sensitivity,
              security: candidate.security,
              reviewState: candidate.reviewState,
            },
          });
        }
        throw new CliError(
          'INVALID_ARGUMENT',
          `unknown forensics view: ${view}`,
          EXIT.usage,
        );
      }
      case 'extract': {
        const { workspaceId } = authorizationContext(ctx, args, command);
        const sessionId = args.positionals[0]
          ? (await resolveSessionReference(repository, args.positionals[0], sessionReferenceOptions(ctx, args, workspaceId))).session.sessionId
          : undefined;
        const pageSize = boundedInteger(args.values.get('--page-size'), 250, 1, 500, '--page-size');
        const maxDocuments = args.values.has('--max-documents')
          ? boundedInteger(args.values.get('--max-documents'), pageSize, 1, 1_000_000, '--max-documents')
          : null;
        const documents = [];
        let cursor: string | undefined;
        let truncated = false;
        do {
          const remaining = maxDocuments === null
            ? pageSize
            : Math.min(pageSize, maxDocuments - documents.length);
          if (remaining <= 0) {
            truncated = true;
            break;
          }
          const page = repository.authorizedSearchDocumentPage({
            workspaceId,
            sessionIds: sessionId ? [sessionId] : undefined,
            limit: remaining,
            cursor,
          });
          documents.push(...page.items);
          cursor = page.nextCursor ?? undefined;
          if (maxDocuments !== null && documents.length >= maxDocuments && cursor) {
            truncated = true;
            break;
          }
        } while (cursor);
        if (sessionId && documents.length === 0) {
          throw new CliError(
            'SESSION_NOT_FOUND',
            `no authorized evidence found for session: ${sessionId}`,
            EXIT.unavailable,
          );
        }
        const dryRun = isDryRun(ctx, args);
        const service = new CandidateExtractionService(dryRun
          ? { saveCandidates: (candidates) => [...candidates] }
          : repository);
        const items = await service.extract({
          documents,
          extractor: new StructuralCandidateExtractor(),
          policy: {
            version: args.values.get('--policy-version') ?? '1.0.0',
            projectScope: workspaceId,
            temporalScope: 'source-event',
            minimumConfidence: boundedNumber(
              args.values.get('--min-confidence'),
              0.5,
              0,
              1,
              '--min-confidence',
            ),
          },
        });
        const scan = {
          complete: !truncated,
          documentsScanned: documents.length,
          pageSize,
          nextCursor: truncated ? cursor ?? null : null,
          limit: maxDocuments,
        };
        return dryRun
          ? preview(command, { items, count: items.length, durableMemoryWrites: 0, scan })
          : ok(command, { items, count: items.length, durableMemoryWrites: 0, scan });
      }
      case 'export': return await exportCommand(ctx, args, repository);
      case 'candidates': {
        const { workspaceId } = readAuthorizationContext(ctx, args, command, repository);
        const state = candidateState(args.values.get('--state'));
        return ok(command, {
          items: repository.listCandidates(state, workspaceId),
        });
      }
      case 'review': {
        const { workspaceId } = authorizationContext(ctx, args, command);
        const candidateId = requiredPositional(args, 0, 'candidate-id');
        const version = boundedInteger(
          requiredPositional(args, 1, 'version'),
          1,
          1,
          Number.MAX_SAFE_INTEGER,
          'version',
        );
        const toState = candidateState(requiredPositional(args, 2, 'state'));
        if (!toState) throw new CliError('INVALID_ARGUMENT', 'review state is required', EXIT.usage);
        if (isDryRun(ctx, args)) {
          return preview(command, {
            candidateId, version, toState,
            reviewer: requiredValue(args, '--reviewer'),
            reason: requiredValue(args, '--reason'),
            securityAcknowledged: args.flags.has('--acknowledge-security-risk'),
          });
        }
        return ok(command, repository.reviewCandidate({
          candidateId,
          version,
          toState,
          reviewer: requiredValue(args, '--reviewer'),
          reason: requiredValue(args, '--reason'),
          securityAcknowledged: args.flags.has('--acknowledge-security-risk'),
          workspaceId,
        }));
      }
      case 'promote': {
        const { workspaceId } = authorizationContext(ctx, args, command);
        const candidateId = requiredPositional(args, 0, 'candidate-id');
        const version = boundedInteger(
          requiredPositional(args, 1, 'version'),
          1,
          1,
          Number.MAX_SAFE_INTEGER,
          'version',
        );
        const consumer = requiredValue(args, '--consumer');
        const manifestPath = resolveMemoryConsumerManifest(ctx.cwd, consumer);
        const destination = consumer === 'line-memory'
          ? await createLineMemoryPromotionDestination(ctx.cwd, manifestPath)
          : new FilesystemMemoryDestination({
              projectRoot: ctx.cwd,
              consumer,
              manifestPath,
            });
        const scopedPromotionStore = {
          getCandidate: (id: string, candidateVersion?: number) =>
            repository.getCandidate(id, candidateVersion, workspaceId),
          getPromotionReceipt: (id: string, candidateVersion: number, namedConsumer: string) =>
            repository.getCandidate(id, candidateVersion, workspaceId)
              ? repository.getPromotionReceipt(id, candidateVersion, namedConsumer)
              : null,
          recordPromotion: (receipt: Parameters<typeof repository.recordPromotion>[0]) => {
            if (!repository.getCandidate(receipt.candidateId, receipt.candidateVersion, workspaceId)) {
              throw new SessionContractError(
                'OPERATION_NOT_AUTHORIZED',
                'candidate version is not available in the authorized workspace',
              );
            }
            return repository.recordPromotion(receipt);
          },
        };
        const gateway = new MemoryPromotionGateway(scopedPromotionStore);
        const promotionPreview = gateway.preview({ candidateId, version, destination });
        if (!args.flags.has('--confirm') || isDryRun(ctx, args)) {
          return preview(command, promotionPreview);
        }
        const receipt = await gateway.promote({
          candidateId,
          version,
          destination,
          reviewer: requiredValue(args, '--reviewer'),
          operationId: promotionPreview.operationId,
        });
        return ok(command, { preview: promotionPreview, receipt });
      }
      case 'tag': {
        const { workspaceId } = authorizationContext(ctx, args, command);
        const id = (await resolveSessionReference(repository, requiredPositional(args, 0, 'session-id'),
          sessionReferenceOptions(ctx, args, workspaceId))).session.sessionId;
        const tag = requiredPositional(args, 1, 'tag');
        if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(tag)) {
          throw new CliError('INVALID_TAG', 'tag must be 1-64 safe identifier characters', EXIT.usage);
        }
        if (isDryRun(ctx, args)) return preview(command, { sessionId: id, tag, wouldAdd: true });
        if (!repository.tagSession(id, tag, workspaceId)) {
          if (!repository.getSession(id, workspaceId)) {
            throw new CliError('SESSION_NOT_FOUND', `session not found: ${id}`, EXIT.unavailable);
          }
        }
        return ok(command, { sessionId: id, tag, tags: repository.listTags(id, workspaceId) });
      }
      case 'relocate': {
        const sourceId = requiredPositional(args, 0, 'source-id');
        const { workspaceId } = authorizationContext(ctx, args, command);
        const locator = requiredPositional(args, 1, 'file');
        if (!repository.getSource(sourceId, workspaceId)) {
          throw new CliError('SOURCE_NOT_FOUND', `source not found: ${sourceId}`, EXIT.unavailable);
        }
        const redactedLocator = redactSourceLocator(locator);
        if (isDryRun(ctx, args)) return preview(command, { sourceId, redactedLocator });
        repository.relocateSource(sourceId, redactedLocator, workspaceId);
        return ok(command, { sourceId, redactedLocator });
      }
      case 'reindex': {
        const allWorkspaces = args.flags.has('--all-workspaces');
        if (allWorkspaces && args.values.has('--workspace')) {
          throw new CliError(
            'INVALID_ARGUMENT',
            '--all-workspaces cannot be combined with --workspace',
            EXIT.usage,
          );
        }
        const workspaceId = allWorkspaces
          ? undefined
          : authorizationContext(ctx, args, command).workspaceId;
        const data = {
          operation: 'reindex',
          allWorkspaces,
          workspaceIds: allWorkspaces ? repository.listWorkspaceIds() : [workspaceId!],
        };
        if (isDryRun(ctx, args)) return preview(command, data);
        repository.reindex(workspaceId);
        return ok(command, data);
      }
      case 'audit': {
        const { workspaceId } = readAuthorizationContext(ctx, args, command, repository);
        const limit = boundedInteger(args.values.get('--limit'), 100, 1, 500, '--limit');
        const cursor = args.values.get('--cursor');
        if (args.flags.has('--otel')) {
          return ok(command, repository.exportMutationEventsOtel({
            workspaceId,
            limit,
            cursor,
          }));
        }
        const page = repository.listMutationEvents({ workspaceId, limit, cursor });
        return ok(command, {
          items: page.items,
          page: { limit, nextCursor: page.nextCursor },
        });
      }
      case 'delete': {
        const { workspaceId } = authorizationContext(ctx, args, command);
        const id = (await resolveSessionReference(repository, requiredPositional(args, 0, 'session-id'),
          sessionReferenceOptions(ctx, args, workspaceId))).session.sessionId;
        const counts = repository.deletionPreview(id, workspaceId);
        if (counts.sessions === 0) {
          throw new CliError('SESSION_NOT_FOUND', `session not found: ${id}`, EXIT.unavailable);
        }
        if (!args.flags.has('--confirm') || isDryRun(ctx, args)) {
          return preview(command, {
            sessionId: id, counts, providerLogsModified: false,
            confirmationRequired: true,
          });
        }
        repository.tombstoneSession(id, workspaceId);
        return ok(command, {
          sessionId: id, counts, providerLogsModified: false, outcome: 'tombstoned',
        });
      }
      case 'restore': {
        const { workspaceId } = authorizationContext(ctx, args, command);
        const id = (await resolveSessionReference(repository, requiredPositional(args, 0, 'session-id'),
          { ...sessionReferenceOptions(ctx, args, workspaceId), includeTombstoned: true })).session.sessionId;
        if (isDryRun(ctx, args)) return preview(command, { sessionId: id, wouldRestore: true });
        if (!repository.restoreSession(id, workspaceId)) {
          throw new CliError('SESSION_NOT_FOUND', `tombstoned session not found: ${id}`, EXIT.unavailable);
        }
        return ok(command, { sessionId: id, outcome: 'restored', providerLogsModified: false });
      }
      case 'purge': {
        const { workspaceId } = authorizationContext(ctx, args, command);
        const reference = requiredPositional(args, 0, 'session-id');
        // Completed purge receipts retain their internal ID after the row is removed.
        const id = repository.getCompletedPurge(reference, workspaceId) ? reference
          : (await resolveSessionReference(repository, reference,
            { ...sessionReferenceOptions(ctx, args, workspaceId), includeTombstoned: true })).session.sessionId;
        const completed = repository.getCompletedPurge(id, workspaceId);
        if (completed) {
          return ok(command, {
            receipt: completed,
            dependentDecisions: repository.listPromotionDependencyDecisions(completed.operationId),
            duplicate: true,
            providerLogsModified: false,
          });
        }
        const purgePreview = repository.previewPurge(id, workspaceId);
        const requestedAction = args.values.get('--dependent-action');
        const action = purgePreview.promotedDependents.length > 0 && requestedAction
          ? dependentAction(requestedAction)
          : 'origin_unavailable';
        const basis = purgePreview.promotedDependents.length > 0
          ? (args.values.get('--basis') ?? 'not-yet-confirmed')
          : (args.values.get('--basis') ?? 'no-promoted-dependents');
        const decisions = purgePreview.promotedDependents.map((item) => ({
          dependentId: item.dependentId,
          action,
          basis,
        }));
        const dispositionCoordinator = new FilesystemPromotionDispositionCoordinator({
          projectRoot: ctx.cwd,
          allowedRoots: ['.aiwg'],
        });
        if (!args.flags.has('--confirm') || isDryRun(ctx, args)) {
          return preview(command, {
            ...purgePreview,
            artifactEffects: requestedAction
              ? dispositionCoordinator.preview(purgePreview, decisions)
              : purgePreview.promotedDependents.map((item) => ({
                  dependentId: item.dependentId,
                  destinationRef: item.destinationRef,
                  allowedActions: [
                    'origin_unavailable', 'retain', 'revoke',
                    'supersede', 'delete', 'abort',
                  ],
                  confirmationRequired: true,
                })),
            providerLogsModified: false,
          });
        }
        if (purgePreview.promotedDependents.length > 0) {
          dependentAction(requiredValue(args, '--dependent-action'));
          requiredValue(args, '--basis');
        }
        const disposition = dispositionCoordinator.apply(purgePreview, decisions);
        const receipt = repository.purgeSession({
          preview: purgePreview,
          actorClass: requiredValue(args, '--actor-class'),
          reasonCode: requiredValue(args, '--reason-code'),
          decisions,
        });
        dispositionCoordinator.catalogCommitted(receipt.operationId);
        return ok(command, {
          receipt,
          artifactDisposition: disposition,
          dependentDecisions: repository.listPromotionDependencyDecisions(receipt.operationId),
          providerLogsModified: false,
        });
      }
      case 'doctor': {
        const workspacePath = resolve(ctx.cwd, args.values.get('--workspace') ?? ctx.cwd);
        const workspace = existsSync(workspacePath) ? realpathSync(workspacePath) : workspacePath;
        const config = await readAiwgConfig(workspace);
        const manifestPath = resolve(ctx.cwd, args.values.get('--manifest') ?? defaultDiscoveryManifestPath(workspace));
        const preflight = existsSync(manifestPath)
          ? (await readDiscoveryManifest(manifestPath)).preflight
          : repository.getCoverage(workspace).preflight;
        const warnings = providerScopeWarnings(config?.providers ?? [], preflight?.expectedProviders ?? [], preflight?.scopeWarnings);
        return ok(command, {
          database: redactSourceLocator(databasePath(ctx, args)),
          health: repository.doctor(),
          warnings,
          jsonContractVersion: JSON_CONTRACT_VERSION,
        });
      }
      default:
        throw new CliError('UNKNOWN_COMMAND', `unknown sessions command: ${command}`, EXIT.usage);
    }
  } finally {
    repository.close();
  }
}

function assertSupportedImportProvider(providerInput: string): SessionProviderId {
  const provider = assertSessionProviderId(providerInput);
  if (provider !== 'generic' && provider !== 'claude' && provider !== 'codex'
    && provider !== 'copilot' && provider !== 'cursor' && provider !== 'factory'
    && provider !== 'hermes' && provider !== 'opencode' && provider !== 'openclaw'
    && provider !== 'openhuman' && provider !== 'grokbot' && provider !== 'grok-build' && provider !== 'muse' && provider !== 'pi' && provider !== 'omp' && provider !== 'deepseek-harness' && provider !== 'warp' && provider !== 'devin-desktop') {
    throw new CliError('UNSUPPORTED_OPERATION', `session import is not implemented for ${provider}`, EXIT.unsupported);
  }
  return provider;
}

function adapterVersionFor(provider: SessionProviderId): string {
  switch (provider) {
    case 'claude': return CLAUDE_ADAPTER_VERSION;
    case 'codex': return CODEX_ADAPTER_VERSION;
    case 'copilot': return COPILOT_ADAPTER_VERSION;
    case 'cursor': return CURSOR_ADAPTER_VERSION;
    case 'factory': return FACTORY_ADAPTER_VERSION;
    case 'hermes': return HERMES_ADAPTER_VERSION;
    case 'opencode': return OPENCODE_ADAPTER_VERSION;
    case 'openclaw': return OPENCLAW_ADAPTER_VERSION;
    case 'openhuman': return OPENHUMAN_ADAPTER_VERSION;
    case 'grokbot': return GROKBOT_ADAPTER_VERSION;
    case 'grok-build': return GROK_BUILD_ADAPTER_VERSION;
    case 'muse': return MUSE_ADAPTER_VERSION;
    case 'pi': return PI_ADAPTER_VERSION;
    case 'omp': return OMP_ADAPTER_VERSION;
    case 'deepseek-harness': return DEEPSEEK_HARNESS_ADAPTER_VERSION;
    case 'warp': return WARP_ADAPTER_VERSION;
    case 'devin-desktop': return DEVIN_DESKTOP_ADAPTER_VERSION;
    default: return GENERIC_ADAPTER_VERSION;
  }
}

/**
 * `aiwg sessions import --from-dir <dir>` (#3168). Batch-imports every
 * recognised provider export file in one intake directory: one receipt per
 * file plus a summary. Files already imported are skipped by content digest
 * before any adapter work; unrecognised files are skipped with a reason.
 * Each remaining file imports through the single-file path, so adapter
 * selection, redaction, and idempotency semantics are identical.
 */
function importFailureReason(error: unknown): string {
  if (error instanceof CliError) return `${error.code}: ${error.message}`;
  if (error instanceof SessionContractError) return `${error.code}: ${error.message}`;
  return `IMPORT_INTERRUPTED: ${error instanceof Error ? error.message : String(error)}`;
}

async function importSource(
  ctx: HandlerContext,
  args: ParsedArgs,
): Promise<{ envelope: Envelope; exitCode: number }> {
  const fromDir = args.values.get('--from-dir');
  if (fromDir !== undefined) {
    return importFromDir(ctx, args, resolve(ctx.cwd, fromDir), {
      assertSupportedImportProvider, normalizeWorkspaceId, isDryRun, preview, ok,
      openRepository, adapterVersionFor, importSource, importFailureReason,
    });
  }
  const limits = await configuredImportLimits(ctx, args);
  const input = resolve(ctx.cwd, requiredPositional(args, 0, 'file'));
  const providerInput = args.values.get('--provider') ?? 'generic';
  const provider = assertSupportedImportProvider(providerInput);
  const sourceId = requiredValue(args, '--source-id');
  const workspaceId = args.values.has('--workspace')
    ? normalizeWorkspaceId(ctx.cwd, args.values.get('--workspace')!)
    : 'default';
  const isClaude = provider === 'claude';
  const isCodex = provider === 'codex';
  const isCopilot = provider === 'copilot';
  const isCursor = provider === 'cursor';
  const isFactory = provider === 'factory';
  const isHermes = provider === 'hermes';
  const isOpenCode = provider === 'opencode';
  const isOpenClaw = provider === 'openclaw';
  const isOpenHuman = provider === 'openhuman';
  const isGrokbot = provider === 'grokbot';
  const isGrokbotNative = isGrokbot
    && classifyGrokbotBlobName(basename(input))?.kind === 'transcript-replica';
  const isGrokBuild = provider === 'grok-build';
  const isGrokBuildNative = isGrokBuild
    && basename(input) === 'chat_history.jsonl';
  const isMuse = provider === 'muse';
  const isPi = provider === 'pi';
  const isOmp = provider === 'omp';
  const isDsh = provider === 'deepseek-harness';
  const isWarp = provider === 'warp';
  const isDevinDesktop = provider === 'devin-desktop';
  const adapter: SessionSourceAdapter = isDsh ? new DeepSeekHarnessSessionAdapter(limits) : isOmp ? new OmpSessionAdapter(limits) : isClaude
    ? new ClaudeSessionAdapter(limits)
    : isCodex
      ? new CodexSessionAdapter(limits)
      : isCopilot
        ? new CopilotSessionAdapter(limits)
        : isCursor
          ? new CursorSessionAdapter(limits)
          : isFactory
            ? new FactorySessionAdapter(limits)
            : isHermes
              ? new HermesSessionAdapter(limits)
              : isOpenCode
                ? new OpenCodeSessionAdapter(limits)
                : isOpenClaw
                  ? new OpenClawSessionAdapter(limits)
                  : isOpenHuman
                    ? new OpenHumanSessionAdapter(limits)
                    : isGrokbot
                      ? new GrokbotSessionAdapter(limits)
                      : isGrokBuild
                        ? new GrokBuildSessionAdapter(limits, undefined, { cwd: ctx.cwd, binary: args.values.get('--grok-bin') })
                      : isMuse
                        ? new MuseSessionAdapter(limits)
                      : isPi
                        ? new PiSessionAdapter(limits)
                    : isWarp
                      ? new WarpSessionAdapter(limits)
                      : isDevinDesktop
                        ? new DevinDesktopSessionAdapter(limits)
                        : new GenericSessionInterchangeAdapter(limits);
  const locatorClass = isDsh ? 'deepseek-harness-session-v2-jsonl' : isOmp ? 'omp-session-v3-jsonl' : isClaude
    ? claudeLocatorClass(input)
    : isCodex
      ? (input.endsWith('.app-server.jsonl') ? 'codex-app-server-jsonl' : 'codex-rollout-jsonl')
      : isCopilot
        ? 'copilot-chat-json-export'
        : isCursor
          ? cursorLocatorClass(input)
          : isFactory
            ? 'factory-droid-jsonl'
            : isHermes
              ? 'hermes-export-jsonl'
              : isOpenCode
                ? 'opencode-export-json'
                : isOpenClaw
                  ? 'openclaw-consistent-snapshot-jsonl'
                  : isOpenHuman
                    ? 'openhuman-enriched-jsonl'
                  : isGrokbot
                    ? (isGrokbotNative ? GROKBOT_NATIVE_REPLICA_LOCATOR_CLASS : 'manual-export')
                    : isGrokBuild
                      ? (isGrokBuildNative ? GROK_BUILD_NATIVE_LOCATOR_CLASS : GROK_BUILD_CLI_EXPORT_LOCATOR_CLASS)
                    : isMuse
                      ? 'manual-export'
                    : isPi
                        ? 'pi-session-v3-jsonl'
                    : isWarp
                      ? 'warp-markdown-export'
                      : isDevinDesktop
                        ? 'devin-desktop-cascade-hook-jsonl'
                        : 'manual-export';
  const selectedSource: SelectedSource = {
    provider, locator: input, locatorClass, sourceId,
    authorizedScope: { workspaceId, allowedRoots: [dirname(input)] },
  };
  const probe = await adapter.inspect(selectedSource);
  const workspaceReport = importWorkspaceReport(workspaceId, args.values.has('--workspace'), probe);
  workspaceReport.warnings.push(...(probe.warnings ?? []));
  const source = SessionSourceSchema.parse({
    contractVersion: SESSION_CONTRACT_VERSION, sourceId, provider,
    providerProfile: isDsh ? 'native-session-v2-jsonl' : isOmp ? 'native-title-slot-v3' : isClaude
      ? claudeProviderProfile(locatorClass)
      : isCodex
        ? 'app-server-v2-rollout-fallback'
        : isCopilot
          ? 'vscode-chat-json-export'
          : isCursor
            ? cursorProviderProfile(locatorClass)
            : isFactory
              ? 'documented-project-jsonl'
              : isHermes
                ? 'native-schema-23-export'
                : isOpenCode
                  ? 'sanitized-json-export'
                  : isOpenClaw
                    ? 'schema-16-event-v3-consistent-snapshot'
                    : isOpenHuman
                      ? 'schema-1-session-raw-enriched'
                      : isGrokbot
                        ? (isGrokbotNative ? 'grokbot-native-transcript-replica-v1' : 'manual-interchange')
                        : isGrokBuild
                          ? (isGrokBuildNative ? 'grok-build-native-chat-history-v1' : 'documented-cli-markdown-export')
                        : isMuse
                          ? 'muse-export-trajectory-v1'
                        : isWarp
                          ? 'manual-lossy-markdown-export'
                        : isDevinDesktop
                          ? 'opt-in-cascade-transcript-hook'
                          : 'manual-interchange',
    locatorClass, redactedLocator: redactSourceLocator(input),
    adapterVersion: isDsh ? DEEPSEEK_HARNESS_ADAPTER_VERSION : isOmp ? OMP_ADAPTER_VERSION : isClaude
      ? CLAUDE_ADAPTER_VERSION
      : isCodex
        ? CODEX_ADAPTER_VERSION
        : isCopilot
          ? COPILOT_ADAPTER_VERSION
          : isCursor
            ? CURSOR_ADAPTER_VERSION
            : isFactory
              ? FACTORY_ADAPTER_VERSION
              : isHermes
                ? HERMES_ADAPTER_VERSION
                : isOpenCode
                  ? OPENCODE_ADAPTER_VERSION
                  : isOpenClaw
                    ? OPENCLAW_ADAPTER_VERSION
                    : isOpenHuman
                      ? OPENHUMAN_ADAPTER_VERSION
                      : isGrokbot
                        ? GROKBOT_ADAPTER_VERSION
                        : isGrokBuild
                          ? GROK_BUILD_ADAPTER_VERSION
                        : isMuse
                          ? MUSE_ADAPTER_VERSION
                        : isWarp
                          ? WARP_ADAPTER_VERSION
                        : isDevinDesktop
                          ? DEVIN_DESKTOP_ADAPTER_VERSION
                          : GENERIC_ADAPTER_VERSION,
    sourceSchemaVersion: probe.sourceSchemaVersion,
    disposition: isWarp || (isGrokbot && !isGrokbotNative) || isMuse
      ? 'manual-only'
      : isClaude || isCodex || isCopilot || isCursor || isFactory || isHermes
        || isOpenCode || isOpenClaw || isOpenHuman || isGrokbotNative || isGrokBuild || isDevinDesktop || isOmp || isDsh || isPi
        ? 'implemented' : 'manual-only',
    operationalState: probe.operationalState,
    consistency: probe.consistency, authorizedAt: new Date().toISOString(),
    extensions: isDsh ? { 'native.deepseek-harness': {} } : isOmp ? { 'native.omp': {} } : isClaude
      ? { 'native.claude': {} }
      : isCodex
        ? { 'native.codex': {} }
        : isCopilot
          ? { 'native.copilot': {} }
          : isCursor
            ? { 'native.cursor': {} }
            : isFactory
              ? { 'native.factory': {} }
              : isHermes
                ? { 'native.hermes': {} }
                : isOpenCode
                  ? { 'native.opencode': {} }
                  : isOpenClaw
                    ? { 'native.openclaw': {} }
                    : isOpenHuman
                      ? { 'native.openhuman': {} }
                      : isGrokbot
                        ? { 'native.grokbot': {} }
                        : isGrokBuild
                          ? { 'native.grok-build': { acquisition: isGrokBuildNative ? GROK_BUILD_NATIVE_LOCATOR_CLASS : 'grok-cli-export-markdown' } }
                        : isMuse
                          ? { 'native.muse': {} }
                        : isWarp
                          ? { 'native.warp': {} }
                        : isDevinDesktop
                          ? { 'native.devin-desktop': {
                              product: 'Devin Desktop',
                              compatibilityProviderId: 'windsurf',
                            } }
                          : { 'native.generic': {} },
  });
  if (isDryRun(ctx, args)) {
    return preview('import', { source, ...workspaceReport, wouldInspect: true, wouldPersist: false });
  }
  const lease = await acquireImportLease(
    databasePath(ctx, args),
    sha256(['single-source-import', sourceId, workspaceId].join('\0')),
    {
      waitMs: boundedInteger(
        args.values.get('--lock-wait-ms'),
        5_000,
        0,
        300_000,
        '--lock-wait-ms',
      ),
    },
  );
  try {
    const repository = openRepository(ctx, args);
    try {
      const interruptedRuns = repository.interruptRunningBatchImports();
      const receipts = await new IncrementalSessionImporter(repository).import({
        source, selectedSource, adapter, workspaceId, policyVersion: '1.0.0', limits,
        inactivityThresholdMs: inactivityThreshold(args.values.get('--inactivity-threshold')),
      });
      for (const warning of workspaceReport.warnings) console.error(`WARNING ${warning}`);
      return ok('import', {
        sourceId,
        ...workspaceReport,
        receipts,
        alreadyImported: receipts.length === 0 || receipts.every(receipt => receipt.outcome === 'duplicate'),
        interruptedRuns,
        totals: {
          sessionsInserted: receipts.reduce((sum, item) => sum + item.sessionsInserted, 0),
          eventsInserted: receipts.reduce((sum, item) => sum + item.eventsInserted, 0),
        },
      });
    } finally {
      repository.close();
    }
  } finally {
    await lease.release();
  }
}

/**
 * Report which catalog workspace an import uses (#2967). A source-declared
 * workspace is provenance only; it never selects the authorization scope.
 */
function importWorkspaceReport(
  workspaceId: string,
  fromArgument: boolean,
  probe: SourceProbe,
): {
  workspaceId: string;
  workspaceSource: 'argument' | 'default';
  declaredWorkspaceId?: string;
  warnings: string[];
} {
  const warnings: string[] = [];
  const declared = probe.declaredWorkspaceId;
  if (declared !== undefined && declared !== workspaceId) {
    warnings.push(
      `source declares workspace "${declared}" but sessions are imported into "${workspaceId}"`
        + `${fromArgument ? '' : ' (no --workspace given)'}; pass --workspace to choose the catalog workspace`,
    );
  }
  return {
    workspaceId,
    workspaceSource: fromArgument ? 'argument' : 'default',
    ...(declared === undefined ? {} : { declaredWorkspaceId: declared }),
    warnings,
  };
}

/**
 * `aiwg sessions export {plan,build,verify,unpack}` (#2564). Sub-verb after
 * `export`, matching the issue's proposed shape:
 *   export plan --workspace ID --out selection.json SESSION_ID...
 *   export build --plan selection.json --out DIRECTORY
 *   export verify --input evidence.shard
 *   export unpack --input evidence.shard --out DIRECTORY
 */
async function exportCommand(
  ctx: HandlerContext,
  args: ParsedArgs,
  repository: SessionRepository,
): Promise<{ envelope: Envelope; exitCode: number }> {
  const subVerb = requiredPositional(args, 0, 'export sub-command (plan|build|verify|unpack)');
  const command = `export.${subVerb}`;
  if (subVerb === 'plan') return exportPlan(ctx, args, repository, command);
  if (subVerb === 'build') return exportBuild(ctx, args, repository, command);
  if (subVerb === 'verify') return exportVerify(ctx, args, command);
  if (subVerb === 'unpack') return exportUnpack(ctx, args, command);
  throw new CliError('UNKNOWN_COMMAND', `unknown export sub-command: ${subVerb}`, EXIT.usage);
}

async function exportPlan(
  ctx: HandlerContext,
  args: ParsedArgs,
  repository: SessionRepository,
  command: string,
): Promise<{ envelope: Envelope; exitCode: number }> {
  const workspaceId = normalizeWorkspaceId(ctx.cwd, requiredValue(args, '--workspace'));
  const out = resolve(ctx.cwd, requiredValue(args, '--out'));
  const flagSelection = args.values.get('--session')?.split(',').map((value) => value.trim()).filter(Boolean) ?? [];
  const sessionIds: string[] = [];
  for (const reference of new Set([...flagSelection, ...args.positionals.slice(1)])) {
    const { session } = await resolveSessionReference(repository, reference, sessionReferenceOptions(ctx, args, workspaceId));
    if (!sessionIds.includes(session.sessionId)) sessionIds.push(session.sessionId);
  }
  const { plan } = buildSessionExportPlan(repository, { workspaceId, sessionIds, projectRoot: ctx.cwd });
  mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
  writeFileSync(out, `${JSON.stringify(plan, null, 2)}\n`, { mode: 0o600 });
  return ok(command, {
    plan: out,
    totals: plan.totals,
    sessions: plan.sessions.map((entry) => entry.sessionId),
    outputs: plan.outputs.length,
  });
}

async function exportBuild(
  ctx: HandlerContext,
  args: ParsedArgs,
  repository: SessionRepository,
  command: string,
): Promise<{ envelope: Envelope; exitCode: number }> {
  const planPath = resolve(ctx.cwd, requiredValue(args, '--plan'));
  const outDirectory = resolve(ctx.cwd, requiredValue(args, '--out'));
  const shardName = args.values.get('--shard-name') ?? 'evidence.shard';
  if (basename(shardName) !== shardName) {
    throw new CliError('INVALID_ARGUMENT', '--shard-name must be a filename, not a path', EXIT.usage);
  }
  const finalPath = join(outDirectory, shardName);
  const receiptPath = `${finalPath}.receipt.json`;
  if (!args.flags.has('--force') && (existsSync(finalPath) || existsSync(receiptPath))) {
    throw new CliError(
      'OUTPUT_EXISTS',
      `refusing to overwrite an existing shard or receipt: ${finalPath} (use --force to replace)`,
      EXIT.usage,
    );
  }
  let plan: SessionExportPlan;
  try {
    plan = JSON.parse(readFileSync(planPath, 'utf8')) as SessionExportPlan;
  } catch {
    throw new CliError('MALFORMED_SOURCE', `plan file is not readable JSON: ${planPath}`, EXIT.usage);
  }
  if (plan.schemaVersion !== SESSION_EXPORT_PLAN_SCHEMA_VERSION) {
    throw new CliError(
      'UNKNOWN_SCHEMA_MAJOR',
      `plan schemaVersion ${plan.schemaVersion} is not supported by this build (expected ${SESSION_EXPORT_PLAN_SCHEMA_VERSION})`,
      EXIT.contract,
    );
  }
  // Recheck source changes before writing (#2564 acceptance criteria):
  // re-select from the live repository and reject on any digest drift.
  const {
    sessions, eventsBySessionId, catalogTagsBySessionId, outputBytesByRegistrationId, attachmentBytesByEventId,
  } = reverifySessionExportPlan(repository, plan, { projectRoot: ctx.cwd });
  const includeBytes = args.flags.has('--include-bytes');
  const outputs = plan.outputs.map((output) => ({
    ...output,
    bytesEmbedded: includeBytes && outputBytesByRegistrationId.has(output.registrationId),
  }));
  const index = buildSessionAiwgFortemiIndexExport(
    plan.workspaceId, sessions, eventsBySessionId, outputs, catalogTagsBySessionId,
    // Resolve image references against the live catalog: available blobs
    // export as references, missing ones as explicit unavailable (#3265).
    (event) => repository.resolveEventImages(event),
  );
  // aiwgFortemiIndexToKnowledgeShardWithReport targets the declared
  // full-v1/2.0.0 archive contract and validates losslessness -- unlike the
  // plain aiwgFortemiIndexToKnowledgeShard (core-v1), which silently embeds
  // the whole input record as opaque note metadata regardless of whether it
  // maps to any native component. The mapping in fortemi-export-mapping.ts
  // was built specifically so every AIWG-specific field lands in a real
  // full-v1 component (tags, provenance_events) rather than being smuggled
  // through as an unmapped blob.
  const { aiwgFortemiIndexToKnowledgeShardWithReport } = await import('@fortemi/core');
  const result = await aiwgFortemiIndexToKnowledgeShardWithReport(index);
  if (!result.success || !result.archive) {
    throw new CliError(
      'MALFORMED_SOURCE',
      `full-v1 shard conversion failed: ${JSON.stringify(result.losses)}`,
      EXIT.contract,
    );
  }
  let bytes = result.archive;
  let embeddedAttachmentCount = 0;
  let embeddedAttachmentBytes = 0;
  if (includeBytes) {
    const maximum = Number(args.values.get('--max-attachment-bytes') ?? 64 * 1024 * 1024);
    if (!Number.isSafeInteger(maximum) || maximum <= 0) {
      throw new CliError('INVALID_ARGUMENT', '--max-attachment-bytes must be a positive integer', EXIT.usage);
    }
    const attachments = plan.outputs.map((output) => {
      const content = outputBytesByRegistrationId.get(output.registrationId)!;
      if (content.length > maximum) {
        throw new CliError(
          'SOURCE_TOO_LARGE',
          `registered output exceeds --max-attachment-bytes: ${output.outputLocator}`,
          EXIT.contract,
        );
      }
      return {
        recordId: `output_${output.registrationId}`,
        attachmentId: randomUUID(),
        filename: basename(output.outputLocator),
        mimeType: output.mediaType,
        bytes: content,
      };
    });
    for (const attachment of plan.attachments ?? []) {
      const content = attachmentBytesByEventId.get(attachment.eventId)!;
      if (content.length > maximum) {
        throw new CliError(
          'SOURCE_TOO_LARGE',
          `session attachment exceeds --max-attachment-bytes: ${attachment.filename}`,
          EXIT.contract,
        );
      }
      attachments.push({
        recordId: attachment.eventId,
        attachmentId: randomUUID(),
        filename: basename(attachment.filename),
        mimeType: attachment.mediaType,
        bytes: content,
      });
    }
    embeddedAttachmentCount = attachments.length;
    embeddedAttachmentBytes = attachments.reduce((sum, attachment) => sum + attachment.bytes.length, 0);
    bytes = await embedAttachmentsInFullV1Shard(bytes, attachments);
  }
  mkdirSync(outDirectory, { recursive: true, mode: 0o700 });
  // Interrupted writes must never be mistaken for a completed export: write
  // to a sibling temp file, then rename (atomic on the same filesystem), and
  // only then write the receipt -- the receipt's existence is the completion
  // signal, not the shard file's.
  const tempPath = join(outDirectory, `.${shardName}.${randomUUID()}.tmp`);
  writeFileSync(tempPath, bytes, { mode: 0o600 });
  if (args.flags.has('--force')) renameSync(tempPath, finalPath);
  else {
    try {
      linkSync(tempPath, finalPath);
      unlinkSync(tempPath);
    } catch (error) {
      if (existsSync(tempPath)) unlinkSync(tempPath);
      throw new CliError('OUTPUT_EXISTS', `refusing to overwrite an existing shard: ${finalPath}`, EXIT.usage, error);
    }
  }
  const readBack = readFileSync(finalPath);
  const shardDigest = sha256(readBack);
  if (readBack.length !== bytes.length) {
    throw new CliError('IMPORT_INTERRUPTED', 'shard readback size did not match the written archive', EXIT.storage);
  }
  const receipt = {
    schemaVersion: '1.0.0',
    generatedAt: new Date().toISOString(),
    workspaceId: plan.workspaceId,
    planGeneratedAt: plan.generatedAt,
    sessionIds: plan.sessions.map((entry) => entry.sessionId),
    totals: plan.totals,
    indexSchemaVersion: index.schema_version,
    archiveProfile: result.profile,
    archiveSchemaVersion: result.schema_version,
    lossless: result.lossless,
    losses: result.losses,
    fortemiReceipt: result.receipt,
    shardFile: shardName,
    shardDigest,
    shardBytes: readBack.length,
    embeddedAttachmentCount,
    embeddedAttachmentBytes,
  };
  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, {
    mode: 0o600,
    flag: args.flags.has('--force') ? 'w' : 'wx',
  });
  return ok(command, { shard: finalPath, receipt: receiptPath, ...receipt });
}

async function exportVerify(
  ctx: HandlerContext,
  args: ParsedArgs,
  command: string,
): Promise<{ envelope: Envelope; exitCode: number }> {
  const input = resolve(ctx.cwd, requiredValue(args, '--input'));
  let bytes: Buffer;
  try {
    bytes = readFileSync(input);
  } catch {
    throw new CliError('SOURCE_NOT_AUTHORIZED', `shard file is not readable: ${input}`, EXIT.usage);
  }
  let recovered;
  let embeddedAttachments;
  try {
    recovered = recoverAiwgFortemiIndexFromFullV1Shard(bytes);
    embeddedAttachments = recoverEmbeddedAttachments(bytes);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CliError('MALFORMED_SOURCE', `shard failed validation: ${message}`, EXIT.contract);
  }
  const shardDigest = sha256(bytes);
  const receiptPath = `${input}.receipt.json`;
  let receiptMatches: boolean | null = null;
  if (existsSync(receiptPath)) {
    try {
      const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as { shardDigest?: string; shardBytes?: number };
      receiptMatches = receipt.shardDigest === shardDigest && receipt.shardBytes === bytes.length;
    } catch {
      receiptMatches = false;
    }
  }
  return ok(command, {
    valid: true,
    schemaVersion: recovered.schema_version,
    itemCount: recovered.items.length,
    shardDigest,
    shardBytes: bytes.length,
    receiptChecked: existsSync(receiptPath),
    receiptMatches,
    embeddedAttachmentCount: embeddedAttachments.length,
  });
}

async function exportUnpack(
  ctx: HandlerContext,
  args: ParsedArgs,
  command: string,
): Promise<{ envelope: Envelope; exitCode: number }> {
  const input = resolve(ctx.cwd, requiredValue(args, '--input'));
  const outDirectory = resolve(ctx.cwd, requiredValue(args, '--out'));
  let bytes: Buffer;
  try {
    bytes = readFileSync(input);
  } catch {
    throw new CliError('SOURCE_NOT_AUTHORIZED', `shard file is not readable: ${input}`, EXIT.usage);
  }
  let recovered;
  try {
    recovered = recoverAiwgFortemiIndexFromFullV1Shard(bytes);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CliError('MALFORMED_SOURCE', `shard failed validation: ${message}`, EXIT.contract);
  }
  const attachments = recoverEmbeddedAttachments(bytes);
  mkdirSync(outDirectory, { recursive: true, mode: 0o700 });
  const finalPath = join(outDirectory, 'index.json');
  if (!args.flags.has('--force') && existsSync(finalPath)) {
    throw new CliError('OUTPUT_EXISTS', `refusing to overwrite recovered output: ${finalPath}`, EXIT.usage);
  }
  const attachmentPaths = attachments.map((attachment) => join(
    outDirectory, 'attachments', attachment.recordId, basename(attachment.filename),
  ));
  if (!args.flags.has('--force')) {
    const conflict = attachmentPaths.find((attachmentPath) => existsSync(attachmentPath));
    if (conflict) throw new CliError('OUTPUT_EXISTS', `refusing to overwrite recovered attachment: ${conflict}`, EXIT.usage);
  }
  const tempPath = join(outDirectory, `.index.json.${randomUUID()}.tmp`);
  writeFileSync(tempPath, `${JSON.stringify(recovered, null, 2)}\n`, { mode: 0o600 });
  renameSync(tempPath, finalPath);
  for (const [index, attachment] of attachments.entries()) {
    const attachmentDirectory = join(outDirectory, 'attachments', attachment.recordId);
    mkdirSync(attachmentDirectory, { recursive: true, mode: 0o700 });
    writeFileSync(attachmentPaths[index], attachment.bytes, { mode: 0o600 });
  }
  return ok(command, {
    index: finalPath,
    schemaVersion: recovered.schema_version,
    itemCount: recovered.items.length,
    sessionRecordCount: recovered.items.filter((item) => item.type === 'aiwg.session').length,
    eventRecordCount: recovered.items.filter((item) => item.type === 'aiwg.session-event').length,
    recoveredAttachmentCount: attachments.length,
    recoveredAttachmentBytes: attachments.reduce((sum, attachment) => sum + attachment.bytes.length, 0),
  });
}

async function discoverWorkspace(
  ctx: HandlerContext,
  args: ParsedArgs,
): Promise<{ envelope: Envelope; exitCode: number }> {
  const workspace = resolve(ctx.cwd, requiredValue(args, '--workspace'));
  const config = await readAiwgConfig(workspace);
  const canonicalWorkspace = realpathSync(workspace);
  const manifestPath = resolve(
    ctx.cwd,
    args.values.get('--manifest') ?? defaultDiscoveryManifestPath(canonicalWorkspace),
  );
  const exclude = resolveImportExclusions(config?.sessions?.import, args.exclude);
  const previous = exclude.length > 0 && existsSync(manifestPath) ? await readDiscoveryManifest(manifestPath) : undefined;
  const manifest = await discoverWorkspaceHistories({
    workspace,
    claudeContext: { environment: parseClaudeEnvironment(args.values.get('--claude-environment')) },
    claudeProjectDirs: args.claudeProjectDirs.map(root => resolve(ctx.cwd, root)),
    knownSources: previous?.workspaceId === canonicalWorkspace ? previous.sources : undefined,
    exclude,
    expectedProviders: requestedProviders(args),
    providerHome: args.values.has('--provider-home')
      ? resolve(ctx.cwd, args.values.get('--provider-home')!)
      : undefined,
    ompRoot: args.values.has('--omp-root')
      ? resolve(ctx.cwd, args.values.get('--omp-root')!) : undefined,
    museRoot: args.values.has('--muse-root')
      ? resolve(ctx.cwd, args.values.get('--muse-root')!) : undefined,
    dshRoot: args.values.has('--dsh-root')
      ? resolve(ctx.cwd, args.values.get('--dsh-root')!) : undefined,
    grokbotRoot: args.values.has('--grokbot-root')
      ? resolve(ctx.cwd, args.values.get('--grokbot-root')!) : undefined,
    grokRoot: args.values.has('--grok-root')
      ? resolve(ctx.cwd, args.values.get('--grok-root')!) : undefined,
    grokActiveSessions: args.values.has('--grok-active-sessions')
      ? resolve(ctx.cwd, args.values.get('--grok-active-sessions')!) : undefined,
    hermesRoot: args.values.has('--hermes-root')
      ? resolve(ctx.cwd, args.values.get('--hermes-root')!) : undefined,
    codexRoots: [
      ...(config?.sessions?.codex_roots ?? []).map((root) => resolve(workspace, root)),
      ...args.codexRoots.map((root) => resolve(ctx.cwd, root)),
    ],
  });
  const data = {
    warnings: [...(manifest.preflight?.scopeWarnings ?? []), ...manifest.sources.flatMap(source => source.warnings ?? [])],
    manifest: publicDiscoveryManifest(manifest),
    manifestPath: redactSourceLocator(manifestPath),
    exactManifestRequiredForImport: true,
  };
  if (isDryRun(ctx, args)) {
    return preview('discover', { ...data, wouldPersistManifest: false });
  }
  await writeDiscoveryManifest(manifestPath, manifest);
  return ok('discover', { ...data, manifestPersisted: true });
}

async function importDiscovered(
  ctx: HandlerContext,
  args: ParsedArgs,
): Promise<{ envelope: Envelope; exitCode: number }> {
  const workspace = resolve(ctx.cwd, requiredValue(args, '--workspace'));
  const canonicalWorkspace = realpathSync(workspace);
  const limits = await configuredImportLimits(ctx, args, canonicalWorkspace);
  const config = await readAiwgConfig(canonicalWorkspace);
  const exclude = resolveImportExclusions(config?.sessions?.import, args.exclude);
  const manifestPath = resolve(
    ctx.cwd,
    args.values.get('--manifest') ?? defaultDiscoveryManifestPath(canonicalWorkspace),
  );
  const manifest = await readDiscoveryManifest(manifestPath);
  await assertClaudeManifestBoundary(manifest, args.claudeProjectDirs.map(root => resolve(ctx.cwd, root)));
  if (manifest.workspaceId !== canonicalWorkspace) {
    throw new CliError(
      'MANIFEST_WORKSPACE_MISMATCH',
      'discovery manifest does not belong to the explicitly authorized workspace',
      EXIT.contract,
    );
  }
  const carryPath = args.values.has('--carry-forward')
    ? resolve(ctx.cwd, args.values.get('--carry-forward')!) : undefined;
  if (carryPath) {
    const sourceStat = statSync(carryPath);
    const target = databasePath(ctx, args);
    if (existsSync(target)) {
      const targetStat = statSync(target);
      if (sourceStat.dev === targetStat.dev && sourceStat.ino === targetStat.ino) {
        throw new CliError('INVALID_ARGUMENT', 'carry-forward requires a separate destination catalog', EXIT.usage);
      }
    }
  }
  const expected = requestedProviders(args);
  const warnings = [...providerScopeWarnings(config?.providers ?? [], manifest.preflight?.expectedProviders ?? [], manifest.preflight?.scopeWarnings),
    ...manifest.sources.flatMap(source => source.warnings ?? [])];
  if (expected && JSON.stringify(expected) !== JSON.stringify(manifest.preflight?.expectedProviders)) {
    throw new SessionContractError('INVALID_ARGUMENT',
      'expected provider scope differs from the saved manifest; rediscover with --expected-providers');
  }
  const confirmed = args.flags.has('--confirm') || args.flags.has('--yes');
  if (isDryRun(ctx, args) || !confirmed) {
    let existing = null;
    try {
      const repository = openRepository(ctx, args);
      existing = repository.getBatchImportRunForManifest(
        manifest.manifestId,
        manifest.workspaceId,
      );
      repository.close();
    } catch {
      // A preview can still describe the exact manifest before a catalog exists.
    }
    return preview('import-discovered', {
      warnings,
      manifest: publicDiscoveryManifest(manifest),
      receipt: previewDiscoveryImport(manifest, existing, new Date(), exclude),
      confirmationRequired: !isDryRun(ctx, args),
      wouldPersist: false,
      ...(carryPath ? { carryForward: redactSourceLocator(carryPath) } : {}),
    });
  }

  const waitMs = boundedInteger(args.values.get('--lock-wait-ms'), 5_000, 0, 300_000, '--lock-wait-ms');
  const lease = await acquireImportLease(
    databasePath(ctx, args),
    sha256(['discovered-import', manifest.manifestId, manifest.workspaceId].join('\0')),
    { waitMs },
  );
  let hostLease: Awaited<ReturnType<typeof acquireImportLease>> | undefined;
  try {
    const previous = carryPath ? new SessionRepository(carryPath, { readonly: true }) : undefined;
    let repository: SessionRepository | undefined;
    let hostRepository: SessionRepository | undefined;
    try {
      repository = openRepository(ctx, args);
      // Account-scoped providers (Grok Bot) import once into the host
      // catalog; the workspace catalog records a reference (#3232). The
      // host catalog is only opened when the manifest actually holds an
      // account-scoped source.
      const hostCatalogPath = defaultHostCatalogPath();
      if (manifestNeedsHostCatalog(manifest.sources)) {
        mkdirSync(dirname(hostCatalogPath), { recursive: true, mode: 0o700 });
        // The workspace lease does not cover the shared host catalog; serialize
        // host writers the same way the hourly refresh does.
        hostLease = await acquireImportLease(hostCatalogPath, `host-import-${process.pid}`, { waitMs });
        hostRepository = new SessionRepository(hostCatalogPath);
      }
      const interruptedRuns = repository.interruptRunningBatchImports();
      const receipt = await importDiscoveryManifest({
        manifest,
        repository,
        hostRepository,
        hostCatalogPath,
        carryForward: previous,
        limits,
        exclude,
        signal: ctx.signal,
        inactivityThresholdMs: inactivityThreshold(args.values.get('--inactivity-threshold')),
      });
      receipt.interruptedRuns = interruptedRuns;
      return ok('import-discovered', {
        warnings,
        manifestId: manifest.manifestId,
        receipt,
        resumable: receipt.run.status !== 'complete',
        catalog: {
          database: databasePath(ctx, args),
          workspaceId: manifest.workspaceId,
          hint: `Read these sessions from either directory with aiwg sessions list --workspace ${JSON.stringify(manifest.workspaceId)} --db ${JSON.stringify(databasePath(ctx, args))}`,
        },
      });
    } finally {
      repository?.close();
      hostRepository?.close();
      previous?.close();
    }
  } finally {
    await hostLease?.release();
    await lease.release();
  }
}

function providerDisposition(provider: SessionProviderId): Record<string, unknown> {
  if (provider === 'codex') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['discover', 'inspect', 'stream'],
      acquisitionModes: ['api', 'jsonl'],
      reasonCode: null,
      remediation: 'Authorize an App Server export or Codex sessions root, then import an explicit JSONL source.',
      evidence: {
        adapterVersion: CODEX_ADAPTER_VERSION,
        verifiedAt: '2026-07-27',
        documentation: 'https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md',
      },
    };
  }
  if (provider === 'claude') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['discover', 'inspect', 'stream'],
      acquisitionModes: ['jsonl', 'hook', 'manual-export'],
      reasonCode: null,
      remediation: 'Authorize a Claude projects or hook root and import a JSONL file, '
        + 'or import an explicitly selected Claude web/account conversations.json export.',
      evidence: {
        adapterVersion: CLAUDE_ADAPTER_VERSION,
        verifiedAt: '2026-09-15',
        documentation: 'https://code.claude.com/docs/en/sessions',
      },
    };
  }
  if (provider === 'copilot') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['inspect', 'stream'],
      acquisitionModes: ['manual-export'],
      reasonCode: null,
      remediation: 'Use Chat: Export Chat in VS Code, then import the explicitly selected JSON file.',
      evidence: {
        adapterVersion: COPILOT_ADAPTER_VERSION,
        verifiedAt: '2026-07-27',
        documentation: 'https://code.visualstudio.com/docs/chat/chat-sessions#_export-a-chat-session-as-a-json-file',
      },
    };
  }
  if (provider === 'cursor') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['discover', 'inspect', 'stream'],
      acquisitionModes: ['api', 'jsonl', 'manual-export'],
      reasonCode: null,
      remediation: 'Authorize a workspace agent-transcripts root, or import Cursor CLI/Cloud Agent exports explicitly.',
      evidence: {
        adapterVersion: CURSOR_ADAPTER_VERSION,
        verifiedAt: '2026-07-27',
        documentation: 'https://docs.cursor.com/en/cli/reference/output-format',
      },
    };
  }
  if (provider === 'factory') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['discover', 'inspect', 'stream'],
      acquisitionModes: ['jsonl', 'api'],
      reasonCode: null,
      remediation: 'Authorize a Factory projects root and import a Droid JSONL transcript; API and Exec require explicit negotiated transports.',
      evidence: {
        adapterVersion: FACTORY_ADAPTER_VERSION,
        verifiedAt: '2026-07-27',
        documentation: 'https://docs.factory.ai/reference/hooks-reference',
      },
    };
  }
  if (provider === 'hermes') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['discover', 'inspect', 'stream'],
      acquisitionModes: ['jsonl', 'api', 'sqlite-snapshot'],
      reasonCode: null,
      remediation: 'Pass --hermes-root with an explicitly authorized Hermes home for a read-only state.db backup snapshot; or use `hermes sessions export` and import the explicitly authorized JSONL file.',
      evidence: {
        adapterVersion: HERMES_ADAPTER_VERSION,
        verifiedAt: '2026-07-27',
        documentation: 'https://hermes-agent.nousresearch.com/docs/user-guide/sessions/',
      },
    };
  }
  if (provider === 'opencode') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['inspect', 'stream'],
      acquisitionModes: ['manual-export', 'api', 'jsonl'],
      reasonCode: null,
      remediation: 'Use `opencode export <sessionID>` or an explicitly authorized negotiated local API/SSE transport.',
      evidence: {
        adapterVersion: OPENCODE_ADAPTER_VERSION,
        verifiedAt: '2026-07-27',
        documentation: 'https://opencode.ai/docs/cli/',
      },
    };
  }
  if (provider === 'openclaw') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['inspect', 'stream'],
      acquisitionModes: ['api', 'sqlite-snapshot', 'jsonl'],
      reasonCode: null,
      remediation: 'Use an authorized read-only Gateway transport or a schema-16/event-v3 sqlite3.backup() projection.',
      evidence: {
        adapterVersion: OPENCLAW_ADAPTER_VERSION,
        verifiedAt: '2026-07-27',
        documentation: 'https://docs.openclaw.ai/reference/session-management-compaction',
      },
    };
  }
  if (provider === 'openhuman') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['inspect', 'stream'],
      acquisitionModes: ['jsonl'],
      reasonCode: null,
      remediation: 'Import an explicitly selected schema-1 session_raw JSONL file, optionally bundled with thread/turn enrichment.',
      evidence: {
        adapterVersion: OPENHUMAN_ADAPTER_VERSION,
        verifiedAt: '2026-07-27',
        documentation: 'https://github.com/tinyhumansai/openhuman/releases',
      },
    };
  }
  if (provider === 'omp') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['discover', 'inspect', 'stream'],
      acquisitionModes: ['jsonl'], reasonCode: null,
      remediation: 'Authorize the selected OMP profile sessions root or an explicit native JSONL file.',
      evidence: {
        adapterVersion: OMP_ADAPTER_VERSION,
        verifiedAt: '2026-09-04',
        documentation: 'https://github.com/can1357/oh-my-pi/blob/main/packages/coding-agent/src/session/session-entries.ts',
      },
    };
  }
  if (provider === 'deepseek-harness') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['discover', 'inspect', 'stream'], acquisitionModes: ['jsonl'],
      reasonCode: null,
      remediation: 'Authorize an explicit DeepSeek Harness raw JSONL sessions root. Compressed .zstd histories must be exported as raw JSONL first.',
      evidence: {
        adapterVersion: DEEPSEEK_HARNESS_ADAPTER_VERSION,
        verifiedAt: '2026-09-05',
        documentation: 'https://github.com/deepseek-ai/deepseek-harness/tree/main/packages/session/session-persistence-jsonl',
      },
    };
  }
  if (provider === 'pi') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['discover', 'inspect', 'stream'],
      acquisitionModes: ['jsonl'], reasonCode: null,
      remediation: 'Authorize PI_CODING_AGENT_SESSION_DIR, the default Pi sessions root, or an explicit v3 JSONL export.',
      evidence: {
        adapterVersion: PI_ADAPTER_VERSION,
        verifiedAt: '2026-09-04',
        documentation: 'https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/session-manager.ts',
      },
    };
  }
  if (provider === 'grokbot') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['discover', 'inspect', 'stream'],
      acquisitionModes: ['manual-export', 'jsonl'],
      reasonCode: null,
      remediation: 'Import an explicit AIWG session interchange export, or pass --grokbot-root with an '
        + 'explicitly authorized $XDG_CONFIG_HOME/Grok Bot/sand-client-persistence root (Linux only) for '
        + 'evidence-gated native discovery.',
      evidence: {
        adapterVersion: GROKBOT_ADAPTER_VERSION,
        verifiedAt: '2026-10-09',
        documentation: 'docs/providers/grokbot-sessions.md',
      },
    };
  }
  if (provider === 'grok-build') {
    const adapter = new GrokBuildSessionAdapter();
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: adapter.supportedOperations,
      acquisitionModes: adapter.acquisitionModes,
      ...grokBuildNativeAvailability(),
      evidence: {
        adapterVersion: GROK_BUILD_ADAPTER_VERSION,
        verifiedAt: '2026-09-21',
        documentation: 'https://docs.x.ai/build/features/sessions',
      },
    };
  }
  if (provider === 'muse') {
    return {
      provider, disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['discover', 'inspect', 'stream'],
      acquisitionModes: ['manual-export', 'jsonl'],
      reasonCode: null,
      remediation: 'Import an explicit `muse export` trajectory JSON, or pass `--muse-root` with an explicitly authorized $XDG_DATA_HOME/muse/sessions root for evidence-gated native discovery.',
      evidence: {
        adapterVersion: MUSE_ADAPTER_VERSION,
        verifiedAt: '2026-10-02',
        documentation: 'docs/providers/muse-sessions.md',
      },
    };
  }
  if (provider === 'warp') {
    return {
      provider, disposition: 'manual-only', operationalState: 'available',
      supportedOperations: ['inspect', 'stream'],
      acquisitionModes: ['manual-export'],
      reasonCode: 'LOSSY_MARKDOWN_ONLY',
      remediation: 'Run `/export-to-file` in Warp and import the explicitly selected Markdown file.',
      evidence: {
        adapterVersion: WARP_ADAPTER_VERSION,
        verifiedAt: '2026-07-27',
        documentation: 'https://docs.warp.dev/agent-platform/capabilities/slash-commands',
      },
    };
  }
  if (provider === 'devin-desktop') {
    return {
      provider,
      product: 'Devin Desktop',
      compatibilityAliases: ['windsurf'],
      aliasDeprecatedAfter: '2027-07-27',
      disposition: 'implemented', operationalState: 'available',
      supportedOperations: ['inspect', 'stream'],
      acquisitionModes: ['hook', 'jsonl'],
      reasonCode: null,
      remediation: 'Enable Devin Desktop post_cascade_response_with_transcript, then explicitly select its JSONL output.',
      evidence: {
        adapterVersion: DEVIN_DESKTOP_ADAPTER_VERSION,
        verifiedAt: '2026-07-27',
        documentation: 'https://docs.devin.ai/desktop/cascade/hooks',
      },
    };
  }
  if (provider === 'generic') {
    return {
      provider, disposition: 'manual-only', operationalState: 'available',
      supportedOperations: ['inspect', 'stream'], acquisitionModes: ['manual-export'],
      reasonCode: 'MANUAL_SOURCE_SELECTION_REQUIRED',
      remediation: 'Pass a declared interchange file to `aiwg sessions import`.',
      evidence: { adapterVersion: GENERIC_ADAPTER_VERSION, verifiedAt: '2026-07-26' },
    };
  }
  return {
    provider, disposition: 'unsupported', operationalState: 'unavailable',
    supportedOperations: [], acquisitionModes: [],
    reasonCode: 'ADAPTER_NOT_IMPLEMENTED',
    remediation: 'Use the generic interchange until the provider adapter milestone is delivered.',
    evidence: { adapterVersion: null, verifiedAt: '2026-07-26' },
  };
}

function claudeLocatorClass(input: string): string {
  if (input.endsWith('.hooks.jsonl') || input.endsWith('.hook.jsonl')) return 'claude-hook-jsonl';
  if (input.endsWith('.json')) return 'claude-web-export-json';
  return 'claude-transcript-jsonl';
}

function claudeProviderProfile(locatorClass: string): string {
  if (locatorClass === 'claude-web-export-json') return 'web-account-export-conversations-json';
  return 'documented-local-jsonl';
}

function cursorLocatorClass(input: string): string {
  if (input.endsWith('.md') || input.endsWith('.markdown')) return 'cursor-editor-markdown';
  if (input.endsWith('.cloud.jsonl')) return 'cursor-cloud-events-jsonl';
  if (input.split(/[\\/]+/).includes('agent-transcripts')) return 'cursor-agent-transcript-jsonl';
  return 'cursor-cli-stream-json';
}

function cursorProviderProfile(locatorClass: string): string {
  if (locatorClass === 'cursor-editor-markdown') return 'editor-markdown-lossy';
  if (locatorClass === 'cursor-cloud-events-jsonl') return 'cloud-agents-api-v1';
  if (locatorClass === 'cursor-agent-transcript-jsonl') return 'agent-transcript-jsonl';
  return 'cli-stream-json';
}

function openRepository(ctx: HandlerContext, args: ParsedArgs): SessionRepository {
  const path = databasePath(ctx, args);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    return new SessionRepository(path);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/SQLITE_BUSY|database is locked/i.test(message)) {
      throw new CliError(
        'IMPORT_LOCKED',
        'the session catalog is busy; retry after the active writer finishes',
        EXIT.locked,
        { owner: null, waitedMs: 0 },
      );
    }
    throw new CliError(
      'CATALOG_UNAVAILABLE',
      message,
      EXIT.storage,
    );
  }
}

function databasePath(ctx: HandlerContext, args: ParsedArgs): string {
  if (args.values.has('--db')) return resolve(ctx.cwd, args.values.get('--db')!);
  return resolve(projectRootCandidate(ctx.cwd) ?? normalizeWorkspaceId(ctx.cwd, '.'), '.aiwg/sessions/catalog.sqlite');
}

function catalogScope(
  ctx: HandlerContext, args: ParsedArgs, repository: SessionRepository, workspaceId: string,
) {
  const workspaces = repository.listWorkspaceSessionCounts();
  const otherWorkspaces = workspaces.filter((workspace) => workspace.workspaceId !== workspaceId);
  const database = databasePath(ctx, args);
  return {
    database,
    workspaceId,
    total: workspaces.reduce((total, workspace) => total + workspace.count, 0),
    otherWorkspaces,
    hint: otherWorkspaces.length
      ? `Other workspaces in this catalog: ${otherWorkspaces.map((workspace) => `${JSON.stringify(workspace.workspaceId)} (${workspace.count} sessions)`).join(', ')}. Select one with --workspace <path-or-id>; from another directory also pass --db ${JSON.stringify(database)}.`
      : null,
  };
}

/**
 * Host-catalog read-through for account-scoped sessions (#3232). The
 * workspace catalog holds references instead of copies; each reference
 * records its host catalog path. Every referenced catalog opens read-only
 * and closes before returning. Unreadable catalogs contribute nothing, so
 * local rows still list when the host catalog is missing.
 */
function eachReferencedHostCatalog<T>(
  repository: SessionRepository,
  provider: string | undefined,
  read: (host: SessionRepository, references: HostSessionReference[]) => T,
): Array<{ references: HostSessionReference[]; value: T }> {
  const references = repository.listHostSessionReferences()
    .filter((reference) => !provider || reference.provider === provider);
  if (references.length === 0) return [];
  const byCatalog = new Map<string, HostSessionReference[]>();
  for (const reference of references) {
    const group = byCatalog.get(reference.hostCatalog);
    if (group) group.push(reference);
    else byCatalog.set(reference.hostCatalog, [reference]);
  }
  const reads: Array<{ references: HostSessionReference[]; value: T }> = [];
  for (const [catalogPath, group] of byCatalog) {
    let host: SessionRepository | undefined;
    try {
      host = new SessionRepository(catalogPath, { readonly: true });
    } catch {
      continue;
    }
    try {
      reads.push({ references: group, value: read(host, group) });
    } finally {
      host.close();
    }
  }
  return reads;
}

function readHostReferencedSessions(
  repository: SessionRepository,
  filters: { provider?: SessionProviderId; tag?: string },
): { references: HostSessionReference[]; resolvedReferences: HostSessionReference[]; sessions: Session[] } {
  const reads = eachReferencedHostCatalog(repository, filters.provider, (host, group) => {
    const page = host.listSessions({
      provider: filters.provider,
      workspaceId: HOST_CATALOG_WORKSPACE_ID,
      limit: group.length,
    });
    const sessions = resolveHostReferences(group, page.items)
      .filter((session) => !filters.tag || host.listTags(session.sessionId).includes(filters.tag));
    const resolvedSourceIds = new Set(sessions.map((session) => session.sourceId));
    return {
      sessions,
      resolvedReferences: group.filter((reference) => resolvedSourceIds.has(reference.sourceId)),
    };
  });
  return {
    references: reads.flatMap((read) => read.references),
    resolvedReferences: reads.flatMap((read) => read.value.resolvedReferences),
    sessions: reads.flatMap((read) => read.value.sessions),
  };
}

function searchHostReferencedSessions(
  repository: SessionRepository,
  searchOptions: Omit<SessionSearchOptions, 'workspaceId'>,
  provider: SessionProviderId | undefined,
): { hits: SessionSearchHit[]; hostIdentities: SessionIdentityRow[] } {
  const reads = eachReferencedHostCatalog(repository, provider, (host) => {
    const result = host.search({
      ...searchOptions,
      workspaceId: HOST_CATALOG_WORKSPACE_ID,
      cursor: undefined,
    });
    return {
      hits: result.items,
      hostIdentities: host.listSessionIdentities(HOST_CATALOG_WORKSPACE_ID),
    };
  });
  return {
    hits: reads.flatMap((read) => read.value.hits),
    hostIdentities: reads.flatMap((read) => read.value.hostIdentities),
  };
}

function readHostReferencedAnalyticsFacts(
  repository: SessionRepository,
  query: SessionAnalyticsQuery,
): { facts: SessionAnalyticsFact[]; hostIdentities: SessionIdentityRow[] } {
  // query.sessionId is a workspace-local internal id; host rows carry host
  // stable ids, so resolve it to a provider + native session key first.
  let sessionKey: string | null = null;
  if (query.sessionId) {
    const session = repository.getSession(query.sessionId, query.workspaceId);
    if (!session) return { facts: [], hostIdentities: [] };
    sessionKey = `${session.provider} ${session.nativeSessionId}`;
  }
  const reads = eachReferencedHostCatalog(repository, query.provider, (host, group) => {
    const wanted = new Set(group.map((reference) => `${reference.provider} ${reference.nativeSessionId}`));
    const identities = host.listSessionIdentities(HOST_CATALOG_WORKSPACE_ID);
    const hostSessionIds = new Set(
      identities
        .filter((identity) => wanted.has(`${identity.provider} ${identity.nativeSessionId}`))
        .map((identity) => identity.sessionId),
    );
    const { sessionId: _localSessionId, ...hostQuery } = query;
    const facts = host.listAnalyticsFacts({ ...hostQuery, workspaceId: HOST_CATALOG_WORKSPACE_ID })
      .filter((fact) => hostSessionIds.has(fact.sessionId)
        && (!sessionKey || `${fact.provider} ${hostSessionKey(fact.sessionId, identities)}` === sessionKey));
    return { facts, identities };
  });
  return {
    facts: reads.flatMap((read) => read.value.facts),
    hostIdentities: reads.flatMap((read) => read.value.identities),
  };
}

function hostSessionKey(sessionId: string, identities: readonly SessionIdentityRow[]): string | null {
  return identities.find((identity) => identity.sessionId === sessionId)?.nativeSessionId ?? null;
}

/**
 * Workspace analytics facts with host references resolved. Returns null
 * when the workspace holds no references so callers keep the exact
 * single-catalog query path (SQL limit/filter semantics unchanged).
 */
function readWorkspaceAnalyticsFacts(
  repository: SessionRepository,
  query: SessionAnalyticsQuery,
): SessionAnalyticsFact[] | null {
  const references = repository.listHostSessionReferences()
    .filter((reference) => !query.provider || reference.provider === query.provider);
  if (references.length === 0) return null;
  const hostRead = readHostReferencedAnalyticsFacts(repository, query);
  if (hostRead.facts.length === 0) return null;
  return mergeCrossCatalogRows(
    repository.listAnalyticsFacts(query),
    hostRead.facts,
    indexIdentitiesBySessionId(repository.listSessionIdentities(query.workspaceId)),
    indexIdentitiesBySessionId(hostRead.hostIdentities),
    (fact) => `${fact.provider} ${fact.factId}`,
  );
}

async function configuredImportLimits(ctx: HandlerContext, args: ParsedArgs, workspace?: string) {
  const selectedWorkspace = workspace ?? (args.values.has('--workspace')
    ? resolve(ctx.cwd, args.values.get('--workspace')!) : ctx.cwd);
  try {
    const config = await readAiwgConfig(selectedWorkspace);
    return resolveImportLimits(config?.sessions?.import, {
      maxRecordBytes: args.values.get('--max-record-bytes'),
      maxSourceBytes: args.values.get('--max-source-bytes'),
    });
  } catch (error) {
    throw new CliError('INVALID_ARGUMENT', error instanceof Error ? error.message : String(error), EXIT.usage);
  }
}

function parseArgs(argv: string[]): ParsedArgs {
  const flags = new Set<string>();
  const values = new Map<string, string>();
  const codexRoots: string[] = [];
  const claudeProjectDirs: string[] = [];
  const exclude: string[] = [];
  const positionals: string[] = [];
  const valueFlags = new Set([
    '--db', '--provider', '--workspace', '--tag', '--limit', '--cursor', '--source-id', '--from-dir',
    '--date-from', '--date-to', '--participant', '--model', '--role', '--tool',
    '--entity', '--sensitivity', '--extraction-state', '--page-size', '--max-documents',
    '--state', '--reviewer', '--reason', '--policy-version', '--min-confidence',
    '--consumer', '--actor-class', '--reason-code', '--dependent-action', '--basis',
    '--claude-environment', '--claude-project-dir', '--carry-forward', '--manifest', '--provider-home', '--codex-root', '--omp-root', '--muse-root', '--dsh-root', '--grokbot-root', '--grok-root', '--grok-active-sessions', '--hermes-root', '--lock-wait-ms', '--min-coverage', '--gap',
    '--inactivity-threshold', '--expected-providers', '--exclude', '--max-record-bytes', '--max-source-bytes',
    '--control-events',
    '--session', '--status', '--actor', '--group-by',
    '--out', '--plan', '--input', '--shard-name', '--max-attachment-bytes', '--format', '--grok-bin',
  ]);
  let command: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (valueFlags.has(arg)) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new CliError('MISSING_OPTION_VALUE', `missing value for ${arg}`, EXIT.usage);
      }
      values.set(arg, value);
      if (arg === '--claude-project-dir') claudeProjectDirs.push(value);
      if (arg === '--codex-root') codexRoots.push(value);
      if (arg === '--exclude') exclude.push(value);
      index += 1;
    } else if (arg.startsWith('-')) {
      flags.add(arg);
    } else if (!command) {
      command = arg;
    } else {
      positionals.push(arg);
    }
  }
  return { command, positionals, flags, values, codexRoots, claudeProjectDirs, exclude };
}

function requestedProviders(args: ParsedArgs): string[] | undefined {
  const value = args.values.get('--expected-providers');
  return value === undefined ? undefined : expectedSessionProviders(value.split(','));
}

function requiredPositional(args: ParsedArgs, index: number, name: string): string {
  const value = args.positionals[index];
  if (!value) throw new CliError('MISSING_ARGUMENT', `missing required ${name}`, EXIT.usage);
  return value;
}

function requiredValue(args: ParsedArgs, flag: string): string {
  const value = args.values.get(flag);
  if (!value) throw new CliError('MISSING_ARGUMENT', `missing required ${flag}`, EXIT.usage);
  return value;
}

function authorizationContext(
  ctx: HandlerContext,
  args: ParsedArgs,
  operation: string,
): SessionAuthorizationContext {
  return {
    actorId: 'local-catalog-owner',
    workspaceId: normalizeWorkspaceId(ctx.cwd, requiredValue(args, '--workspace')),
    operation,
    catalogScope: 'workspace',
    mode: 'local-owner',
  };
}

function readAuthorizationContext(
  ctx: HandlerContext,
  args: ParsedArgs,
  operation: string,
  repository: SessionRepository,
): SessionAuthorizationContext {
  const explicit = args.values.get('--workspace');
  if (explicit) {
    return {
      actorId: 'local-catalog-owner',
      workspaceId: normalizeWorkspaceId(ctx.cwd, explicit),
      operation,
      catalogScope: 'workspace',
      mode: 'local-owner',
    };
  }
  const project = projectRootCandidate(ctx.cwd);
  if (project) {
    return {
      actorId: 'local-catalog-owner',
      workspaceId: project,
      operation,
      catalogScope: 'workspace',
      mode: 'local-owner',
    };
  }
  const candidates = repository.listWorkspaceIds();
  const current = normalizeWorkspaceId(ctx.cwd, '.');
  if (candidates.includes(current) || candidates.length === 0) {
    return {
      actorId: 'local-catalog-owner',
      workspaceId: current,
      operation,
      catalogScope: 'workspace',
      mode: 'local-owner',
    };
  }
  if (candidates.length === 1) {
    return {
      actorId: 'local-catalog-owner',
      workspaceId: candidates[0],
      operation,
      catalogScope: 'workspace',
      mode: 'local-owner',
    };
  }
  throw new CliError(
    'WORKSPACE_AMBIGUOUS',
    'current workspace cannot be inferred safely; pass --workspace explicitly',
    EXIT.usage,
    {
      candidates,
      example: `aiwg sessions ${operation} --workspace ${JSON.stringify(candidates[0])}`,
    },
  );
}

function projectRootCandidate(start: string): string | null {
  let current: string;
  try {
    const resolved = realpathSync(resolve(start));
    current = statSync(resolved).isDirectory() ? resolved : dirname(resolved);
  } catch {
    current = resolve(start);
  }
  while (true) {
    if (existsSync(resolve(current, '.aiwg', 'aiwg.config'))) return current;
    // A repository root is the project boundary. Do not let an unrelated
    // ancestor workspace configuration capture session catalog reads.
    if (existsSync(resolve(current, '.git'))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function normalizeWorkspaceId(cwd: string, value: string): string {
  const pathLike = isAbsolute(value)
    || value === '.'
    || value === '..'
    || value.startsWith('./')
    || value.startsWith('../');
  if (!pathLike) return value;
  const candidate = resolve(cwd, value);
  try {
    return realpathSync(candidate);
  } catch {
    return candidate;
  }
}

function boundedInteger(
  value: string | undefined, fallback: number, min: number, max: number, name: string,
): number {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value)) throw new CliError('INVALID_ARGUMENT', `${name} must be an integer`, EXIT.usage);
  const parsed = Number(value);
  if (parsed < min || parsed > max) {
    throw new CliError('INVALID_ARGUMENT', `${name} must be between ${min} and ${max}`, EXIT.usage);
  }
  return parsed;
}

function boundedNumber(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new CliError('INVALID_ARGUMENT', `${name} must be between ${min} and ${max}`, EXIT.usage);
  }
  return parsed;
}

function timelineGap(value: string | undefined): number {
  try {
    return parseTimelineGap(value);
  } catch (error) {
    throw new CliError(
      'INVALID_ARGUMENT',
      error instanceof Error ? error.message : 'invalid timeline gap',
      EXIT.usage,
    );
  }
}

function inactivityThreshold(value: string | undefined): number {
  try {
    return parseTimelineGap(value ?? '24h');
  } catch (error) {
    throw new CliError(
      'INVALID_ARGUMENT',
      error instanceof Error ? error.message : 'invalid inactivity threshold',
      EXIT.usage,
    );
  }
}

function controlEventMode(
  value: string | undefined,
): 'exclude' | 'include' | 'only' {
  if (value === undefined) return 'exclude';
  if (value === 'exclude' || value === 'include' || value === 'only') return value;
  throw new CliError(
    'INVALID_ARGUMENT',
    '--control-events must be exclude, include, or only',
    EXIT.usage,
  );
}

type CandidateState = 'pending' | 'accepted' | 'rejected' | 'deferred' | 'promoted' | 'superseded';

function candidateState(value: string | undefined): CandidateState | undefined {
  if (value === undefined) return undefined;
  const states = new Set<CandidateState>([
    'pending', 'accepted', 'rejected', 'deferred', 'promoted', 'superseded',
  ]);
  if (!states.has(value as CandidateState)) {
    throw new CliError('INVALID_ARGUMENT', `invalid candidate state: ${value}`, EXIT.usage);
  }
  return value as CandidateState;
}

function dependentAction(
  value: string,
): 'revoke' | 'supersede' | 'retain' | 'origin_unavailable' | 'delete' | 'abort' {
  const actions = new Set([
    'revoke', 'supersede', 'retain', 'origin_unavailable', 'delete', 'abort',
  ]);
  if (!actions.has(value)) {
    throw new CliError('INVALID_ARGUMENT', `invalid dependent action: ${value}`, EXIT.usage);
  }
  return value as 'revoke' | 'supersede' | 'retain'
    | 'origin_unavailable' | 'delete' | 'abort';
}

async function resolvedAnalyticsQuery(
  ctx: HandlerContext, args: ParsedArgs, repository: SessionRepository, workspaceId: string,
): Promise<SessionAnalyticsQuery> {
  const query = analyticsQuery(args, workspaceId);
  if (query.sessionId) query.sessionId = (await resolveSessionReference(repository, query.sessionId,
    sessionReferenceOptions(ctx, args, workspaceId))).session.sessionId;
  return query;
}

function analyticsQuery(args: ParsedArgs, workspaceId: string): SessionAnalyticsQuery {
  const providerInput = args.values.get('--provider');
  const statusInput = args.values.get('--status');
  return {
    workspaceId,
    provider: providerInput ? assertSessionProviderId(providerInput) : undefined,
    sessionId: args.values.get('--session'),
    dateFrom: args.values.get('--date-from'),
    dateTo: args.values.get('--date-to'),
    tool: args.values.get('--tool'),
    status: statusInput ? analyticsStatus(statusInput) : undefined,
    actor: args.values.get('--actor') ?? args.values.get('--participant'),
    tag: args.values.get('--tag'),
    sensitivity: args.values.get('--sensitivity'),
    extractionState: args.values.get('--extraction-state'),
    limit: boundedInteger(args.values.get('--limit'), 500, 1, 5_000, '--limit'),
  };
}

function analyticsStatus(value: string): SessionAnalyticsStatus {
  const allowed = new Set<SessionAnalyticsStatus>([
    'requested', 'running', 'succeeded', 'failed', 'granted', 'denied',
    'timed-out', 'unsupported', 'provider-unknown', 'observed',
  ]);
  if (!allowed.has(value as SessionAnalyticsStatus)) {
    throw new CliError('INVALID_ARGUMENT', `invalid analytics status: ${value}`, EXIT.usage);
  }
  return value as SessionAnalyticsStatus;
}

function analyticsCategories(view: string): SessionAnalyticsCategory[] {
  if (view === 'tool-calls') return ['tool-call', 'tool-result'];
  if (view === 'escalations') return ['escalation'];
  if (view === 'hitl') return ['hitl'];
  throw new CliError('INVALID_ARGUMENT', `unknown analytics view: ${view}`, EXIT.usage);
}

function analyticsGrouping(
  items: SessionAnalyticsFact[],
  groupBy: string | undefined,
): Record<string, number> | null {
  if (!groupBy) return null;
  if (!['tool', 'session', 'provider'].includes(groupBy)) {
    throw new CliError('INVALID_ARGUMENT', `invalid --group-by value: ${groupBy}`, EXIT.usage);
  }
  const counts: Record<string, number> = {};
  for (const item of items) {
    const value = groupBy === 'tool'
      ? item.toolName
      : groupBy === 'session'
        ? item.sessionId
        : item.provider;
    const key = typeof value === 'string' && value ? value : '<unknown>';
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)),
  );
}

function forensicOutput(
  view: string,
  items: SessionAnalyticsFact[],
  args: ParsedArgs,
): Record<string, unknown> {
  const output: Record<string, unknown> = {
    analyticsVersion: '1.0.0',
    view,
    items,
    count: items.length,
    authorization: {
      explicit: true,
      providerLogsModified: false,
      historicalContentExecuted: false,
    },
  };
  if (args.flags.has('--markdown')) {
    output.markdown = [
      `# Session Forensics ${view}`,
      '',
      `Facts: ${items.length}`,
      '',
      '| Time | Provider | Session | Category | Status | Evidence |',
      '|---|---|---|---|---|---|',
      ...items.map((item) => {
        const citation = item.sourceCitation as Record<string, unknown> | undefined;
        return [
          item.occurredAt ?? '<unknown>',
          item.provider ?? '<unknown>',
          item.sessionId ?? '<unknown>',
          item.category ?? '<unknown>',
          item.status ?? '<unknown>',
          citation?.eventId ?? item.eventId ?? '<unknown>',
        ].map((value) => String(value).replaceAll('|', '\\|')).join(' | ');
      }).map((row) => `| ${row} |`),
    ].join('\n');
  }
  return output;
}

function isDryRun(ctx: HandlerContext, args: ParsedArgs): boolean {
  return Boolean(ctx.dryRun || args.flags.has('--dry-run'));
}

function ok(command: string, data: unknown): { envelope: Envelope; exitCode: number } {
  return { envelope: envelope(`sessions.${command}`, 'ok', data, null), exitCode: EXIT.ok };
}

function preview(command: string, data: unknown): { envelope: Envelope; exitCode: number } {
  return { envelope: envelope(`sessions.${command}`, 'preview', data, null), exitCode: EXIT.ok };
}

function envelope(
  command: string, status: Envelope['status'], data: unknown, error: Envelope['error'],
): Envelope {
  return { contractVersion: JSON_CONTRACT_VERSION, command, status, data, error };
}

async function emit(value: Envelope): Promise<void> {
  console.log(JSON.stringify(value, null, 2));
  // The launcher and router may force exit after the handler returns. A write
  // callback waits for the JSON already queued on stdout, including on pipes.
  await new Promise<void>((resolve, reject) => {
    process.stdout.write('', (error) => error ? reject(error) : resolve());
  });
}

function printHuman(value: Envelope): void {
  if (value.status === 'preview') console.log('Preview (no changes applied)');
  if (value.command === 'sessions.forensics' && value.data
    && typeof value.data === 'object' && 'markdown' in value.data
    && typeof value.data.markdown === 'string') {
    console.log(value.data.markdown);
    return;
  }
  if (value.command === 'sessions.timeline' && value.data
    && typeof value.data === 'object' && 'items' in value.data) {
    const data = value.data as {
      items: Array<Record<string, unknown>>;
      coverage?: { status?: string; catalogScope?: { hint?: string | null } };
    };
    for (const item of data.items) {
      console.log([
        item.startAt ?? '<unknown-time>',
        item.endAt ?? '<unknown-time>',
        item.provider,
        item.sessionId,
        `segment=${item.segmentIndex}`,
        `events=${item.eventCount}`,
        `boundary=${item.boundaryBasis}`,
        `confidence=${item.confidence}`,
      ].join(' '));
    }
    console.log(`Coverage: ${data.coverage?.status ?? 'unknown'}`);
    if (data.coverage?.catalogScope?.hint) console.log(data.coverage.catalogScope.hint);
    return;
  }
  console.log(JSON.stringify(value.data, null, 2));
}

class CliError extends SessionReferenceError {}

function normalizeError(error: unknown): {
  error: { code: string; message: string; details?: unknown };
  exitCode: number;
} {
  if (error instanceof SessionReferenceError) {
    return {
      error: { code: error.code, message: error.message, details: error.details },
      exitCode: error.exitCode,
    };
  }
  if (error instanceof SessionContractError) {
    const exitCode = error.code === 'UNSUPPORTED_OPERATION' ? EXIT.unsupported : EXIT.contract;
    return { error: { code: error.code, message: error.message, ...(error.detail ? { details: error.detail } : {}) }, exitCode };
  }
  if (error instanceof ImportLeaseContentionError) {
    return {
      error: {
        code: error.code,
        message: error.message,
        details: {
          owner: error.owner,
          waitedMs: error.waitMs,
        },
      },
      exitCode: EXIT.locked,
    };
  }
  return {
    error: { code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : String(error) },
    exitCode: EXIT.storage,
  };
}
