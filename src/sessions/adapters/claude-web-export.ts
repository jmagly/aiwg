import { z } from 'zod';
import { number } from '../../schema/zod-validation.mjs';
import { schemaRejectionDetail, schemaIssueDetail, SessionContractError, type ProviderRecord, type SelectedSource } from '../contracts.js';
import { readBoundedJson, type ReaderLimits } from '../readers.js';

/** AIWG's supported layout version; exports have no in-band schema version. */
export const CLAUDE_WEB_EXPORT_SCHEMA_VERSION = '1.0.0';

/**
 * Claude.ai web/account data export (`conversations.json`): a JSON array of
 * conversations, each carrying its own `chat_messages`. This is a distinct
 * source format from local JSONL transcripts/hooks -- renaming the file does
 * not make it one (#2565). Unrecognized fields are captured via unknownFields
 * rather than dropped, and content the export marks as an attachment/file is
 * recorded as a reference (bytes are not embedded in this export format).
 */
const ClaudeWebExportAttachmentSchema = z.looseObject({
  file_name: z.string().optional(),
  file_type: z.string().optional(),
  file_size: number().optional(),
  extracted_content: z.string().optional(),
});

const ClaudeWebExportContentBlockSchema = z.looseObject({
  type: z.string().optional(),
  text: z.string().optional(),
});

const ClaudeWebExportMessageSchema = z.looseObject({
  uuid: z.string().min(1),
  text: z.string().optional(),
  sender: z.enum(['human', 'assistant']),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
  content: z.array(ClaudeWebExportContentBlockSchema).optional(),
  attachments: z.array(ClaudeWebExportAttachmentSchema).optional(),
  files: z.array(ClaudeWebExportAttachmentSchema).optional(),
});

const ClaudeWebExportConversationSchema = z.looseObject({
  uuid: z.string().min(1),
  name: z.string().optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
  account: z.looseObject({ uuid: z.string().optional() }).optional(),
  chat_messages: z.array(ClaudeWebExportMessageSchema),
});

const ClaudeWebExportSchema = z.array(ClaudeWebExportConversationSchema);

type ClaudeWebExportMessage = z.infer<typeof ClaudeWebExportMessageSchema>;
type ClaudeWebExportConversation = z.infer<typeof ClaudeWebExportConversationSchema>;

export async function readClaudeWebExport(source: SelectedSource, limits?: Partial<ReaderLimits>): Promise<{
  records: ProviderRecord[];
  schemaVersion: string;
  consistency: 'provisional' | 'complete';
}> {
  const { value } = await readBoundedJson(
    { selectedPath: source.locator, allowedRoots: source.authorizedScope.allowedRoots },
    limits,
  );
  const parsed = ClaudeWebExportSchema.safeParse(value);
  if (!parsed.success) {
    throw new SessionContractError(
      'MALFORMED_SOURCE',
      'Claude web/account export is not a recognized conversations.json layout',
      schemaRejectionDetail(parsed.error),
    );
  }
  if (parsed.data.length === 0) {
    throw new SessionContractError('MALFORMED_SOURCE', 'Claude web/account export is empty', schemaIssueDetail('<root>'));
  }
  return {
    records: normalizeWebExport(parsed.data),
    schemaVersion: CLAUDE_WEB_EXPORT_SCHEMA_VERSION,
    // The export is a completed snapshot at request time, not a live tail.
    consistency: 'complete',
  };
}

function normalizeWebExport(conversations: ClaudeWebExportConversation[]): ProviderRecord[] {
  const output: ProviderRecord[] = [];
  const seenConversationIds = new Set<string>();
  for (const conversation of conversations) {
    if (seenConversationIds.has(conversation.uuid)) {
      throw new SessionContractError(
        'DUPLICATE_NATIVE_ID',
        `Claude web export declares the same conversation uuid twice: ${conversation.uuid}`,
      );
    }
    seenConversationIds.add(conversation.uuid);
    const seenMessageIds = new Set<string>();
    for (const [index, message] of conversation.chat_messages.entries()) {
      if (seenMessageIds.has(message.uuid)) {
        throw new SessionContractError(
          'DUPLICATE_NATIVE_ID',
          `Claude web export conversation ${conversation.uuid} declares the same message uuid twice: ${message.uuid}`,
        );
      }
      seenMessageIds.add(message.uuid);
      output.push(webExportProviderRecord(conversation, message, index));
    }
  }
  return output;
}

function webExportProviderRecord(
  conversation: ClaudeWebExportConversation,
  message: ClaudeWebExportMessage,
  sequence: number,
): ProviderRecord {
  const text = message.text && message.text.length > 0
    ? message.text
    : (message.content ?? []).map((block) => block.text ?? '').filter(Boolean).join('\n');
  const attachments = [...(message.attachments ?? []), ...(message.files ?? [])];
  return {
    nativeSessionId: conversation.uuid,
    nativeEventId: message.uuid,
    sequence,
    kind: 'message',
    role: message.sender,
    participant: message.sender,
    occurredAt: message.created_at,
    text,
    rawReference: { locatorClass: 'claude-web-export-json', sequence },
    extensions: {
      conversationName: conversation.name,
      conversationCreatedAt: conversation.created_at,
      conversationUpdatedAt: conversation.updated_at,
      provenance: { acquisition: 'claude-web-export-json', schema: CLAUDE_WEB_EXPORT_SCHEMA_VERSION },
      // Web/account exports reference attachments/files by metadata only; the
      // export format does not embed original bytes, so this is a coverage
      // note (#2565 acceptance criteria), not a loss AIWG introduced.
      ...(attachments.length > 0 ? {
        attachmentReferences: attachments.map((attachment) => ({
          fileName: attachment.file_name,
          fileType: attachment.file_type,
          fileSize: attachment.file_size,
          extractedContentAvailable: typeof attachment.extracted_content === 'string',
        })),
        metadataLoss: ['attachment bytes unavailable in web/account export format'],
      } : {}),
      unknownFields: unknownFields(
        message as unknown as Record<string, unknown>,
        WEB_EXPORT_MESSAGE_KEYS,
      ),
    },
  };
}

const WEB_EXPORT_MESSAGE_KEYS = new Set([
  'uuid', 'text', 'sender', 'created_at', 'updated_at', 'content', 'attachments', 'files',
]);

function unknownFields(value: Record<string, unknown>, known: Set<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !known.has(key)));
}
