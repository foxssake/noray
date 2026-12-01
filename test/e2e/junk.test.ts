import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { ClientSocket, End2EndContext } from "./context.ts";
import { sleep } from "../../src/utils.ts";

// One connection's bytes must never reach another connection's parser. Port
// scanners send TLS hellos and other binary probes to every open port; a `"`
// in them, with no newline after it, used to leave the one shared reader inside
// a quote, and no command from anyone was parsed again until a restart.
describe("Junk on one connection", () => {
  const context = new End2EndContext();

  async function readFor(socket: ClientSocket, seconds = 1): Promise<string> {
    const until = Date.now() + seconds * 1000;
    while (socket.data.length == 0 && Date.now() < until) await sleep(0.02);
    return socket.data.toString("utf-8");
  }

  async function registers(): Promise<boolean> {
    const client = await context.connect();
    client.write("register-host\n");
    const text = await readFor(client);
    client.end();
    return text.includes("set-oid ") && text.includes("set-pid ");
  }

  async function sendAndClose(data: string | Uint8Array): Promise<void> {
    const junk = await context.connect();
    junk.write(data);
    await sleep(0.05);
    junk.end();
    await sleep(0.05);
  }

  beforeAll(async () => {
    await context.startup();
  });

  test("a stray quote does not stop others registering", async () => {
    await sendAndClose(Uint8Array.of(0x16, 0x03, 0x01, 0x22)); // TLS hello, then "
    expect(await registers()).toBeTrue();
    expect(await registers()).toBeTrue();
  });

  test("a partial line does not join another connection's command", async () => {
    const junk = await context.connect();
    junk.write("GET / HTTP/1.1");
    await sleep(0.05);

    expect(await registers()).toBeTrue();
    junk.end();
  });

  test("a line too long for the reader does not stop others registering", async () => {
    await sendAndClose("A".repeat(64 * 1024));
    expect(await registers()).toBeTrue();
  });

  test("a closed connection's reader is freed", async () => {
    // The reactor's reader map is private; this is the only way to see a leak.
    const readers = () =>
      (context.noray.reactor as unknown as { readers: Map<unknown, unknown> })
        .readers.size;

    await sleep(0.2); // let the earlier tests' connections finish closing
    const before = readers();
    for (let i = 0; i < 8; ++i) await sendAndClose("half a line");
    await sleep(0.2);
    expect(readers()).toBe(before);
  });

  afterAll(() => {
    context.shutdown();
  });
});
