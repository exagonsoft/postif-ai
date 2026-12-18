import { z } from "zod";
import { db } from "@/db";
import { auditLogs, workspaces } from "@/db/schema";
import {
  conversationContacts, conversationEvents, conversationMessages, conversationRecords,
  type ConversationContact, type ConversationRecord,
} from "@/db/conversations-schema";
import { assertConversationsEnabled } from "@/lib/entitlements";
import { encryptSecret, decryptSecret } from "@/lib/crypto";
import { normalizeContactEmail } from "@/lib/conversations";
import { WorkflowError } from "@/lib/post-policy";

const inboundSchema = z.object({
  channel: z.enum(["whatsapp", "instagram", "messenger"]),
  businessAccountId: z.string().min(1).max(200),
  externalContactId: z.string().min(1).max(300),
  externalMessageId: z.string().min(1).max(300),
  displayName: z.string().max(200).default(""),
  email: z.string().email().max(254).optional(),
  text: z.string().max(10000),
  receivedAt: z.coerce.date(),
}).strict();
export type NormalizedInboundMessage = z.infer<typeof inboundSchema>;

export async function enqueueNormalizedInboundMessage(workspaceId: number, raw: unknown) {
  const event = inboundSchema.parse(raw);
  const dedupeKey = `${workspaceId}:provider:${event.channel}:${event.businessAccountId}:${event.externalMessageId}`;
  return db.transaction(async tx => {
    const [workspace] = await tx.find(workspaces, { id: workspaceId }, { lock: true });
    if (!workspace) throw new WorkflowError("Workspace no longer exists.", 404);
    await assertConversationsEnabled(workspaceId, tx);
    const [existing] = await tx.find(conversationEvents, { dedupeKey }, { lock: true });
    if (existing) return { event: existing, duplicate: true };
    const [saved] = await tx.insert(conversationEvents, {
      workspaceId, dedupeKey, source: "provider", eventType: "inbound_message",
      payload: encryptSecret(JSON.stringify(event)), status: "queued", attempts: 0,
      availableAt: new Date(), claimedAt: null, createdAt: new Date(),
    });
    return { event: saved, duplicate: false };
  });
}

function contactName(displayName: string) {
  const [firstName = "", ...rest] = displayName.trim().split(/\s+/).filter(Boolean);
  return { firstName, lastName: rest.join(" ") };
}

async function materializeInbound(workspaceId: number, dedupeKey: string, event: NormalizedInboundMessage) {
  return db.transaction(async tx => {
    const [workspace] = await tx.find(workspaces, { id: workspaceId }, { lock: true });
    if (!workspace) throw new WorkflowError("Workspace no longer exists.", 404);
    const entitlement = await assertConversationsEnabled(workspaceId, tx);
    const idempotencyKey = `inbound:${dedupeKey}`;
    const [existingMessage] = await tx.find(conversationMessages, { idempotencyKey });
    if (existingMessage) return { duplicate: true };
    const contacts = await tx.find(conversationContacts, { workspaceId, mergedIntoContactId: null });
    let contact = contacts.find(candidate => candidate.externalIdentities.some(identity =>
      identity.channel === event.channel && identity.businessAccountId === event.businessAccountId && identity.externalId === event.externalContactId,
    ));
    if (!contact) {
      if (contacts.length >= entitlement.limits.contacts) throw new WorkflowError("Contact limit reached.", 403);
      const { firstName, lastName } = contactName(event.displayName);
      const [created] = await tx.insert(conversationContacts, {
        workspaceId, brandId: null, firstName, lastName, email: normalizeContactEmail(event.email), phone: null,
        externalIdentities: [{ channel: event.channel, businessAccountId: event.businessAccountId, externalId: event.externalContactId }],
        source: `provider:${event.channel}`,
      });
      contact = created;
    } else if (!contact.externalIdentities.some(identity =>
      identity.channel === event.channel && identity.businessAccountId === event.businessAccountId && identity.externalId === event.externalContactId,
    )) {
      const updatedIdentities = [...contact.externalIdentities, {
        channel: event.channel, businessAccountId: event.businessAccountId, externalId: event.externalContactId,
      }];
      const [updated] = await tx.update(conversationContacts, { id: contact.id, workspaceId }, { externalIdentities: updatedIdentities, updatedAt: new Date() });
      contact = updated;
    }
    let conversation = await findOpenConversation(tx, workspaceId, contact.id, event);
    if (!conversation) {
      const [created] = await tx.insert(conversationRecords, {
        workspaceId, brandId: null, contactId: contact.id, channel: event.channel,
        businessAccountId: event.businessAccountId, status: "open", automationState: "disabled",
        lastActivityAt: event.receivedAt, unreadCount: 0,
      });
      conversation = created;
    }
    const [message] = await tx.insert(conversationMessages, {
      workspaceId, conversationId: conversation.id, direction: "inbound", sender: "customer",
      content: event.text, idempotencyKey, providerMessageId: event.externalMessageId, deliveryStatus: "received",
      createdAt: event.receivedAt,
    });
    await tx.update(conversationRecords, { id: conversation.id, workspaceId }, {
      status: "open", lastActivityAt: event.receivedAt > conversation.lastActivityAt ? event.receivedAt : conversation.lastActivityAt,
      unreadCount: conversation.unreadCount + 1, updatedAt: new Date(),
    });
    await tx.insert(auditLogs, {
      workspaceId, actorEmail: "conversation-event@postif-ai.system", action: "conversation.inbound_received",
      resourceType: "conversation", resourceId: String(conversation.id),
      metadata: { channel: event.channel, messageId: message.id },
    });
    return { duplicate: false, conversationId: conversation.id, contactId: contact.id };
  });
}

