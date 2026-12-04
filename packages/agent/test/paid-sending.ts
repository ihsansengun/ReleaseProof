// For the tests: the sending process's own code (sender.mjs's `serve`, and transport.ts's `responseFrom`), run in
// this process and connected to a stand-in API on this machine instead of api.anthropic.com. What reaches the
// stand-in is what the sending process would write to the API, byte for byte. Nothing here is used by the engine.
import net from "node:net";
import { PassThrough } from "node:stream";
import { serve } from "../src/draft/paid-request/sender.mjs";
import { responseFrom, type Transport } from "../src/draft/paid-request/transport.ts";

/** A transport through the sending code to the stand-in at `url` (http://host:port). */
export function sendingTo(url: string): Transport {
  const { hostname, port } = new URL(url);
  return (request, signal) => {
    const input = new PassThrough();
    const output = new PassThrough();
    let socket: net.Socket | undefined;
    const connect = () =>
      new Promise<net.Socket>((resolve, reject) => {
        const opened = net.connect(Number(port), hostname, () => resolve(opened));
        socket = opened;
        opened.once("error", reject);
      });
    const finished = serve({ input, output, startedRight: true, connect }).then(
      (code) => (output.end(), code),
      () => (output.end(), 2),
    );
    const stop = () => void socket?.destroy();
    signal?.addEventListener("abort", stop, { once: true });
    input.end(JSON.stringify(request));
    return responseFrom(output, finished, signal, stop);
  };
}
