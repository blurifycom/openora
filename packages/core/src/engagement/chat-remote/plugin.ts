import { createInternalClient } from '@openora/core/server';
import type { CoreTokenCatalog, InternalClient, Plugin, ServiceView } from '@openora/core/server';
import { CHAT_BLOCK_READER, CHAT_TRANSFER_CHECK } from '@openora/core/contracts';
import { RemoteChatBlockReader } from './service/remote-chat-block-reader.service.js';
import { RemoteChatTransferCheck } from './service/remote-chat-transfer-check.service.js';

const CHAT_CALL_TIMEOUT_MS = 500;

function chatClient(service: ServiceView): InternalClient | null {
  const url = process.env['CHAT_SERVICE_URL'];
  if (!url) {
    if (service.name !== null && service.serves('chat-remote')) {
      throw new Error(
        `Service "${service.name}" is home to chat-remote, but CHAT_SERVICE_URL is not set: set ` +
          'CHAT_SERVICE_URL to the chat service, or place chat-remote on the service that reaches ' +
          'chat over the network.',
      );
    }
    return null;
  }
  if (
    process.env['NODE_ENV'] === 'production' &&
    new URL(url).protocol !== 'https:' &&
    process.env['CHAT_SERVICE_ALLOW_HTTP'] !== 'true'
  ) {
    throw new Error(
      'CHAT_SERVICE_URL is not https in production, so block reads and transfer checks would ' +
        'cross the network in clear text. Use https, or set CHAT_SERVICE_ALLOW_HTTP=true where a ' +
        'service mesh inside the private network encrypts the hop.',
    );
  }
  return createInternalClient({
    baseUrl: url,
    serviceName: process.env['SERVICE_NAME'] || 'monolith',
    audience: process.env['CHAT_SERVICE_NAME'] || 'chat',
    secrets: process.env['INTERNAL_API_SECRETS'],
    timeoutMs: CHAT_CALL_TIMEOUT_MS,
  });
}

export default {
  id: 'chat-remote',
  register(ctx) {
    const client = chatClient(ctx.service);
    if (!client) {
      return;
    }
    ctx.provide(CHAT_BLOCK_READER, () => new RemoteChatBlockReader(client));
    ctx.provide(CHAT_TRANSFER_CHECK, () => new RemoteChatTransferCheck(client));
  },
} as const satisfies Plugin<CoreTokenCatalog>;
