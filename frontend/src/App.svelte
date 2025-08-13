<script lang="ts">
  import { Toggle } from "melt/builders";
  import { onMount } from "svelte";
  import Fa from "svelte-fa";
  import {
    faMicrophone,
    faMicrophoneSlash,
  } from "@fortawesome/free-solid-svg-icons";
  import { MicVAD } from "@ricky0123/vad-web";

  const ENABLED_BY_DEFAULT = true;
  const WEBRTC_SILENCE_THRESHOLD = 3000; // 3 seconds of silence before switching back to VAD
  const VAD_TO_WEBRTC_DELAY = 300; // Brief delay to capture speech start
  const SPEECH_CONFIRMATION_THRESHOLD = 500; // Confirm speech before switching

  // State management
  type AppState =
    | "idle"
    | "vad_listening"
    | "webrtc_connecting"
    | "webrtc_active"
    | "error";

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

  // 1. GRACE PERIOD IMPLEMENTATION
  // Prevents rapid toggling between VAD and WebRTC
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

  // 2. ERROR HANDLING WITH GRACEFUL FALLBACK
  async function startWebRTC(usePreConnection = false) {
    try {
      currentState = "webrtc_connecting";
      statusMessage = "Connecting to voice chat...";

      // Use pre-connection if available, otherwise create new
      const pc =
        usePreConnection && webrtcPreConnection
          ? webrtcPreConnection
          : new RTCPeerConnection();
      webrtcPreConnection = null; // Clear pre-connection

      // Set connection timeout
      webrtcConnectionTimeout = window.setTimeout(() => {
        console.error("WebRTC connection timeout");
        handleWebRTCError(new Error("Connection timeout"));
      }, 10000); // 10 second timeout

      const tokenResponse = await fetch("/session");
      if (!tokenResponse.ok) {
        throw new Error(`Session fetch failed: ${tokenResponse.status}`);
      }

      const data = await tokenResponse.json();
      const EPHEMERAL_KEY = data.client_secret.value;

      // Audio setup
      const audioEl = document.createElement("audio");
      audioEl.autoplay = true;
      pc.ontrack = (e) => {
        audioEl.srcObject = e.streams[0];
        audioElement = audioEl;
      };

      // Ensure media stream exists
      if (!mediaStream) {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: true,
        });
      }
      pc.addTrack(mediaStream.getTracks()[0]);

      // Data channel for events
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

      // Success - clear timeout and update state
      if (webrtcConnectionTimeout) {
        clearTimeout(webrtcConnectionTimeout);
        webrtcConnectionTimeout = null;
      }

      peerConnection = pc;
      dataChannel = dc;
      currentState = "webrtc_active";
      statusMessage = "Voice chat active";

      // Stop VAD since WebRTC is now handling audio
      stopVAD();

      // Start monitoring for silence
      startSilenceTimer();
    } catch (error) {
      handleWebRTCError(error);
    }
  }

  function handleWebRTCError(error: any) {
    console.error("WebRTC error:", error);

    // Clear any pending timeouts
    if (webrtcConnectionTimeout) {
      clearTimeout(webrtcConnectionTimeout);
      webrtcConnectionTimeout = null;
    }

    // Clean up failed connection
    if (webrtcPreConnection) {
      webrtcPreConnection.close();
      webrtcPreConnection = null;
    }

    stopWebRTC();

    // Graceful fallback to VAD mode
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

      // Handle OpenAI's VAD events
      if (event.type === "input_audio_buffer.speech_started") {
        clearSilenceTimer();
      } else if (event.type === "input_audio_buffer.speech_stopped") {
        startSilenceTimer();
      }
    } catch (error) {
      console.error("Error parsing WebRTC message:", error);
    }
  }

  // 3. VISUAL FEEDBACK FOR EACH STATE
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

  // 4. BUFFER FOR SPEECH CAPTURE
  // Pre-connection preparation while VAD is still running
  async function prepareWebRTCConnection() {
    try {
      if (webrtcPreConnection) {
        webrtcPreConnection.close();
      }

      webrtcPreConnection = new RTCPeerConnection();

      // Pre-setup as much as possible
      if (!mediaStream) {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: true,
        });
      }
      webrtcPreConnection.addTrack(mediaStream.getTracks()[0]);

      console.log("WebRTC pre-connection prepared");
    } catch (error) {
      console.error("Error preparing WebRTC connection:", error);
      webrtcPreConnection = null;
    }
  }

  // 5. IMPROVED STATE TRANSITIONS
  async function switchFromVADToWebRTC() {
    if (currentState !== "vad_listening") return;

    console.log("Switching from VAD to WebRTC");

    // Brief delay to capture beginning of speech + prepare connection
    setTimeout(async () => {
      if (currentState === "vad_listening") {
        // Double-check state hasn't changed
        await startWebRTC(true); // Use pre-connection if available
      }
    }, VAD_TO_WEBRTC_DELAY);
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
        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: true,
        });
      }

      vad = await MicVAD.new({
        model: "v5",
        onSpeechStart: () => {
          console.log("VAD detected speech start");
          // Prepare connection immediately but don't switch yet
          prepareWebRTCConnection();

          // Confirm speech before switching
          if (speechConfirmationTimer) {
            clearTimeout(speechConfirmationTimer);
          }
          speechConfirmationTimer = window.setTimeout(() => {
            if (currentState === "vad_listening") {
              switchFromVADToWebRTC();
            }
          }, SPEECH_CONFIRMATION_THRESHOLD);
        },
        onSpeechEnd: () => {
          console.log("VAD detected speech end");
          // Cancel pending switch if speech was too brief
          if (speechConfirmationTimer) {
            clearTimeout(speechConfirmationTimer);
            speechConfirmationTimer = null;
          }
        },
        stream: mediaStream,
      });

      vad.start();
      currentState = "vad_listening";
      statusMessage = "Listening for speech...";
      isMicOn = vad.listening;
    } catch (error: any) {
      console.error("Error starting VAD:", error);
      currentState = "error";
      statusMessage = `VAD Error: ${error.message}`;
      // Fallback: allow manual activation only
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

  async function toggleMic() {
    if (isMicOn) {
      stopMic();
    } else {
      await startVAD();
    }
  }

  const micToggle = new Toggle({
    value: () => isMicOn,
    onValueChange: () => toggleMic(),
  });

  // Cleanup on component destroy
  onMount(() => {
    return () => {
      stopMic();
    };
  });

  if (ENABLED_BY_DEFAULT) {
    onMount(async () => {
      try {
        // await startVAD(); // Uncomment to auto-start
      } catch (err) {
        console.error(`Could not record microphone: ${err}`);
        alert(`Could not record microphone: ${err}`);
      }
    });
  }
</script>

<main class="p-8 max-w-md mx-auto">
  <div class="text-center space-y-4">
    <!-- Main microphone button with state-based styling -->
    <button
      {...micToggle.trigger}
      class={`p-4 rounded-full transition-all duration-200 ${getStatusColor()} ${
        currentState === "webrtc_connecting" ? "animate-pulse" : ""
      }`}
      disabled={currentState === "webrtc_connecting"}
    >
      <Fa
        icon={isMicOn ? faMicrophone : faMicrophoneSlash}
        size="3x"
        class="text-white"
      />
    </button>

    <!-- Status display -->
    <div class="space-y-2">
      <div class="text-sm font-semibold">
        Status: {currentState.replace("_", " ").toUpperCase()}
      </div>
      {#if statusMessage}
        <div class="text-xs text-gray-600 bg-gray-100 px-3 py-2 rounded">
          {statusMessage}
        </div>
      {/if}
    </div>

    <!-- Debug info -->
    <div class="text-xs text-gray-500 space-y-1">
      <div>VAD: {vad ? "Active" : "Inactive"}</div>
      <div>WebRTC: {peerConnection ? "Connected" : "Disconnected"}</div>
      <div>Media Stream: {mediaStream ? "Active" : "Inactive"}</div>
    </div>
  </div>
</main>