async function findOpenConversation(
  tx: typeof db,
  workspaceId: number,
  contactId: number,
  event: NormalizedInboundMessage,
): Promise<ConversationRecord | undefined> {
  const [conversation] = await tx.find(conversationRecords, {
    workspaceId, contactId, channel: event.channel, businessAccountId: event.businessAccountId,
    status: { $in: ["open", "pending"] },
  }, { sort: { lastActivityAt: -1 }, limit: 1, lock: true });
  return conversation;
}

export async function processConversationEvents(options: { deadline: number; limit: number }) {
  const ids = await db.withLease("conversation-events", async () => {
    const due = await db.find(conversationEvents, {
      $or: [
        { status: "queued", availableAt: { $lte: new Date() } },
        { status: "processing", claimedAt: { $lte: new Date(Date.now() - 30000) } },
      ],
    }, { sort: { availableAt: 1 }, limit: Math.min(20, options.limit) });
    return due.map(item => item.id);
  }, [] as number[]);
  let processed = 0, failed = 0, actionNeeded = 0;
  for (const id of ids) {
    if (Date.now() > options.deadline - 500) break;
    const claimed = await db.transaction(async tx => {
      const [event] = await tx.find(conversationEvents, {
        id,
        $or: [
          { status: "queued", availableAt: { $lte: new Date() } },
          { status: "processing", claimedAt: { $lte: new Date(Date.now() - 30000) } },
        ],
      }, { lock: true });
      if (!event) return null;
      const attempts = event.attempts + 1;
      await tx.update(conversationEvents, { id, status: event.status }, {
        status: "processing", attempts, claimedAt: new Date(), error: null,
      });
      return { ...event, attempts };
    });
    if (!claimed) continue;
    try {
      if (claimed.source !== "provider" || claimed.eventType !== "inbound_message") throw new Error("Unsupported conversation event.");
      const decrypted = decryptSecret(claimed.payload);
      if (!decrypted) throw new Error("Conversation event payload cannot be decrypted.");
      const event = inboundSchema.parse(JSON.parse(decrypted));
      await materializeInbound(claimed.workspaceId, claimed.dedupeKey, event);
      await db.update(conversationEvents, { id, status: "processing" }, {
        status: "completed", claimedAt: null, processedAt: new Date(), error: null,
      });
      processed++;
    } catch (error) {
      const terminal = error instanceof WorkflowError && error.status < 500 || claimed.attempts >= 5;
      await db.update(conversationEvents, { id, status: "processing" }, {
        status: terminal ? "failed" : "queued",
        availableAt: new Date(Date.now() + Math.min(300000, 1000 * 2 ** claimed.attempts)),
        claimedAt: null,
        error: error instanceof WorkflowError ? error.message : "Normalized conversation event processing failed.",
      });
      failed++;
      // Workspace limits and invalid customer configuration are the customer's to fix, not a platform failure.
      if (error instanceof WorkflowError && error.status < 500) actionNeeded++;
    }
  }
  return { processed, failed, actionNeeded };
}
