import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

function read(name) {
  return readFileSync(new URL(name, import.meta.url));
}

// The six desktop examples are raw mono PCM. Keep a single source of truth.
function wrapPcm(pcm) {
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24000, 24);
  header.writeUInt32LE(48000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function loadClips() {
  const clips = new Map();
  const samples = JSON.parse(read("./audio/stella.json"));
  if (Object.keys(samples).length !== 27) throw Error("Expected 27 Stella recordings");
  for (const [text, { file, pcm }] of Object.entries(samples)) {
    const bytes = read("./audio/" + file);
    const data = bytes.subarray(44);
    if (!wrapPcm(data).equals(bytes) || createHash("sha256").update(data).digest("hex") !== pcm)
      throw Error("Unexpected Stella recording: " + file);
    clips.set(text, bytes);
  }
  for (const id of ["word", "word-ja", "word-ko", "sentence", "sentence-ja", "sentence-ko"]) {
    const base = "../src/assets/preview/" + id;
    clips.set(
      read(base + ".txt")
        .toString()
        .trim(),
      wrapPcm(read(base + ".pcm")),
    );
  }
  return clips;
}
