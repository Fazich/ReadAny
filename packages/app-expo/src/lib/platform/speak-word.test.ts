import { setPlatformService } from "@readany/core/services";
import { clearWordPronunciationCache } from "@readany/core/tts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExpoPlatformService } from "./expo-platform-service";
import { speakEnglishWord, stopSpeakingWord } from "./speak-word";

const { createSound, edgeAudio, files, deleteFile, synthesize, getVoices } = vi.hoisted(() => ({
  createSound: vi.fn(),
  edgeAudio: vi.fn(),
  files: new Map<string, Uint8Array>(),
  deleteFile: vi.fn(),
  synthesize: vi.fn(),
  getVoices: vi.fn(),
}));

vi.mock("@readany/core/tts/edge-tts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@readany/core/tts/edge-tts")>()),
  fetchEdgeTTSAudio: edgeAudio,
}));
vi.mock("expo-av", () => ({ Audio: { Sound: { createAsync: createSound } } }));
vi.mock("expo-file-system", () => ({
  Paths: { cache: "file:///cache" },
  File: class {
    uri: string;
    constructor(...segments: string[]) {
      this.uri = segments.join("/");
    }
    get exists() {
      return files.has(this.uri);
    }
    write(bytes: Uint8Array) {
      files.set(this.uri, bytes.slice());
    }
    delete() {
      files.delete(this.uri);
      deleteFile(this.uri);
    }
  },
}));
vi.mock("expo-clipboard", () => ({}));
vi.mock("expo-constants", () => ({ default: {} }));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-file-system/legacy", () => ({}));
vi.mock("expo-network", () => ({}));
vi.mock("expo-secure-store", () => ({}));
vi.mock("expo-sharing", () => ({}));
vi.mock("expo-speech", () => ({}));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("../../../modules/system-tts-synthesis", () => ({
  default: { synthesizeToFile: synthesize, getVoices },
  isSystemTtsSynthesisAvailable: () => true,
}));

type Status = { isLoaded: true; didJustFinish?: boolean } | { isLoaded: false; error?: string };

function makeSound() {
  let listener: ((status: Status) => void) | null = null;
  return {
    playAsync: vi.fn(async () => ({ isLoaded: true })),
    unloadAsync: vi.fn(async () => {}),
    setOnPlaybackStatusUpdate: vi.fn((callback: typeof listener) => {
      listener = callback;
    }),
    finish: () => listener?.({ isLoaded: true, didJustFinish: true }),
  };
}

function mp3(marker: number) {
  const bytes = new Uint8Array(128);
  bytes.set([0x49, 0x44, 0x33, marker]);
  return bytes;
}

function callbacks() {
  return { done: vi.fn(), error: vi.fn() };
}

let platform: ExpoPlatformService;

beforeEach(() => {
  clearWordPronunciationCache();
  files.clear();
  deleteFile.mockReset();
  createSound.mockReset();
  edgeAudio.mockReset().mockRejectedValue(new Error("offline"));
  synthesize.mockReset();
  getVoices.mockReset().mockResolvedValue([]);
  platform = new ExpoPlatformService();
  setPlatformService(platform);
});

afterEach(() => {
  stopSpeakingWord();
  vi.unstubAllGlobals();
});

it("plays the online MP3 from a cache file and deletes the file when playback completes", async () => {
  const http = vi.spyOn(platform, "fetch").mockResolvedValue(new Response(mp3(1)));
  const sound = makeSound();
  createSound.mockResolvedValue({ sound });
  const { done, error } = callbacks();
  const playing = speakEnglishWord("audio", done, error);
  await vi.waitFor(() => expect(sound.playAsync).toHaveBeenCalledOnce());
  const { uri } = createSound.mock.calls[0][0];
  expect(uri).toMatch(/^file:\/\/\/cache\/wordwise_word_\d+_\d+\.mp3$/);
  expect(files.get(uri)).toEqual(mp3(1));
  expect(done).not.toHaveBeenCalled();
  sound.finish();
  await playing;
  expect(done).toHaveBeenCalledOnce();
  expect(error).not.toHaveBeenCalled();
  expect(sound.unloadAsync).toHaveBeenCalledOnce();
  expect(deleteFile).toHaveBeenCalledExactlyOnceWith(uri);
  expect(files.size).toBe(0);
  expect(http).toHaveBeenCalledOnce();
});

