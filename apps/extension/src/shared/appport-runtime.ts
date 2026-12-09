/**
 * The AppPort client side of the extension's messaging transport. Content scripts, the options page and the
 * popup call writing capabilities through this; none of them knows which engine or model answers.
 *
 * The host (offscreen document) is the AppPort server. The browser tells it who sent each message
 * (`MessageSender`), and the host derives the caller's identity and permissions from that, never from the
 * message itself.
 */
import { unwrap } from "@appport/client";
import { createId, createRequest, type AppResponse } from "@appport/protocol";
import type { AppPortReply, Message } from "./messages.ts";

const send = <T>(message: Message): Promise<T> => chrome.runtime.sendMessage(message) as Promise<T>;

async function deliver(message: Message): Promise<AppResponse> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const reply = await send<AppPortReply | undefined>(message);
      if (reply?.ok) return reply.response;
      if (reply && !reply.ok) throw new Error(reply.error);
    } catch (error) {
      if (!/Receiving end does not exist|message port closed|Could not establish connection/i.test(String((error as Error)?.message ?? error))) throw error;
    }
    // No host answered: ask the service worker to create it, then retry.
    await send({ kind: "host.ensure" }).catch(() => undefined);
  }
  throw new Error("FeltKit Write's engine is not running. Reload the page or the extension.");
}

export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Calls an AppPort capability on the host. Aborting sends a cancel message naming this request. */
export async function call<Output>(capability: string, input: unknown, options: CallOptions = {}): Promise<Output> {
  options.signal?.throwIfAborted();
  const requestId = createId("req");
  const envelope = createRequest({ requestId, capability: { name: capability, version: 1 }, input, ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) });
  const onAbort = () => void send({ kind: "appport.cancel", requestId }).catch(() => undefined);
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await deliver({ kind: "appport", envelope });
    return unwrap<Output>(response);
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
}
