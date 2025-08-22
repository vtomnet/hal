<script lang="ts">
  import { Toggle } from "melt/builders";
  import { onMount } from "svelte";
  import Fa from "svelte-fa";
  import {
    faMicrophone,
    faMicrophoneSlash,
    faAngleLeft,
  } from "@fortawesome/free-solid-svg-icons";
  import { ChatList, ChatView } from "@vtomnet/vchat-svelte";
  import { MicVAD } from "@ricky0123/vad-web";

  const ENABLED_BY_DEFAULT = false;
  const WEBRTC_SILENCE_THRESHOLD = 10000;
  const VAD_TO_WEBRTC_DELAY = 300;
  const SPEECH_CONFIRMATION_THRESHOLD = 500;

  type AppState = "idle" | "vad_listening" | "webrtc_connecting" | "webrtc_active" | "error";
  type Route = { name: "list" } | { name: "chat"; chatId: string };

  let route = $state<Route>({ name: "list" });
  let currentState = $state<AppState>("idle");
  let isMicOn = $state(false);
  let statusMessage = $state("");

  // Core components
  let vad: MicVAD | null = null;
  let mediaStream: MediaStream | null = null;
  let peerConnection: RTCPeerConnection | null = null;
  let dataChannel: RTCDataChannel | null = null;
  let audioElement: HTMLAudioElement | null = null;

  // Timers for state management
  let silenceTimer: number | null = null;
  let speechConfirmationTimer: number | null = null;
  let webrtcConnectionTimeout: number | null = null;
  let webrtcPreConnection: RTCPeerConnection | null = null;

  const micToggle = new Toggle({
    value: () => isMicOn,
    onValueChange: async () => {
      if (isMicOn) {
        stopMic();
      } else {
        await startVAD();
      }
    },
  });

  function parseHash(): Route {
    const h = location.hash || "#/";
    const parts = h.slice(1).split("/").filter(Boolean);
    if (parts.length === 0) return { name: "list" };
    if (parts[0] === "chat" && parts[1]) return { name: "chat", chatId: parts[1] };
    return { name: "list" };
  }

  function onHashChange() {
    route = parseHash();
  }

  function getStatusColor(): string {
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
  }

  function startSilenceTimer() {
    clearSilenceTimer();
    silenceTimer = window.setTimeout(() => {
      if (currentState === "webrtc_active") {
        console.log("Silence detected, switching back to VAD");
        switchFromWebRTCToVAD();
      }
    }, WEBRTC_SILENCE_THRESHOLD);
  }

  function clearSilenceTimer() {
    if (silenceTimer) {
      clearTimeout(silenceTimer);
      silenceTimer = null;
    }
  }

  async function startWebRTC(usePreConnection = false) {
    try {
      currentState = "webrtc_connecting";
      statusMessage = "Connecting to voice chat...";

      const pc = usePreConnection && webrtcPreConnection
        ? webrtcPreConnection
        : new RTCPeerConnection();
      webrtcPreConnection = null;

      webrtcConnectionTimeout = window.setTimeout(() => {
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
        audioElement = audioEl;
      };

      if (!mediaStream) {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      pc.addTrack(mediaStream.getTracks()[0]);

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

      if (webrtcConnectionTimeout) {
        clearTimeout(webrtcConnectionTimeout);
        webrtcConnectionTimeout = null;
      }

      peerConnection = pc;
      dataChannel = dc;
      currentState = "webrtc_active";
      statusMessage = "Voice chat active";

      stopVAD();
      startSilenceTimer();
    } catch (error) {
      handleWebRTCError(error);
    }
  }

  function handleWebRTCError(error: any) {
    console.error("WebRTC error:", error);

    if (webrtcConnectionTimeout) {
      clearTimeout(webrtcConnectionTimeout);
      webrtcConnectionTimeout = null;
    }

    if (webrtcPreConnection) {
      webrtcPreConnection.close();
      webrtcPreConnection = null;
    }

    stopWebRTC();

    if (isMicOn) {
      statusMessage = "Connection failed, using local detection";
      currentState = "vad_listening";
      startVAD();
    } else {
      currentState = "error";
      statusMessage = `Error: ${error.message}`;
    }
  }

  function handleWebRTCMessage(e: MessageEvent) {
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
  }

  async function prepareWebRTCConnection() {
    try {
      if (webrtcPreConnection) {
        webrtcPreConnection.close();
      }

      webrtcPreConnection = new RTCPeerConnection();

      if (!mediaStream) {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      webrtcPreConnection.addTrack(mediaStream.getTracks()[0]);

      console.log("WebRTC pre-connection prepared");
    } catch (error) {
      console.error("Error preparing WebRTC connection:", error);
      webrtcPreConnection = null;
    }
  }

  async function switchFromVADToWebRTC() {
    if (currentState !== "vad_listening") return;
    console.log("Switching from VAD to WebRTC");
    await startWebRTC(false);
  }

  async function switchFromWebRTCToVAD() {
    if (currentState !== "webrtc_active") return;
    console.log("Switching from WebRTC to VAD");
    clearSilenceTimer();
    stopWebRTC();

    if (isMicOn) {
      currentState = "vad_listening";
      await startVAD();
    }
  }

  function stopWebRTC() {
    clearSilenceTimer();

    if (webrtcConnectionTimeout) {
      clearTimeout(webrtcConnectionTimeout);
      webrtcConnectionTimeout = null;
    }

    if (dataChannel) {
      dataChannel.close();
      dataChannel = null;
    }

    if (audioElement) {
      audioElement.pause();
      audioElement.srcObject = null;
      audioElement.remove();
      audioElement = null;
    }

    if (peerConnection) {
      peerConnection.getTransceivers().forEach((transceiver) => {
        if (transceiver.stop) {
          transceiver.stop();
        }
      });
      peerConnection.close();
      peerConnection = null;
    }

    if (webrtcPreConnection) {
      webrtcPreConnection.close();
      webrtcPreConnection = null;
    }
  }

  async function startVAD() {
    try {
      if (!mediaStream) {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }

      vad = await MicVAD.new({
        model: "v5",
        onSpeechStart: () => {
          console.log("VAD detected speech start");
          prepareWebRTCConnection();
          switchFromVADToWebRTC();
        },
        onSpeechEnd: () => {
          console.log("VAD detected speech end");
        },
        stream: mediaStream,
      });

      vad.start();
      currentState = "vad_listening";
      statusMessage = "Listening for speech...";
      isMicOn = true;
    } catch (error: any) {
      console.error("Error starting VAD:", error);
      currentState = "error";
      statusMessage = `VAD Error: ${error.message}`;
    }
  }

  function stopVAD() {
    if (speechConfirmationTimer) {
      clearTimeout(speechConfirmationTimer);
      speechConfirmationTimer = null;
    }

    if (vad) {
      vad.pause();
      vad = null;
    }
  }

  function stopMic() {
    stopWebRTC();
    stopVAD();

    if (mediaStream) {
      mediaStream.getTracks().forEach((track) => track.stop());
      mediaStream = null;
    }

    currentState = "idle";
    statusMessage = "";
    isMicOn = false;
  }

  onMount(() => {
    route = parseHash();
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
  });
</script>

<main class="min-h-dvh bg-white flex flex-col">
  <header class="page-header justify-between">
    <div class="flex items-center gap-2 min-w-0 flex-1">
      <span class={`status-indicator ${getStatusColor()}`}></span>
      <div class="text-xs sm:text-sm font-medium truncate">
        {currentState.replace("_", " ").toUpperCase()}
      </div>
      {#if statusMessage}
        <div class="text-xs text-gray-500 truncate hidden sm:block">· {statusMessage}</div>
      {/if}
    </div>
    <button
      {...micToggle.trigger}
      class={`btn-primary transition-all duration-200 flex-shrink-0 cursor-pointer ${getStatusColor()} ${currentState === 'webrtc_connecting' ? 'animate-pulse' : ''}`}
      aria-label="Toggle microphone"
      disabled={currentState === 'webrtc_connecting'}
    >
      <Fa icon={isMicOn ? faMicrophone : faMicrophoneSlash} class="text-white w-4 h-4" />
    </button>
  </header>

  <section class="flex-1 min-h-0 overflow-hidden flex flex-col">
    {#if route.name === 'list'}
      <ChatList />
    {:else}
      <ChatView chatId={route.chatId} />
    {/if}
  </section>
</main>
