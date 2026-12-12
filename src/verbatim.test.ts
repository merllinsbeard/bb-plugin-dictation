import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import plugin from "../server.js";

afterEach(() => vi.unstubAllGlobals());

function tone(): File {
  const samples = 8000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 16000)), 44 + i * 2);
  return new File([wav], "recording.wav", { type: "audio/wav" });
}

async function dictate(hint: string | null) {
  const requests: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    requests.push({ url: String(url), body: init?.body });
    if (String(url).endsWith("/audio/transcriptions")) return Response.json({ text: "ну короче это черновик" });
    return Response.json({ choices: [{ message: { content: "Ну, короче, это черновик." } }] });
  });
  const { bb, harness } = createFakePluginHost({ pluginId: "dictation", experimental_hostEntry: false });
  plugin(bb);
  await harness.setSettings({ openrouterApiKey: "test-key", saveHistory: false });
  const openrouter = harness.registrations.aiServiceRegistrations.find(({ id }) => id === "openrouter");
  const text = await openrouter?.transcribe?.(tone(), { signal: new AbortController().signal, hint });
  await harness.dispose();
  const audio = requests.find(({ url }) => url.endsWith("/audio/transcriptions"))?.body as FormData;
  return { text, prompt: audio.get("prompt"), edited: requests.some(({ url }) => url.endsWith("/chat/completions")) };
}

it("edits an ordinary dictation", async () => {
  expect(await dictate("Прошлый текст")).toEqual({
    text: "Ну, короче, это черновик.",
    prompt: "Прошлый текст",
    edited: true,
  });
});

it("gives the recognizer's own words to a caller that asks for them verbatim", async () => {
  // bb receives the prompt in a multipart form, where line breaks are CRLF.
  for (const lineBreak of ["\n", "\r\n"]) {
    expect(await dictate(`bb-dictation:verbatim${lineBreak}Прошлый текст`)).toEqual({
      text: "ну короче это черновик",
      prompt: "Прошлый текст",
      edited: false,
    });
  }
  expect(await dictate("bb-dictation:verbatim")).toEqual({ text: "ну короче это черновик", prompt: null, edited: false });
});
