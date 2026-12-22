import type { Response } from 'express';

export interface RealtimeEvent {
  type:
    | 'connected'
    | 'lead:created'
    | 'lead:retried'
    | 'provider:updated'
    | 'payment:updated'
    | 'webhook:received'
    | 'notification:retried';
  timestamp: string;
  data: Record<string, unknown>;
}

const clients = new Set<Response>();

export function addSseClient(res: Response): () => void {
  clients.add(res);
  return () => {
    clients.delete(res);
  };
}

export function broadcastEvent(
  type: RealtimeEvent['type'],
  data: Record<string, unknown> = {},
): void {
  const payload: RealtimeEvent = {
    type,
    timestamp: new Date().toISOString(),
    data,
  };
  const message = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of clients) {
    try {
      client.write(message);
    } catch {
      clients.delete(client);
    }
  }
}

export function getConnectedClientCount(): number {
  return clients.size;
}
