const CHANNELS = new Set(['telegram', 'whatsapp']);

function validMessage(message) {
  return message && CHANNELS.has(message.channel)
    && typeof message.id === 'string' && message.id
    && typeof message.senderId === 'string' && message.senderId
    && typeof message.conversationId === 'string' && message.conversationId
    && typeof message.text === 'string' && message.text.trim();
}

export function createChannelHandler({ channel, authorizedSenderId, agent, sendMessage }) {
  if (!CHANNELS.has(channel)) throw new Error(`Unsupported channel: ${channel}`);
  if (!agent?.reply || typeof sendMessage !== 'function') throw new Error('A Knowledge Agent and channel sender are required.');
  const authorized = authorizedSenderId == null ? null : String(authorizedSenderId);

  return async message => {
    if (!validMessage(message) || message.channel !== channel) return false;
    if (authorized != null && message.senderId !== authorized) return false;
    if (channel === 'whatsapp' && !/^user:.+/.test(message.senderId)) return false;
    try {
      const selectDelivery = /^\/daily\s+\d{4}-\d{2}-\d{2}\s+(?:[01]\d|2[0-3]):[0-5]\d$/i.test(message.text)
        || /^\/delivery\s+here$/i.test(message.text)
        || /^\/schedule\s+(?:[01]\d|2[0-3]):[0-5]\d\s+(?:[01]\d|2[0-3]):[0-5]\d\s+\d+$/i.test(message.text);
      if (selectDelivery && typeof agent.setAutomationDeliveryTarget === 'function') {
        await agent.setAutomationDeliveryTarget(channel, message.conversationId, message.senderId);
      } else if (selectDelivery && channel === 'telegram' && typeof agent.setAutomationDeliveryChat === 'function') {
        await agent.setAutomationDeliveryChat(message.conversationId);
      }
      if (/^\/delivery\s+here$/i.test(message.text)) {
        await sendMessage(message.conversationId, `Scheduled delivery now uses ${channel}.`, message.id);
        return true;
      }
      const response = await agent.reply(message.text);
      await sendMessage(message.conversationId, response, message.id);
    } catch {
      await sendMessage(message.conversationId, 'I could not complete that request. Your message was retained so you can retry.', message.id);
    }
    return true;
  };
}
