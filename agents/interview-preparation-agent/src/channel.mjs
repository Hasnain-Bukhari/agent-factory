import {
  claimTransportMessage,
  finishTransportMessage,
  transportStateFile
} from './transport.mjs';

const CHANNELS = new Set(['telegram', 'whatsapp']);
const FAILURE_REPLY = 'I could not complete that request. Nothing was reported as completed; please send a new message to retry.';

function boundedText(value, label, maximum) {
  if (typeof value !== 'string') throw new TypeError(`${label} must be text.`);
  const text = value.trim();
  if (!text || text.length > maximum || /\p{C}/u.test(text)) throw new Error(`${label} is invalid.`);
  return text;
}

export function normalizeChannelEnvelope(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Channel envelope must be an object.');
  if (!CHANNELS.has(value.channel)) throw new Error(`Unsupported channel: ${value.channel}`);
  if (value.conversationType !== 'private') throw new Error('Only private owner conversations are accepted.');
  const envelope = {
    channel: value.channel,
    messageId: boundedText(value.messageId, 'Message ID', 256),
    senderId: boundedText(value.senderId, 'Sender ID', 256),
    conversationId: boundedText(value.conversationId, 'Conversation ID', 256),
    conversationType: 'private',
    text: typeof value.text === 'string' ? value.text.trim() : '',
    idempotencyKey: value.idempotencyKey == null
      ? null
      : boundedText(value.idempotencyKey, 'Idempotency key', 256)
  };
  if (!envelope.text || envelope.text.length > 20_000) throw new Error('Message text is invalid.');
  return envelope;
}

export function createChannelBoundary({
  channel,
  ownerId,
  ownerConversationId = ownerId,
  memoryDir,
  agent,
  sendReply
}) {
  if (!CHANNELS.has(channel)) throw new Error(`Unsupported channel: ${channel}`);
  const authorizedOwner = boundedText(String(ownerId || ''), 'Owner ID', 256);
  const authorizedConversation = boundedText(String(ownerConversationId || ''), 'Owner conversation ID', 256);
  if (!memoryDir) throw new Error('Channel memory directory is required.');
  if (!agent || typeof agent.reply !== 'function') throw new Error('Channel boundary requires an agent reply function.');
  if (typeof sendReply !== 'function') throw new Error('Channel boundary requires an origin-channel reply function.');
  const stateFile = transportStateFile(memoryDir);

  return async rawEnvelope => {
    let envelope;
    try {
      envelope = normalizeChannelEnvelope(rawEnvelope);
    } catch {
      return { accepted: false, reason: 'invalid_envelope' };
    }
    if (envelope.channel !== channel) return { accepted: false, reason: 'wrong_channel' };
    if (envelope.senderId !== authorizedOwner || envelope.conversationId !== authorizedConversation) {
      return { accepted: false, reason: 'unauthorized' };
    }

    const claim = await claimTransportMessage(stateFile, envelope);
    if (!claim.claimed) return { accepted: false, reason: claim.reason };

    const reply = text => sendReply({
      channel,
      conversationId: envelope.conversationId,
      replyTo: envelope.messageId,
      text
    });

    let response;
    try {
      response = await agent.reply(envelope.text);
      if (typeof response !== 'string' || !response.trim()) throw new Error('Agent returned an empty reply.');
    } catch {
      try {
        await reply(FAILURE_REPLY);
        await finishTransportMessage(stateFile, envelope, 'failed_reply_sent');
        return { accepted: true, status: 'failed_reply_sent' };
      } catch (deliveryError) {
        await finishTransportMessage(stateFile, envelope, 'delivery_failed');
        throw deliveryError;
      }
    }

    try {
      await reply(response.trim());
      await finishTransportMessage(stateFile, envelope, 'processed');
      return { accepted: true, status: 'processed' };
    } catch (error) {
      await finishTransportMessage(stateFile, envelope, 'delivery_failed');
      throw error;
    }
  };
}
