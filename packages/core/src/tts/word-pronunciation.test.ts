import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchOptions, IWebSocket } from "../services/platform";
import { fetchEdgeTTSAudio } from "./edge-tts";
import {
  type PlayWordMp3Result,
  clearWordPronunciationCache,
  isValidMp3Audio,
  pronounceEnglishWord,
  selectBestEnglishSystemVoice,
} from "./word-pronunciation";

const { fetchAudio, connect } = vi.hoisted(() => ({
  fetchAudio: vi.fn<(url: string, options?: FetchOptions) => Promise<Response>>(),
  connect: vi.fn<() => Promise<IWebSocket>>(),
}));
vi.mock("../services/platform", () => ({
  getPlatformService: () => ({ fetch: fetchAudio, createWebSocket: connect }),
}));

function mp3(marker = 0, size = 128) {
  const bytes = new Uint8Array(size);
  bytes.set([0x49, 0x44, 0x33, marker]);
  return bytes.buffer;
}

function response(marker = 1, contentType?: string) {
  return new Response(mp3(marker), {
    headers: contentType ? { "content-type": contentType } : undefined,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function socket(audio?: ArrayBuffer) {
  let onMessage: (data: string | ArrayBuffer) => void;
  const ws = {
    close: vi.fn(),
    send: vi.fn((data: string | ArrayBuffer) => {
      if (!audio || typeof data !== "string" || !data.includes("Path: ssml")) return;
      const frame = new Uint8Array(2 + audio.byteLength);
      frame.set(new Uint8Array(audio), 2);
      onMessage(frame.buffer);
      onMessage("Path:turn.end\r\n\r\n");
    }),
    onMessage(handler: typeof onMessage) {
      onMessage = handler;
    },
    onClose: vi.fn(),
    onError: vi.fn(),
  } satisfies IWebSocket;
  return ws;
}

function players() {
  return {
    playMp3: vi
      .fn<(_audio: ArrayBuffer) => Promise<PlayWordMp3Result>>()
      .mockResolvedValue("played"),
    playSystem: vi.fn(async () => true),
  };
}

beforeEach(() => {
  clearWordPronunciationCache();
  fetchAudio.mockReset().mockImplementation(async () => response());
  connect.mockReset().mockRejectedValue(new Error("offline"));
});

afterEach(() => {
  vi.useRealTimers();
});

it("requires 128 bytes and either ID3 or MPEG sync magic bytes", () => {
  expect(isValidMp3Audio(mp3())).toBe(true);
  expect(isValidMp3Audio(mp3(0, 127))).toBe(false);
  const bytes = new Uint8Array(128);
  expect(isValidMp3Audio(bytes.buffer)).toBe(false);
  bytes.set([0xff, 0xdf]);
  expect(isValidMp3Audio(bytes.buffer)).toBe(false);
  bytes[1] = 0xe0;
  expect(isValidMp3Audio(bytes.buffer)).toBe(true);
});

it("caches only verified playback, normalizes keys, and gives players an independent copy", async () => {
  const options = players();
  const playback = deferred<PlayWordMp3Result>();
  options.playMp3.mockReturnValueOnce(playback.promise).mockImplementation(async (audio) => {
    new Uint8Array(audio)[0] = 0;
    return "played";
  });
  const first = pronounceEnglishWord("  Café  ", options);
  await vi.waitFor(() => expect(options.playMp3).toHaveBeenCalledOnce());
  expect(await pronounceEnglishWord("café", options)).toBe("played");
  expect(fetchAudio).toHaveBeenCalledTimes(2);
  playback.resolve("played");
  expect(await first).toBe("played");
  expect(await pronounceEnglishWord("CAFÉ", options)).toBe("played");
  expect(options.playMp3).toHaveBeenLastCalledWith(expect.any(ArrayBuffer));
  expect(fetchAudio).toHaveBeenCalledTimes(2);
  expect(fetchAudio).toHaveBeenNthCalledWith(
    1,
    "https://dict.youdao.com/dictvoice?audio=Caf%C3%A9&type=2",
    expect.objectContaining({ method: "GET", responseType: "arraybuffer", timeoutMs: 2_500 }),
  );
  options.playMp3.mockImplementation(async (audio) => {
    expect(isValidMp3Audio(audio)).toBe(true);
    return "played";
  });
  await expect(pronounceEnglishWord("café", options)).resolves.toBe("played");
});

it("keeps 64 entries, refreshes recency, and evicts a rejected cache hit", async () => {
  const options = players();
  for (let index = 0; index < 64; index++) await pronounceEnglishWord(`cache-${index}`, options);
  await pronounceEnglishWord("cache-0", options);
  await pronounceEnglishWord("cache-64", options);
  await pronounceEnglishWord("cache-0", options);
  expect(fetchAudio).toHaveBeenCalledTimes(65);
  await pronounceEnglishWord("cache-1", options);
  expect(fetchAudio).toHaveBeenCalledTimes(66);

  options.playMp3.mockResolvedValueOnce("invalid_audio");
  fetchAudio.mockRejectedValueOnce(new Error("offline"));
  await pronounceEnglishWord("cache-0", options);
  expect(options.playSystem).toHaveBeenCalledOnce();
  await pronounceEnglishWord("cache-0", options);
  expect(fetchAudio).toHaveBeenCalledTimes(68);
});

it("replaces a Youdao clip rejected by the decoder with verified Edge audio", async () => {
  connect.mockResolvedValue(socket(mp3(2)));
  const options = players();
  options.playMp3.mockResolvedValueOnce("invalid_audio");

  await expect(pronounceEnglishWord("decoder", options)).resolves.toBe("played");
  expect(options.playMp3).toHaveBeenNthCalledWith(1, mp3(1));
  expect(options.playMp3).toHaveBeenNthCalledWith(2, mp3(2));
  await expect(pronounceEnglishWord("decoder", options)).resolves.toBe("played");
  expect(options.playMp3).toHaveBeenLastCalledWith(mp3(2));
  expect(fetchAudio).toHaveBeenCalledOnce();
  expect(connect).toHaveBeenCalledOnce();
  expect(options.playSystem).not.toHaveBeenCalled();
});

it.each([
  { failure: "MP3 validation", invalid: mp3(2, 127), failsValidation: true },
  { failure: "decoding", invalid: mp3(2), failsValidation: false },
])("refetches Edge audio after failed $failure", async ({ failure, invalid, failsValidation }) => {
  fetchAudio.mockRejectedValue(new Error("Youdao offline"));
  const fresh = mp3(3);
  connect.mockResolvedValueOnce(socket(invalid)).mockResolvedValueOnce(socket(fresh));
  const options = players();
  if (!failsValidation) options.playMp3.mockResolvedValueOnce("invalid_audio");
  const word = `Edge rejected by ${failure}`;

  await expect(pronounceEnglishWord(word, options)).resolves.toBe("played");
  expect(options.playSystem).toHaveBeenCalledOnce();
  if (failsValidation) expect(options.playMp3).not.toHaveBeenCalled();
  else expect(options.playMp3).toHaveBeenCalledExactlyOnceWith(invalid);

  await expect(pronounceEnglishWord(word, options)).resolves.toBe("played");
  expect(connect).toHaveBeenCalledTimes(2);
  expect(options.playMp3).toHaveBeenLastCalledWith(fresh);
  expect(options.playSystem).toHaveBeenCalledOnce();
});

it.each(["text/plain", "application/json; charset=utf-8"])(
  "rejects a %s response",
  async (mime) => {
    fetchAudio.mockImplementation(async () => response(1, mime));
    connect.mockResolvedValue(socket(mp3(2)));
    const options = players();
    await expect(pronounceEnglishWord(`mime ${mime}`, options)).resolves.toBe("played");
    expect(options.playMp3).toHaveBeenCalledExactlyOnceWith(mp3(2));
  },
);

it("aborts a timed-out Youdao download and plays Edge instead", async () => {
  vi.useFakeTimers();
  fetchAudio.mockImplementation(() => new Promise(() => {}));
  connect.mockResolvedValue(socket(mp3(2)));
  const options = players();
  const playing = pronounceEnglishWord("slow download", options);
  expect(connect).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2_500);
  await expect(playing).resolves.toBe("played");
  expect(fetchAudio.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(options.playMp3).toHaveBeenCalledExactlyOnceWith(mp3(2));
});

it("skips Edge when MP3 playback is unavailable and surfaces system failure", async () => {
  const options = players();
  options.playMp3.mockResolvedValue("unavailable");
  options.playSystem.mockResolvedValue(false);
  await expect(pronounceEnglishWord("unavailable", options)).resolves.toBe("failed");
  expect(connect).not.toHaveBeenCalled();
  expect(options.playSystem).toHaveBeenCalledOnce();
});

it("tries the system voice when both online sources fail", async () => {
  fetchAudio.mockRejectedValue(new Error("offline"));
  const options = players();
  await expect(pronounceEnglishWord("offline", options)).resolves.toBe("played");
  expect(connect).toHaveBeenCalledOnce();
  expect(options.playMp3).not.toHaveBeenCalled();
  expect(options.playSystem).toHaveBeenCalledOnce();
});

it("propagates user abort to Youdao and stops the fallback chain", async () => {
  const controller = new AbortController();
  const abortRequest = vi.fn();
  fetchAudio.mockImplementation((_url, options) => {
    options?.signal?.addEventListener("abort", abortRequest);
    return new Promise(() => {});
  });
  const options = players();
  const playing = pronounceEnglishWord("abort download", { ...options, signal: controller.signal });
  controller.abort();
  await expect(playing).resolves.toBe("aborted");
  expect(abortRequest).toHaveBeenCalledOnce();
  expect(connect).not.toHaveBeenCalled();
  expect(options.playSystem).not.toHaveBeenCalled();
});

it("closes an active Edge connection on abort and immediately allows a fresh request", async () => {
  const controller = new AbortController();
  const ws = socket();
  const retry = socket(mp3(2));
  fetchAudio.mockRejectedValue(new Error("offline"));
  connect.mockResolvedValueOnce(ws).mockResolvedValueOnce(retry);
  const options = players();
  const playing = pronounceEnglishWord("abort socket", { ...options, signal: controller.signal });
  await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(2));
  controller.abort();
  expect(ws.close).toHaveBeenCalledOnce();
  await expect(playing).resolves.toBe("aborted");
  expect(options.playSystem).not.toHaveBeenCalled();
  await expect(pronounceEnglishWord("abort socket", options)).resolves.toBe("played");
  expect(retry.send).toHaveBeenCalledTimes(2);
});

it.each(["abort", "timeout"])(
  "closes a late Edge handshake after %s without sending frames",
  async (reason) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const handshake = deferred<IWebSocket>();
    const ws = socket();
    connect.mockReturnValueOnce(handshake.promise);
    const playing = fetchEdgeTTSAudio(
      { text: `late ${reason}`, voice: "en-US-AriaNeural", lang: "en-US", rate: 1, pitch: 1 },
      { signal: controller.signal, timeoutMs: 3_500 },
    );
    const result = expect(playing).rejects.toMatchObject(
      reason === "abort"
        ? { name: "AbortError" }
        : { message: expect.stringContaining("timeout (3.5s)") },
    );
    if (reason === "abort") controller.abort();
    else await vi.advanceTimersByTimeAsync(3_500);
    await result;
    handshake.resolve(ws);
    await Promise.resolve();
    expect(ws.close).toHaveBeenCalledOnce();
    expect(ws.send).not.toHaveBeenCalled();
  },
);

it("rejects a pre-aborted request even when Edge audio is cached", async () => {
  const payload = {
    text: "cached audiobook abort",
    voice: "en-US-AriaNeural",
    lang: "en-US",
    rate: 1,
    pitch: 1,
  };
  const cached = mp3(2);
  connect.mockResolvedValueOnce(socket(cached));
  await expect(fetchEdgeTTSAudio(payload)).resolves.toEqual(cached);
  const controller = new AbortController();
  controller.abort();

  await expect(fetchEdgeTTSAudio(payload, { signal: controller.signal })).rejects.toMatchObject({
    name: "AbortError",
  });
  await expect(fetchEdgeTTSAudio(payload)).resolves.toEqual(cached);
  expect(connect).toHaveBeenCalledOnce();
});

it("bypasses a populated Edge cache and leaves the audiobook audio intact", async () => {
  const payload = {
    text: "cached audiobook bypass",
    voice: "en-US-AriaNeural",
    lang: "en-US",
    rate: 1,
    pitch: 1,
  };
  const cached = mp3(2);
  const uncached = mp3(3);
  connect.mockResolvedValueOnce(socket(cached)).mockResolvedValueOnce(socket(uncached));

  await expect(fetchEdgeTTSAudio(payload, { cache: true })).resolves.toEqual(cached);
  await expect(fetchEdgeTTSAudio(payload, { cache: false })).resolves.toEqual(uncached);
  await expect(fetchEdgeTTSAudio(payload)).resolves.toEqual(cached);
  expect(connect).toHaveBeenCalledTimes(2);
});

it("keeps audiobook in-flight deduplication separate from deadline-bound requests", async () => {
  vi.useFakeTimers();
  const payload = {
    text: "shared audiobook",
    voice: "en-US-AriaNeural",
    lang: "en-US",
    rate: 1,
    pitch: 1,
  };
  const ws = socket();
  connect.mockResolvedValue(ws);
  const first = fetchEdgeTTSAudio(payload);
  const second = fetchEdgeTTSAudio(payload);
  const limited = fetchEdgeTTSAudio(payload, { timeoutMs: 3_500 });
  const limitedOutcome = expect(limited).rejects.toThrow("timeout (3.5s)");
  const audiobookOutcomes = Promise.all([
    expect(first).rejects.toThrow("timeout (30s)"),
    expect(second).rejects.toThrow("timeout (30s)"),
  ]);
  expect(connect).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(3_500);
  await limitedOutcome;
  expect(ws.close).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(26_500);
  await audiobookOutcomes;
  expect(ws.close).toHaveBeenCalledTimes(2);
});

describe("selectBestEnglishSystemVoice", () => {
  const novelty = { name: "Fred", lang: "en-US", isDefault: true };
  const network = { name: "Samantha Premium", lang: "en-US", localService: false };
  const british = { name: "Enhanced", lang: "en_GB", localService: true };
  const american = { name: "Basic", lang: "en-US" };
  const better = { name: "Samantha Enhanced", lang: "en-US", localService: true };

  it("prioritizes non-novelty, then offline, then locale, then quality", () => {
    expect(selectBestEnglishSystemVoice([novelty, network])).toBe(network);
    expect(selectBestEnglishSystemVoice([network, british])).toBe(british);
    expect(selectBestEnglishSystemVoice([british, american])).toBe(american);
    expect(selectBestEnglishSystemVoice([american, better])).toBe(better);
  });

  it("uses a default voice as the tie-breaker and keeps a last-resort English voice", () => {
    const defaultVoice = { ...american, isDefault: true };
    expect(selectBestEnglishSystemVoice([american, defaultVoice])).toBe(defaultVoice);
    expect(selectBestEnglishSystemVoice([novelty])).toBe(novelty);
    expect(selectBestEnglishSystemVoice([{ lang: "fr-FR" }, { lang: "eng" }])).toBeUndefined();
  });
});
