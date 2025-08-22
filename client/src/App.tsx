import React, { useState, useEffect, useRef, useCallback } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faMicrophone,
  faMicrophoneSlash,
  faAngleLeft,
} from '@fortawesome/free-solid-svg-icons';
import * as Toggle from '@radix-ui/react-toggle';
import { ChatList, ChatView } from '@vtomnet/vchat-react';
import { MicVAD } from '@ricky0123/vad-web';

const ENABLED_BY_DEFAULT = false;
const WEBRTC_SILENCE_THRESHOLD = 10000;
const VAD_TO_WEBRTC_DELAY = 300;
const SPEECH_CONFIRMATION_THRESHOLD = 500;

type AppState = "idle" | "vad_listening" | "webrtc_connecting" | "webrtc_active" | "error";
type Route = { name: "list" } | { name: "chat"; chatId: string };

export default function App() {
  const [route, setRoute] = useState<Route>({ name: "list" });
  const [currentState, setCurrentState] = useState<AppState>("idle");
  const [isMicOn, setIsMicOn] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  // Core components refs
  const vadRef = useRef<MicVAD | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const audioElementRef = useRef<HTMLAudioElement | null>(null);

  // Timers for state management
  const silenceTimerRef = useRef<number | null>(null);
  const speechConfirmationTimerRef = useRef<number | null>(null);
  const webrtcConnectionTimeoutRef = useRef<number | null>(null);
  const webrtcPreConnectionRef = useRef<RTCPeerConnection | null>(null);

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

  const getStatusColor = useCallback((): string => {
    switch (currentState) {
      case "idle":
        return "bg-gray-400";
      case "vad_listening":
        return "bg-blue-400";
      case "webrtc_connecting":
        return "bg-yellow-400";
      case "webrtc_active":
        return "bg-green-400";
      case "error":
        return "bg-red-400";
      default:
        return "bg-gray-400";
    }
  }, [currentState]);

  const startSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
    }
    silenceTimerRef.current = window.setTimeout(() => {
      if (currentState === "webrtc_active") {
        console.log("Silence detected, switching back to VAD");
        switchFromWebRTCToVAD();
      }
    }, WEBRTC_SILENCE_THRESHOLD);
  }, [currentState]);

  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  const handleWebRTCError = useCallback((error: any) => {
    console.error("WebRTC error:", error);

    if (webrtcConnectionTimeoutRef.current) {
      clearTimeout(webrtcConnectionTimeoutRef.current);
      webrtcConnectionTimeoutRef.current = null;
    }

    if (webrtcPreConnectionRef.current) {
      webrtcPreConnectionRef.current.close();
      webrtcPreConnectionRef.current = null;
    }

    stopWebRTC();

    if (isMicOn) {
      setStatusMessage("Connection failed, using local detection");
      setCurrentState("vad_listening");
      startVAD();
    } else {
      setCurrentState("error");
      setStatusMessage(`Error: ${error.message}`);
    }
  }, [isMicOn]);

  const handleWebRTCMessage = useCallback((e: MessageEvent) => {
    try {
      const event = JSON.parse(e.data);
      console.log("OpenAI event:", event);

      if (event.type === "input_audio_buffer.speech_started") {
        clearSilenceTimer();
      } else if (event.type === "input_audio_buffer.speech_stopped") {
        startSilenceTimer();
      }
    } catch (error) {
      console.error("Error parsing WebRTC message:", error);
    }
  }, [clearSilenceTimer, startSilenceTimer]);

  const startWebRTC = useCallback(async (usePreConnection = false) => {
    try {
      setCurrentState("webrtc_connecting");
      setStatusMessage("Connecting to voice chat...");

      const pc = usePreConnection && webrtcPreConnectionRef.current
        ? webrtcPreConnectionRef.current
        : new RTCPeerConnection();
      webrtcPreConnectionRef.current = null;

      webrtcConnectionTimeoutRef.current = window.setTimeout(() => {
        console.error("WebRTC connection timeout");
        handleWebRTCError(new Error("Connection timeout"));
      }, 10000);

      const tokenResponse = await fetch("/session");
      if (!tokenResponse.ok) {
        throw new Error(`Session fetch failed: ${tokenResponse.status}`);
      }

      const data = await tokenResponse.json();
      const EPHEMERAL_KEY = data.client_secret.value;

      const audioEl = document.createElement("audio");
      audioEl.autoplay = true;
      pc.ontrack = (e) => {
        audioEl.srcObject = e.streams[0];
        audioElementRef.current = audioEl;
      };

      if (!mediaStreamRef.current) {
        mediaStreamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      pc.addTrack(mediaStreamRef.current.getTracks()[0]);

      const dc = pc.createDataChannel("oai-events");
      dc.addEventListener("message", handleWebRTCMessage);
      dc.addEventListener("error", (e) => {
        console.error("Data channel error:", e);
        handleWebRTCError(new Error("Data channel error"));
      });

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const baseUrl = "https://api.openai.com/v1/realtime";
      const model = "gpt-4o-mini-realtime-preview";
      const sdpResponse = await fetch(`${baseUrl}?model=${model}`, {
        method: "POST",
        body: offer.sdp,
        headers: {
          Authorization: `Bearer ${EPHEMERAL_KEY}`,
          "Content-Type": "application/sdp",
        },
      });

      if (!sdpResponse.ok) {
        throw new Error(`OpenAI API error: ${sdpResponse.status}`);
      }

      const answer: RTCSessionDescriptionInit = {
        type: "answer",
        sdp: await sdpResponse.text(),
      };
      await pc.setRemoteDescription(answer);

      if (webrtcConnectionTimeoutRef.current) {
        clearTimeout(webrtcConnectionTimeoutRef.current);
        webrtcConnectionTimeoutRef.current = null;
      }

      peerConnectionRef.current = pc;
      dataChannelRef.current = dc;
      setCurrentState("webrtc_active");
      setStatusMessage("Voice chat active");

      stopVAD();
      startSilenceTimer();
    } catch (error) {
      handleWebRTCError(error);
    }
  }, [handleWebRTCError, handleWebRTCMessage, startSilenceTimer]);

  const prepareWebRTCConnection = useCallback(async () => {
    try {
      if (webrtcPreConnectionRef.current) {
        webrtcPreConnectionRef.current.close();
      }

      webrtcPreConnectionRef.current = new RTCPeerConnection();

      if (!mediaStreamRef.current) {
        mediaStreamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      webrtcPreConnectionRef.current.addTrack(mediaStreamRef.current.getTracks()[0]);

      console.log("WebRTC pre-connection prepared");
    } catch (error) {
      console.error("Error preparing WebRTC connection:", error);
      webrtcPreConnectionRef.current = null;
    }
  }, []);

  const switchFromVADToWebRTC = useCallback(async () => {
    if (currentState !== "vad_listening") return;
    console.log("Switching from VAD to WebRTC");
    await startWebRTC(false);
  }, [currentState, startWebRTC]);

  const switchFromWebRTCToVAD = useCallback(async () => {
    if (currentState !== "webrtc_active") return;
    console.log("Switching from WebRTC to VAD");
    clearSilenceTimer();
    stopWebRTC();

    if (isMicOn) {
      setCurrentState("vad_listening");
      await startVAD();
    }
  }, [currentState, clearSilenceTimer, isMicOn]);

  const stopWebRTC = useCallback(() => {
    clearSilenceTimer();

    if (webrtcConnectionTimeoutRef.current) {
      clearTimeout(webrtcConnectionTimeoutRef.current);
      webrtcConnectionTimeoutRef.current = null;
    }

    if (dataChannelRef.current) {
      dataChannelRef.current.close();
      dataChannelRef.current = null;
    }

    if (audioElementRef.current) {
      audioElementRef.current.pause();
      audioElementRef.current.srcObject = null;
      audioElementRef.current.remove();
      audioElementRef.current = null;
    }

    if (peerConnectionRef.current) {
      peerConnectionRef.current.getTransceivers().forEach((transceiver) => {
        if (transceiver.stop) {
          transceiver.stop();
        }
      });
      peerConnectionRef.current.close();
      peerConnectionRef.current = null;
    }

    if (webrtcPreConnectionRef.current) {
      webrtcPreConnectionRef.current.close();
      webrtcPreConnectionRef.current = null;
    }
  }, [clearSilenceTimer]);

  const startVAD = useCallback(async () => {
    try {
      if (!mediaStreamRef.current) {
        mediaStreamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      }

      vadRef.current = await MicVAD.new({
        model: "v5",
        onSpeechStart: () => {
          console.log("VAD detected speech start");
          prepareWebRTCConnection();
          switchFromVADToWebRTC();
        },
        onSpeechEnd: () => {
          console.log("VAD detected speech end");
        },
        stream: mediaStreamRef.current,
      });

      vadRef.current.start();
      setCurrentState("vad_listening");
      setStatusMessage("Listening for speech...");
      setIsMicOn(true);
    } catch (error: any) {
      console.error("Error starting VAD:", error);
      setCurrentState("error");
      setStatusMessage(`VAD Error: ${error.message}`);
    }
  }, [prepareWebRTCConnection, switchFromVADToWebRTC]);

  const stopVAD = useCallback(() => {
    if (speechConfirmationTimerRef.current) {
      clearTimeout(speechConfirmationTimerRef.current);
      speechConfirmationTimerRef.current = null;
    }

    if (vadRef.current) {
      vadRef.current.pause();
      vadRef.current = null;
    }
  }, []);

  const stopMic = useCallback(() => {
    stopWebRTC();
    stopVAD();

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }

    setCurrentState("idle");
    setStatusMessage("");
    setIsMicOn(false);
  }, [stopWebRTC, stopVAD]);

  const handleMicToggle = useCallback(async () => {
    if (isMicOn) {
      stopMic();
    } else {
      await startVAD();
    }
  }, [isMicOn, stopMic, startVAD]);

  useEffect(() => {
    setRoute(parseHash());
    window.addEventListener("hashchange", onHashChange);

    if (ENABLED_BY_DEFAULT) {
      startVAD().catch(err => {
        console.error(`Could not record microphone: ${err}`);
        alert(`Could not record microphone: ${err}`);
      });
    }

    return () => {
      window.removeEventListener("hashchange", onHashChange);
      stopMic();
    };
  }, [parseHash, onHashChange, startVAD, stopMic]);

  return (
    <main className="min-h-dvh bg-white flex flex-col">
      <header className="page-header justify-between">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className={`status-indicator ${getStatusColor()}`}></span>
          <div className="text-xs sm:text-sm font-medium truncate">
            {currentState.replace("_", " ").toUpperCase()}
          </div>
          {statusMessage && (
            <div className="text-xs text-gray-500 truncate hidden sm:block">· {statusMessage}</div>
          )}
        </div>
        <Toggle.Root
          pressed={isMicOn}
          onPressedChange={handleMicToggle}
          className={`btn-primary transition-all duration-200 flex-shrink-0 cursor-pointer ${getStatusColor()} ${currentState === 'webrtc_connecting' ? 'animate-pulse' : ''}`}
          aria-label="Toggle microphone"
          disabled={currentState === 'webrtc_connecting'}
        >
          <FontAwesomeIcon 
            icon={isMicOn ? faMicrophone : faMicrophoneSlash} 
            className="text-white w-4 h-4" 
          />
        </Toggle.Root>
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