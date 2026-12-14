import { sessionManager } from './session-manager';
import { connectionRegistry } from './connection-registry';
import { subscriptionManager } from './subscription-manager';
import { heartbeatService } from './heartbeat-service';

export class ConnectionCleanupService {
  cleanup(socketId: string): void {
    const session = sessionManager.get(socketId);
    // F-WS-03: Snapshot session.subscriptions into disconnectedSessions BEFORE unsubscribeAll() clears the Set
    sessionManager.delete(socketId);
    if (session) {
      subscriptionManager.unsubscribeAll(socketId, session);
    }
    heartbeatService.cleanup(socketId);
    connectionRegistry.unregister(socketId);
  }

  cleanupAll(): void {
    const socketIds = Array.from(connectionRegistry.getSocketIds());
    for (const socketId of socketIds) {
      this.cleanup(socketId);
    }
  }
}

export const connectionCleanupService = new ConnectionCleanupService();
