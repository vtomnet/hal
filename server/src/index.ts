import { HalServer } from "@haljs/server";

type Message = {
  id: string;
  chatId: string;
  direction: "outbound" | "inbound";
  text: string;
  timestamp: number; // ms epoch
  status: "queued" | "sent" | "delivered";
};

type Chat = {
  id: string;
  title: string;
  participants: string[]; // e.g., phone numbers or handles
  lastMessageAt: number;
  unreadCount: number;
};

const halServer = new HalServer();

const chats = new Map<string, Chat>();
const messagesByChat = new Map<string, Message[]>();

function getMessages(chatId: string): Message[] {
  return messagesByChat.get(chatId) ?? [];
}

function setMessages(chatId: string, msgs: Message[]) {
  messagesByChat.set(chatId, msgs);
}

function ensureChat(chat: Chat) {
  chats.set(chat.id, chat);
  if (!messagesByChat.has(chat.id)) messagesByChat.set(chat.id, []);
}

// Seed with a sample chat for quick testing
(() => {
  const chatId = crypto.randomUUID();
  const now = Date.now();
  const sample: Chat = {
    id: chatId,
    title: "Alice",
    participants: ["+15555550123"],
    lastMessageAt: now - 60_000,
    unreadCount: 1,
  };
  ensureChat(sample);
  setMessages(chatId, [
    {
      id: crypto.randomUUID(),
      chatId,
      direction: "inbound",
      text: "Hey there! 👋",
      timestamp: now - 60_000,
      status: "delivered",
    },
  ]);
})();

async function json<T = unknown>(req: Request): Promise<T> {
  const ct = req.headers.get("content-type") || "";
  if (!ct.includes("application/json")) return {} as T;
  return (await req.json()) as T;
}

function notFound() {
  return new Response("Not found", { status: 404 });
}

function badRequest(message: string) {
  return Response.json({ error: message }, { status: 400 });
}

// Simulated provider integration (stub)
async function providerSendMessage(chat: Chat, message: Message): Promise<void> {
  // TODO: integrate with 3rd-party SMS/Chat API.
  // For now, we simulate an async send with immediate success.
  await new Promise(r => setTimeout(r, 50));
  message.status = "sent";
}

const distRootUrl = new URL("../../dist/", import.meta.url);

const server = Bun.serve({
  hostname: '0.0.0.0',
  port: 3000,
  routes: {
    "/session": async req => {
      try {
        const sessionData = await halServer.createRealtimeSession();
        return Response.json(sessionData);
      } catch (error) {
        console.error("Failed to create realtime session:", error);
        return Response.json({ error: "Failed to create session" }, { status: 500 });
      }
    },

    "/": () => new Response(Bun.file("../dist/index.html")),
  },

  async fetch(req) {
    const url = new URL(req.url);
    const { pathname, searchParams } = url;

    // HAL API routes
    if (pathname === "/api/hello" && req.method === "GET") {
      try {
        const message = await halServer.hello();
        return Response.json({ message });
      } catch (error) {
        return Response.json({ error: "Failed to get hello message" }, { status: 500 });
      }
    }

    if (pathname === "/api/chat" && req.method === "POST") {
      try {
        const body = await json<{ message?: string }>(req);
        const message = body.message?.trim();
        if (!message) return badRequest("message required");

        const reply = await halServer.chat(message);
        return Response.json({ reply });
      } catch (error) {
        return Response.json({ error: "Failed to process chat message" }, { status: 500 });
      }
    }

    // Chat API routes
    if (pathname === "/api/chats" && req.method === "GET") {
      const list = Array.from(chats.values()).sort((a, b) => b.lastMessageAt - a.lastMessageAt);
      return Response.json(list);
    }

    if (pathname === "/api/chats" && req.method === "POST") {
      const body = await json<{ title?: string; participants?: string[] }>(req);
      const title = body.title?.trim();
      const participants = Array.isArray(body.participants) ? body.participants : [];
      if (!title && participants.length === 0) return badRequest("title or participants required");
      const id = crypto.randomUUID();
      const now = Date.now();
      const chat: Chat = {
        id,
        title: title || participants[0] || "New Chat",
        participants,
        lastMessageAt: now,
        unreadCount: 0,
      };
      ensureChat(chat);
      return Response.json(chat, { status: 201 });
    }

    if (pathname.startsWith("/api/chats/") && pathname.endsWith("/messages") && req.method === "GET") {
      const chatId = pathname.split("/")[3];
      if (!chats.has(chatId)) return notFound();
      const since = Number(searchParams.get("since") || "0");
      const all = getMessages(chatId);
      const filtered = Number.isFinite(since) && since > 0 ? all.filter(m => m.timestamp > since) : all;
      return Response.json(filtered);
    }

    if (pathname.startsWith("/api/chats/") && pathname.endsWith("/messages") && req.method === "POST") {
      const chatId = pathname.split("/")[3];
      const chat = chats.get(chatId);
      if (!chat) return notFound();
      const body = await json<{ text?: string }>(req);
      const text = (body.text || "").trim();
      if (!text) return badRequest("text required");
      const message: Message = {
        id: crypto.randomUUID(),
        chatId,
        direction: "outbound",
        text,
        timestamp: Date.now(),
        status: "queued",
      };
      const msgs = getMessages(chatId);
      msgs.push(message);
      setMessages(chatId, msgs);
      chat.lastMessageAt = message.timestamp;
      chats.set(chatId, chat);
      // Simulate provider send
      providerSendMessage(chat, message).catch(() => {});
      return Response.json(message, { status: 201 });
    }

    if (pathname.startsWith("/api/chats/") && req.method === "GET") {
      const chatId = pathname.split("/")[3];
      const chat = chats.get(chatId);
      if (!chat) return notFound();
      return Response.json(chat);
    }

    // Endpoint to simulate incoming message from provider (stub)
    if (pathname === "/api/provider/inbound" && req.method === "POST") {
      const body = await json<{ chatId?: string; text?: string }>(req);
      const chatId = body.chatId?.trim();
      const text = (body.text || "").trim();
      if (!chatId || !chats.has(chatId)) return badRequest("valid chatId required");
      if (!text) return badRequest("text required");
      const inbound: Message = {
        id: crypto.randomUUID(),
        chatId,
        direction: "inbound",
        text,
        timestamp: Date.now(),
        status: "delivered",
      };
      const msgs = getMessages(chatId);
      msgs.push(inbound);
      setMessages(chatId, msgs);
      const chat = chats.get(chatId)!;
      chat.lastMessageAt = inbound.timestamp;
      chat.unreadCount += 1;
      chats.set(chatId, chat);
      return Response.json(inbound, { status: 201 });
    }

    // Static files from dist (JS/CSS/assets)
    try {
      const fileUrl = new URL(pathname.slice(1) || "index.html", distRootUrl);
      const file = Bun.file(fileUrl);
      if (await file.exists()) {
        return new Response(file);
      }
    } catch (_) {
      // ignore URL errors
    }

    // SPA fallback: redirect to root so route map serves index.html
    return Response.redirect("/", 302);
  },
});

console.log(`Serving on ${server.hostname}:${server.port}`);
