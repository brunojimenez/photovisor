import { describe, expect, it } from "vitest";
import { ffmpegSourceUrl } from "../ffmpegStatus";

describe("código fuente de FFmpeg", () => {
  it("apunta al tarball de la versión exacta", () => {
    expect(ffmpegSourceUrl("9.0.2-full_build-www.gyan.dev")).toBe("https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz");
    expect(ffmpegSourceUrl("7.1")).toBe("https://ffmpeg.org/releases/ffmpeg-7.1.tar.xz");
  });

  it("sin versión reconocible, la página de descargas", () => {
    expect(ffmpegSourceUrl("2026-11-02-git-abc123")).toBe("https://ffmpeg.org/download.html");
    expect(ffmpegSourceUrl("")).toBe("https://ffmpeg.org/download.html");
  });
});