it.each(["create", "play"])(
  "cleans up and tries Edge when Youdao fails during %s",
  async (stage) => {
    vi.spyOn(platform, "fetch").mockResolvedValue(new Response(mp3(1)));
    edgeAudio.mockResolvedValue(mp3(2).buffer);
    const decoderError = new Error("decoder rejected MP3");
    const rejectedSound = makeSound();
    if (stage === "create") createSound.mockRejectedValueOnce(decoderError);
    else {
      rejectedSound.playAsync.mockRejectedValueOnce(decoderError);
      createSound.mockResolvedValueOnce({ sound: rejectedSound });
    }
    const sound = makeSound();
    createSound.mockImplementationOnce(async ({ uri }) => {
      expect(deleteFile).toHaveBeenCalledOnce();
      expect(files.get(uri)).toEqual(mp3(2));
      return { sound };
    });

    const { done, error } = callbacks();
    const playing = speakEnglishWord(`corrupt ${stage}`, done, error);
    await vi.waitFor(() => expect(sound.playAsync).toHaveBeenCalledOnce());
    sound.finish();
    await playing;
    expect(edgeAudio).toHaveBeenCalledExactlyOnceWith(
      { text: `corrupt ${stage}`, voice: "en-US-AriaNeural", lang: "en-US", rate: 1.0, pitch: 1.0 },
      expect.objectContaining({ timeoutMs: 3_500, signal: expect.any(AbortSignal) }),
    );
    expect(deleteFile).toHaveBeenCalledTimes(2);
    expect(rejectedSound.unloadAsync).toHaveBeenCalledTimes(stage === "play" ? 1 : 0);
    expect(done).toHaveBeenCalledOnce();
    expect(error).not.toHaveBeenCalled();
  },
);

it("uses the offline American system voice at natural speed when both online sources fail", async () => {
  vi.spyOn(platform, "fetch").mockRejectedValue(new Error("offline"));
  getVoices.mockResolvedValue([
    { identifier: "network", name: "Samantha Premium", language: "en-US", localService: false },
    {
      identifier: "british",
      name: "British",
      language: "en-GB",
      quality: "Enhanced",
      localService: true,
    },
    { identifier: "american", name: "American", language: "en-US", localService: true },
  ]);
  const uri = "file:///cache/system.wav";
  synthesize.mockImplementation(async () => {
    files.set(uri, new Uint8Array([0]));
    return uri;
  });
  const sound = makeSound();
  createSound.mockResolvedValue({ sound });
  const { done, error } = callbacks();
  const playing = speakEnglishWord("offline", done, error);
  await vi.waitFor(() => expect(sound.playAsync).toHaveBeenCalledOnce());
  expect(synthesize).toHaveBeenCalledExactlyOnceWith("offline", {
    rate: 1.0,
    language: "en-US",
    voice: "american",
  });
  sound.finish();
  await playing;
  expect(done).toHaveBeenCalledOnce();
  expect(error).not.toHaveBeenCalled();
  expect(deleteFile).toHaveBeenCalledExactlyOnceWith(uri);
});

it.each([false, true])(
  "cleans a sound that loads after cancellation (replacement: %s)",
  async (replace) => {
    vi.spyOn(platform, "fetch").mockImplementation(async () => new Response(mp3(1)));
    const oldSound = makeSound();
    const pending = Promise.withResolvers<{ sound: typeof oldSound }>();
    const newSound = makeSound();
    createSound.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ sound: newSound });
    const previous = callbacks();
    const oldRequest = speakEnglishWord("late sound", previous.done, previous.error);
    await vi.waitFor(() => expect(createSound).toHaveBeenCalledOnce());
    const oldUri = createSound.mock.calls[0][0].uri;
    expect(files.has(oldUri)).toBe(true);
    const next = callbacks();
    if (!replace) stopSpeakingWord();
    const newRequest = replace ? speakEnglishWord("new sound", next.done, next.error) : undefined;
    if (replace) await vi.waitFor(() => expect(newSound.playAsync).toHaveBeenCalledOnce());

    pending.resolve({ sound: oldSound });
    await oldRequest;
    expect(oldSound.unloadAsync).toHaveBeenCalledOnce();
    expect(oldSound.playAsync).not.toHaveBeenCalled();
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith(oldUri);
    expect(previous.done).not.toHaveBeenCalled();
    expect(previous.error).not.toHaveBeenCalled();
    if (newRequest) {
      expect(files.size).toBe(1);
      newSound.finish();
      await newRequest;
      expect(next.done).toHaveBeenCalledOnce();
    }
    expect(files.size).toBe(0);
  },
);

describe("XHR cancellation", () => {
  it("aborts the real XHR adapter when the user stops a download", async () => {
    const xhr = { open: vi.fn(), send: vi.fn(), abort: vi.fn() };
    vi.stubGlobal(
      "XMLHttpRequest",
      class {
        open = xhr.open;
        send = xhr.send;
        abort = xhr.abort;
      },
    );
    const { done, error } = callbacks();
    const playing = speakEnglishWord("abort download", done, error);
    expect(xhr.send).toHaveBeenCalledOnce();
    stopSpeakingWord();
    expect(xhr.abort).toHaveBeenCalledOnce();
    await playing;
    expect(edgeAudio).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("rejects an already-aborted request before constructing XHR", async () => {
    const createXhr = vi.fn();
    vi.stubGlobal("XMLHttpRequest", createXhr);
    const controller = new AbortController();
    controller.abort();
    await expect(
      platform.fetch("https://example.test", { signal: controller.signal }),
    ).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(createXhr).not.toHaveBeenCalled();
  });
});
