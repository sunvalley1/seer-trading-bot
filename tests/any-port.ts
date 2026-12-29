/** Where a made-up server of a test listens: at some free port of this PC. */
import type { AddressInfo, Server } from "node:net";
import { browsersOpen } from "../src/ports.js";

/**
 * Opens it there, and says at which. Windows also hands out ports of which Node's web client asks nothing: on this kind of PC it is about
 * one start in 700. Every program of such a test then only hears "fetch failed", whatever it asks, and the next time it all passes.
 */
export async function openAnywhere(server: Server): Promise<number> {
  for (;;) {
    await new Promise<void>((done, fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", () => (server.removeListener("error", fail), done()));
    });
    const { port } = server.address() as AddressInfo;
    if (browsersOpen(port)) return port;
    await new Promise<void>((done) => server.close(() => done()));
  }
}
