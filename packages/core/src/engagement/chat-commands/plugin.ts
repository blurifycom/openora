import { DRIZZLE, ADMIN_GUARD, parseInternalCallers } from '@openora/core/server';
import type { CoreTokenCatalog, Plugin, TypedContainer } from '@openora/core/server';
import {
  ACCOUNT_READER,
  CHAT_BLOCK_READER,
  CHAT_CONTEXT_SEND_POLICY,
  CHAT_REALTIME_TRANSPORT,
  CHAT_ROOM_ACCESS,
  CHAT_TRANSFER_CHECK,
  RATE_LIMITER,
  AUDIT_WRITER,
} from '@openora/core/contracts';
import { createChatCommandsService } from './service/chat-commands.service.js';
import { createChatTransferCheckService } from './service/chat-transfer-check.service.js';
import { createChatCommandsRouter } from './router/index.js';
import { createInternalTransferCheckRouter } from './router/internal-transfer-check.router.js';

export default {
  id: 'chat-commands',
  dependsOn: ['chat', 'identity', 'audit'],
  register(ctx) {
    const localTransferCheck = (c: TypedContainer<CoreTokenCatalog>) =>
      createChatTransferCheckService({
        roomAccess: c.get(CHAT_ROOM_ACCESS),
        contextSendPolicy: c.get(CHAT_CONTEXT_SEND_POLICY),
      });
    ctx.provide(CHAT_TRANSFER_CHECK, localTransferCheck);
    const transferCheckCallerNames = parseInternalCallers(
      process.env['CHAT_TRANSFER_CHECK_CALLERS'],
    );
    ctx.routers.addInternal('chat-commands', (c) =>
      createInternalTransferCheckRouter(
        localTransferCheck(c),
        c.get(DRIZZLE),
        transferCheckCallerNames,
      ),
    );
    ctx.routers.add('chat-commands', (c) => {
      const svc = createChatCommandsService({
        drizzle: c.get(DRIZZLE),
        accounts: c.get(ACCOUNT_READER),
        blockReader: c.get(CHAT_BLOCK_READER),
        transport: c.get(CHAT_REALTIME_TRANSPORT),
        audit: c.get(AUDIT_WRITER),
        roomAccess: c.get(CHAT_ROOM_ACCESS),
      });
      return createChatCommandsRouter(svc, c.get(ADMIN_GUARD), c.get(RATE_LIMITER));
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
