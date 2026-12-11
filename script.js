document.addEventListener("DOMContentLoaded", () => {
  const canvas = document.getElementById("videoCanvas");
  const ctx = canvas ? canvas.getContext("2d") : null;
  const statusLog = document.getElementById("statusLog");
  const generateBtn = document.getElementById("generateBtn");
  const stopBtn = document.getElementById("stopBtn");
  const voiceSelect = document.getElementById("voiceSelect");
  const storyPromptEl = document.getElementById("storyPrompt");
  const durationInputEl = document.getElementById("durationInput");
  const languageSelectEl = document.getElementById("languageSelect");
  const visualStyleSelectEl = document.getElementById("visualStyleSelect");
  const scriptProviderSelectEl = document.getElementById("scriptProviderSelect");
  const scriptModelInputEl = document.getElementById("scriptModelInput");
  const geminiKeyEl = document.getElementById("geminiKey");
  const openaiKeyEl = document.getElementById("openaiKey");
  const openrouterKeyEl = document.getElementById("openrouterKey");
  const groqKeyEl = document.getElementById("groqKey");
  const elevenKeyEl = document.getElementById("elevenKey");
  const planPreviewEl = document.getElementById("planPreview");
  const characterTextEl = document.getElementById("characterText");
  const sceneListEl = document.getElementById("sceneList");
  const exportBoxEl = document.getElementById("exportBox");
  const outputVideoEl = document.getElementById("outputVideo");
  const downloadLinkEl = document.getElementById("downloadLink");

  let isCancelled = false;
  let activeRecorder = null;

  function setStatus(msg) {
    if (statusLog) {
      statusLog.textContent = msg;
    }
  }

  function cleanKey(val) {
    return String(val || "").replace(/^["']|["']$/g, "").trim();
  }

  function loadVoices() {
    if (!voiceSelect || !("speechSynthesis" in window)) return;
    const voices = window.speechSynthesis.getVoices() || [];
    voiceSelect.innerHTML = voices.length
      ? voices.map((v, idx) => `<option value="${idx}">${v.name} (${v.lang})</option>`).join("")
      : `<option value="">Default System Voice</option>`;
  }

  if ("speechSynthesis" in window) {
    window.speechSynthesis.onvoiceschanged = loadVoices;
  }
  loadVoices();

  function safeCancelSpeech() {
    try {
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    } catch (_) {
      // Ignore speech synthesis errors
    }
  }

  function speakBrowserLine(text, lang) {
    try {
      if (!("speechSynthesis" in window)) return;
      safeCancelSpeech();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = lang;
      const voices = window.speechSynthesis.getVoices() || [];
      const idx = voiceSelect ? Number(voiceSelect.value) : -1;
      if (!Number.isNaN(idx) && voices[idx]) {
        utter.voice = voices[idx];
      }
      utter.rate = 1.02;
      window.speechSynthesis.speak(utter);
    } catch (_) {
      // Continue rendering even if speech playback is unavailable
    }
  }

  function buildScriptPrompt(topic, totalSeconds, sceneCount, secPerScene, language, style) {
    return `Create a vertical 9:16 short story video script for YouTube Shorts and Instagram Reels.
Topic/Title: "${topic}"
Total Target Duration: ${totalSeconds} seconds (${sceneCount} scenes, ~${secPerScene}s each).
Language: ${language}.
Visual Style: ${style}.

Rules:
1. Define a strict, consistent "character_and_style" description (appearance, outfit, lighting, color palette) so the main character stays identical in every scene.
2. Write punchy spoken narration for each scene with a strong hook in Scene 1.
3. Return ONLY valid JSON with keys: "seo_title", "character_and_style", and "scenes" (array of { "scene_id", "duration", "narration", "visual_prompt" }).`;
  }

  function normalizePlan(rawPlan, totalSeconds, secPerScene, topic, style) {
    const fallbackChar = `A determined protagonist with expressive eyes and a signature jacket, ${style}`;
    const scenesArr = Array.isArray(rawPlan?.scenes) && rawPlan.scenes.length ? rawPlan.scenes : null;
    if (!scenesArr) {
      throw new Error("Model response missing scenes array");
    }

    const rawTotal =
      scenesArr.reduce((sum, s) => sum + (Number(s.duration) || secPerScene), 0) || totalSeconds;

    return {
      seo_title: rawPlan.seo_title || `${topic} #Shorts #Reels`,
      character_and_style: rawPlan.character_and_style || fallbackChar,
      scenes: scenesArr.map((s, i) => ({
        scene_id: i + 1,
        duration: +((((Number(s.duration) || secPerScene) / rawTotal) * totalSeconds)).toFixed(2),
        narration: String(s.narration || "").trim(),
        visual_prompt: String(s.visual_prompt || `${topic}, scene ${i + 1}`).trim()
      }))
    };
  }

  function buildOfflinePlan(topic, totalSeconds, sceneCount, secPerScene, style) {
    const character = `A determined protagonist with expressive eyes and a signature jacket, ${style}`;
    const templates = [
      `Nobody expected what "${topic}" would reveal when the moment finally arrived.`,
      `Every sign pointed toward a hidden turning point waiting just ahead.`,
      `With each step forward, the stakes grew higher and the mystery deepened.`,
      `At the critical crossroads, a single bold choice changed the entire path.`,
      `Suddenly, everything clicked into place with unmistakable clarity.`,
      `And that is how "${topic}" became an unforgettable story.`
    ];

    const scenes = [];
    for (let i = 0; i < sceneCount; i++) {
      scenes.push({
        scene_id: i + 1,
        duration: secPerScene,
        narration: templates[i % templates.length],
        visual_prompt: `${character}, scene ${i + 1} for ${topic}`
      });
    }

    return {
      seo_title: `${topic} #Shorts #Reels`,
      character_and_style: character,
      scenes
    };
  }

  async function resolveGeminiModel(k) {
    try {
      const listRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(k)}`
      );
      if (listRes.ok) {
        const listData = await listRes.json();
        const models = (listData.models || []).filter(
          (m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent")
        );
        const preferred =
          models.find((m) => /flash/i.test(m.name) && !/8b|lite|vision|image|audio/i.test(m.name)) ||
          models.find((m) => /flash|pro/i.test(m.name) && !/image|audio|embedding/i.test(m.name)) ||
          models[0];
        if (preferred?.name) return preferred.name.replace(/^models\//, "");
      }
    } catch (_) {
      // Use fallback model below
    }
    return "gemini-3.8-flash";
  }

  async function callGemini({ apiKey, modelOverride, prompt }) {
    const modelName = modelOverride || (await resolveGeminiModel(apiKey));
    setStatus(`1/4 Contacting Gemini (${modelName}) for script & character...`);

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                seo_title: { type: "STRING" },
                character_and_style: { type: "STRING" },
                scenes: {
                  type: "ARRAY",
                  items: {
                    type: "OBJECT",
                    properties: {
                      scene_id: { type: "INTEGER" },
                      duration: { type: "NUMBER" },
                      narration: { type: "STRING" },
                      visual_prompt: { type: "STRING" }
                    },
                    required: ["scene_id", "duration", "narration", "visual_prompt"]
                  }
                }
              },
              required: ["seo_title", "character_and_style", "scenes"]
            }
          }
        })
      }
    );

    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`HTTP ${res.status}: ${errBody.slice(0, 120)}`);
    }

    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) throw new Error("Empty response from Gemini");
    return JSON.parse(rawText);
  }

  async function callOpenAICompatible({ endpoint, apiKey, model, prompt }) {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: "You output strict, valid JSON only." },
          { role: "user", content: prompt }
        ]
      })
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 120)}`);
    }

    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) throw new Error("Empty response content");
    return JSON.parse(content);
  }

  function getProviderQueue(keys, selectedMode) {
    const all = [
      { id: "gemini", label: "Gemini", key: keys.gemini, defaultModel: "" },
      { id: "openai", label: "OpenAI", key: keys.openai, defaultModel: "gpt-4o-mini" },
      { id: "openrouter", label: "OpenRouter", key: keys.openrouter, defaultModel: "openrouter/free" },
      { id: "groq", label: "Groq", key: keys.groq, defaultModel: "llama-3.3-70b-versatile" }
    ];

    if (selectedMode && selectedMode !== "auto") {
      const chosen = all.find((p) => p.id === selectedMode);
      return chosen && chosen.key ? [chosen] : [];
    }
    return all.filter((p) => Boolean(p.key));
  }

  async function generateStoryPlan(topic, totalSeconds, language, style, keys, selectedMode, modelOverride) {
    const sceneCount = Math.max(3, Math.min(12, Math.round(totalSeconds / 6)));
    const secPerScene = +(totalSeconds / sceneCount).toFixed(2);
    const prompt = buildScriptPrompt(topic, totalSeconds, sceneCount, secPerScene, language, style);
    const queue = getProviderQueue(keys, selectedMode);

    for (const provider of queue) {
      try {
        const model = cleanKey(modelOverride) || provider.defaultModel;
        setStatus(`1/4 Generating script & character via ${provider.label}...`);

        let rawPlan;
        if (provider.id === "gemini") {
          rawPlan = await callGemini({ apiKey: provider.key, modelOverride: model, prompt });
        } else if (provider.id === "openai") {
          rawPlan = await callOpenAICompatible({
            endpoint: "https://api.openai.com/v1/chat/completions",
            apiKey: provider.key,
            model,
            prompt
          });
        } else if (provider.id === "openrouter") {
          rawPlan = await callOpenAICompatible({
            endpoint: "https://openrouter.ai/api/v1/chat/completions",
            apiKey: provider.key,
            model,
            prompt
          });
        } else if (provider.id === "groq") {
          rawPlan = await callOpenAICompatible({
            endpoint: "https://api.groq.com/openai/v1/chat/completions",
            apiKey: provider.key,
            model,
            prompt
          });
        }

        return normalizePlan(rawPlan, totalSeconds, secPerScene, topic, style);
      } catch (err) {
        console.warn(`${provider.label} failed:`, err);
        setStatus(`${provider.label} failed (${err.message}). Trying next option...`);
      }
    }

    return buildOfflinePlan(topic, totalSeconds, sceneCount, secPerScene, style);
  }

  function createProceduralBackdrop(sceneIndex) {
    const off = document.createElement("canvas");
    off.width = 1080;
    off.height = 1920;
    const octx = off.getContext("2d");
    if (!octx) return off;

    const palettes = [
      ["#0f172a", "#312e81", "#f59e0b"],
      ["#111827", "#065f46", "#34d399"],
      ["#1e1b4b", "#701a75", "#fb7185"],
      ["#090d16", "#1e3a8a", "#38bdf8"]
    ];
    const [c1, c2, accent] = palettes[sceneIndex % palettes.length];

    const grad = octx.createLinearGradient(0, 0, 1080, 1920);
    grad.addColorStop(0, c1);
    grad.addColorStop(0.65, c2);
    grad.addColorStop(1, "#05070c");
    octx.fillStyle = grad;
    octx.fillRect(0, 0, 1080, 1920);

    const orb = octx.createRadialGradient(540, 680, 40, 540, 680, 480);
    orb.addColorStop(0, `${accent}aa`);
    orb.addColorStop(1, "transparent");
    octx.fillStyle = orb;
    octx.fillRect(0, 0, 1080, 1920);

    octx.fillStyle = "rgba(5, 8, 15, 0.72)";
    octx.beginPath();
    octx.moveTo(0, 1450);
    octx.quadraticCurveTo(320, 1280 + (sceneIndex % 3) * 40, 640, 1410);
    octx.quadraticCurveTo(880, 1490, 1080, 1360);
    octx.lineTo(1080, 1920);
    octx.lineTo(0, 1920);
    octx.closePath();
    octx.fill();

    return off;
  }

  async function generateSceneImage(scene, characterAndStyle, sceneIndex) {
    const fullPrompt = `${characterAndStyle}. ${scene.visual_prompt}, vertical 9:16 composition`;
    const imageUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(fullPrompt)}?width=1080&height=1920&nologo=true&seed=${100 + sceneIndex}`;

    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      const timer = setTimeout(() => {
        resolve(createProceduralBackdrop(sceneIndex));
      }, 7000);

      img.onload = () => {
        clearTimeout(timer);
        resolve(img);
      };
      img.onerror = () => {
        clearTimeout(timer);
        resolve(createProceduralBackdrop(sceneIndex));
      };
      img.src = imageUrl;
    });
  }

  async function generateSceneAudio(text, elevenKey, audioCtx) {
    if (!elevenKey || !audioCtx) return null;
    try {
      const res = await fetch("https://api.elevenlabs.io/v1/text-to-speech/pNInz6obpgDQGcFmaJgB", {
        method: "POST",
        headers: {
          "xi-api-key": elevenKey,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          text,
          model_id: "eleven_multilingual_v2"
        })
      });
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      return await audioCtx.decodeAudioData(buf);
    } catch (_) {
      return null;
    }
  }

  function drawCaptionBox(text) {
    if (!ctx) return;
    const maxWidth = 920;
    const centerX = 540;
    const centerY = 1340;

    ctx.font = "bold 54px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";

    const words = String(text || "").split(/\s+/).filter(Boolean);
    const lines = [];
    let current = "";

    for (const word of words) {
      const test = current ? `${current} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && current) {
        lines.push(current);
        current = word;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
    if (!lines.length) return;

    const lineHeight = 68;
    const boxHeight = lines.length * lineHeight + 36;
    const boxTop = centerY - boxHeight / 2;

    ctx.fillStyle = "rgba(8, 12, 22, 0.72)";
    ctx.beginPath();
    ctx.roundRect(65, boxTop, 950, boxHeight, 22);
    ctx.fill();

    lines.forEach((line, idx) => {
      const lineY = boxTop + 58 + idx * lineHeight;
      ctx.lineWidth = 8;
      ctx.strokeStyle = "#000000";
      ctx.strokeText(line, centerX, lineY);
      ctx.fillStyle = "#fde047";
      ctx.fillText(line, centerX, lineY);
    });
  }

  async function renderAndRecordVideo(plan, visualAssets, audioBuffers, language, audioCtx, destStream) {
    if (!ctx || !canvas) {
      throw new Error("Canvas context unavailable");
    }

    const canRecord = typeof MediaRecorder !== "undefined" && typeof canvas.captureStream === "function";
    let recorder = null;
    let recordingDone = Promise.resolve(null);

    if (canRecord) {
      const videoStream = canvas.captureStream(30);
      const tracks = [...videoStream.getVideoTracks()];
      if (destStream && destStream.stream) {
        tracks.push(...destStream.stream.getAudioTracks());
      }
      const combinedStream = new MediaStream(tracks);

      const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9,opus")
        ? "video/webm;codecs=vp9,opus"
        : MediaRecorder.isTypeSupported("video/webm")
          ? "video/webm"
          : "";

      const chunks = [];
      recorder = mimeType
        ? new MediaRecorder(combinedStream, { mimeType, videoBitsPerSecond: 5_000_000 })
        : new MediaRecorder(combinedStream);

      activeRecorder = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      recordingDone = new Promise((resolve) => {
        recorder.onstop = () => {
          if (!chunks.length) return resolve(null);
          const blob = new Blob(chunks, { type: recorder.mimeType || "video/webm" });
          resolve(URL.createObjectURL(blob));
        };
      });

      recorder.start();
    }

    for (let i = 0; i < plan.scenes.length; i++) {
      if (isCancelled) break;
      const scene = plan.scenes[i];
      const asset = visualAssets[i];
      const audioBuf = audioBuffers[i];
      const durationMs = (audioBuf ? Math.max(scene.duration, audioBuf.duration) : scene.duration) * 1000;

      setStatus(`4/4 Rendering Scene ${i + 1}/${plan.scenes.length} (${(durationMs / 1000).toFixed(1)}s)...`);

      if (audioBuf && audioCtx && destStream) {
        const src = audioCtx.createBufferSource();
        src.buffer = audioBuf;
        src.connect(destStream);
        src.connect(audioCtx.destination);
        src.start();
      } else {
        speakBrowserLine(scene.narration, language);
      }

      const startTime = performance.now();
      await new Promise((resolve) => {
        function frame(now) {
          if (isCancelled) return resolve();
          const elapsed = now - startTime;
          const progress = Math.min(1, elapsed / durationMs);

          const scale = 1 + 0.09 * progress;
          const drawW = 1080 * scale;
          const drawH = 1920 * scale;
          const offsetX = (1080 - drawW) / 2;
          const offsetY = (1920 - drawH) / 2;

          ctx.clearRect(0, 0, 1080, 1920);
          ctx.drawImage(asset, offsetX, offsetY, drawW, drawH);

          const vig = ctx.createLinearGradient(0, 1050, 0, 1920);
          vig.addColorStop(0, "transparent");
          vig.addColorStop(1, "rgba(0, 0, 0, 0.78)");
          ctx.fillStyle = vig;
          ctx.fillRect(0, 1050, 1080, 870);

          drawCaptionBox(scene.narration);

          if (elapsed < durationMs) {
            requestAnimationFrame(frame);
          } else {
            resolve();
          }
        }
        requestAnimationFrame(frame);
      });
    }

    safeCancelSpeech();
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    }
    return await recordingDone;
  }

  if (generateBtn) {
    generateBtn.addEventListener("click", async () => {
      const topic = storyPromptEl ? storyPromptEl.value.trim() : "";
      if (!topic) {
        setStatus("Please enter a video title or description first.");
        return;
      }

      const rawSec = durationInputEl ? Number(durationInputEl.value) : 30;
      const totalSeconds = Math.max(10, Math.min(180, Number.isFinite(rawSec) && rawSec > 0 ? rawSec : 30));
      const language = languageSelectEl ? languageSelectEl.value : "en-US";
      const style = visualStyleSelectEl ? visualStyleSelectEl.value : "Cinematic dark fantasy, dramatic rim lighting, 8k";
      const keys = {
        gemini: cleanKey(geminiKeyEl ? geminiKeyEl.value : ""),
        openai: cleanKey(openaiKeyEl ? openaiKeyEl.value : ""),
        openrouter: cleanKey(openrouterKeyEl ? openrouterKeyEl.value : ""),
        groq: cleanKey(groqKeyEl ? groqKeyEl.value : "")
      };
      const selectedMode = scriptProviderSelectEl ? scriptProviderSelectEl.value : "auto";
      const modelOverride = scriptModelInputEl ? scriptModelInputEl.value : "";
      const elevenKey = cleanKey(elevenKeyEl ? elevenKeyEl.value : "");

      isCancelled = false;
      generateBtn.disabled = true;
      if (stopBtn) stopBtn.disabled = false;
      if (exportBoxEl) exportBoxEl.classList.add("hidden");

      let audioCtx = null;

      try {
        setStatus("1/4 Generating character profile & timed script...");
        const plan = await generateStoryPlan(
          topic,
          totalSeconds,
          language,
          style,
          keys,
          selectedMode,
          modelOverride
        );

        if (planPreviewEl) planPreviewEl.classList.remove("hidden");
        if (characterTextEl) characterTextEl.textContent = plan.character_and_style;
        if (sceneListEl) {
          sceneListEl.innerHTML = plan.scenes
            .map((s) => `<div class="scene-item"><strong>Scene ${s.scene_id} (${s.duration}s):</strong> ${s.narration}</div>`)
            .join("");
        }

        setStatus("2/4 Generating 9:16 scene visuals...");
        const visualAssets = [];
        for (let i = 0; i < plan.scenes.length; i++) {
          if (isCancelled) throw new Error("Stopped by user.");
          setStatus(`2/4 Generating visual ${i + 1} of ${plan.scenes.length}...`);
          visualAssets.push(await generateSceneImage(plan.scenes[i], plan.character_and_style, i));
        }

        setStatus("3/4 Preparing voiceover tracks...");
        let destStream = null;
        const audioBuffers = [];

        if (elevenKey) {
          const AudioContextClass = window.AudioContext || window.webkitAudioContext;
          if (AudioContextClass) {
            audioCtx = new AudioContextClass();
            destStream = audioCtx.createMediaStreamDestination();
            for (let i = 0; i < plan.scenes.length; i++) {
              if (isCancelled) throw new Error("Stopped by user.");
              audioBuffers.push(await generateSceneAudio(plan.scenes[i].narration, elevenKey, audioCtx));
            }
          }
        }

        const videoUrl = await renderAndRecordVideo(plan, visualAssets, audioBuffers, language, audioCtx, destStream);

        if (!isCancelled) {
          if (videoUrl && outputVideoEl && downloadLinkEl && exportBoxEl) {
            outputVideoEl.src = videoUrl;
            downloadLinkEl.href = videoUrl;
            exportBoxEl.classList.remove("hidden");
            setStatus(`Done! Created ${totalSeconds}s vertical video for Instagram Reels & YouTube Shorts.`);
          } else {
            setStatus("Preview finished (video recording not supported in this browser).");
          }
        }
      } catch (err) {
        setStatus(`Stopped or error: ${err && err.message ? err.message : "Unknown error"}`);
      } finally {
        safeCancelSpeech();
        if (audioCtx && typeof audioCtx.close === "function") {
          audioCtx.close().catch(() => {});
        }
        generateBtn.disabled = false;
        if (stopBtn) stopBtn.disabled = true;
        activeRecorder = null;
      }
    });
  }

  if (stopBtn) {
    stopBtn.addEventListener("click", () => {
      isCancelled = true;
      safeCancelSpeech();
      if (activeRecorder && activeRecorder.state !== "inactive") {
        try {
          activeRecorder.stop();
        } catch (_) {
          // Ignore recorder stop errors
        }
      }
      setStatus("Generation stopped.");
    });
  }
});
