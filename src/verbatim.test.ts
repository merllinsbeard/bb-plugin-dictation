import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import plugin from "../server.js";

let codexDir = "";

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (codexDir) {
    await rm(codexDir, { recursive: true, force: true });
    codexDir = "";
  }
});

async function stubCodexAuth(): Promise<void> {
  const base = join(process.cwd(), "node_modules", ".cache");
  await mkdir(base, { recursive: true });
  codexDir = await mkdtemp(join(base, "verbatim-codex-"));
  const header = Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString("base64url");
  await writeFile(
    join(codexDir, "auth.json"),
    JSON.stringify({
      auth_mode: "chatgpt",
      tokens: { access_token: `${header}.${payload}.sig`, account_id: "acct_verbatim" },
    }),
  );
  vi.stubEnv("CODEX_HOME", codexDir);
}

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
  await stubCodexAuth();
  const requests: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    requests.push({ url: String(url), body: init?.body });
    if (String(url).endsWith("/audio/transcriptions")) return Response.json({ text: "ну короче это черновик" });
    return new Response(
      'data: {"type":"response.output_text.delta","delta":"Ну, короче, это черновик."}\n\ndata: [DONE]\n',
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );
  });
  const { bb, harness } = createFakePluginHost({ pluginId: "dictation", experimental_hostEntry: false });
  plugin(bb);
  await harness.setSettings({ openrouterApiKey: "test-key", saveHistory: false });
  const openrouter = harness.registrations.aiServiceRegistrations.find(({ id }) => id === "openrouter");
  const text = await openrouter?.transcribe?.(tone(), { signal: new AbortController().signal, hint });
  await harness.dispose();
  const audio = requests.find(({ url }) => url.endsWith("/audio/transcriptions"))?.body as FormData;
  return { text, prompt: audio.get("prompt"), edited: requests.some(({ url }) => url.endsWith("/codex/responses")) };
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
