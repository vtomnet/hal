import React, { useState, useCallback } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faMicrophone,
  faMicrophoneSlash,
  faAngleLeft,
} from '@fortawesome/free-solid-svg-icons';
import { ChatList, ChatView } from '@vtomnet/vchat-react';
import { HalProvider, useHalClient, MicButton } from '@haljs/react';

type Route = { name: "list" } | { name: "chat"; chatId: string };

function AppContent() {
  const [route, setRoute] = useState<Route>({ name: "list" });
  const client = useHalClient();

  const parseHash = useCallback((): Route => {
    const h = location.hash || "#/";
    const parts = h.slice(1).split("/").filter(Boolean);
    if (parts.length === 0) return { name: "list" };
    if (parts[0] === "chat" && parts[1]) return { name: "chat", chatId: parts[1] };
    return { name: "list" };
  }, []);

  const onHashChange = useCallback(() => {
    setRoute(parseHash());
  }, [parseHash]);

  React.useEffect(() => {
    setRoute(parseHash());
    window.addEventListener("hashchange", onHashChange);

    return () => {
      window.removeEventListener("hashchange", onHashChange);
    };
  }, [parseHash, onHashChange]);

  return (
    <main className="min-h-dvh bg-white flex flex-col">
      <header className="page-header justify-between">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <div className="text-xs sm:text-sm font-medium truncate">
            HAL Voice Assistant
          </div>
        </div>
        <MicButton className="btn-primary transition-all duration-200 flex-shrink-0 cursor-pointer">
          <FontAwesomeIcon 
            icon={faMicrophone} 
            className="text-white w-4 h-4" 
          />
        </MicButton>
      </header>

      <section className="flex-1 min-h-0 overflow-hidden flex flex-col">
        {route.name === 'list' ? (
          <ChatList />
        ) : (
          <ChatView chatId={route.chatId} />
        )}
      </section>
    </main>
  );
}

export default function App() {
  return (
    <HalProvider>
      <AppContent />
    </HalProvider>
  );
}