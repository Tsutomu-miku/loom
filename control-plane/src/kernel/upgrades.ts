import type { IncomingMessage, Server } from "node:http";
import { Socket } from "node:net";
import type { Duplex } from "node:stream";

export type UpgradeHandler = (
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) => boolean;

export class Upgrades {
  private readonly handlers = new Set<UpgradeHandler>();
  private readonly dispatch: UpgradeHandler = (request, socket, head) => {
    if (socket instanceof Socket) this.observe?.(request, socket, head);
    if ([...this.handlers].some((handler) => handler(request, socket, head)))
      return true;
    socket.end(
      "HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
    );
    return false;
  };

  constructor(
    private readonly server: Server,
    private readonly observe?: (
      request: IncomingMessage,
      socket: Socket,
      head: Buffer,
    ) => void,
  ) {
    this.server.on("upgrade", this.dispatch);
  }

  register(handler: UpgradeHandler) {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  close() {
    this.server.off("upgrade", this.dispatch);
    this.handlers.clear();
  }
}
