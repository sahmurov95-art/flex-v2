/**
 * Marks AI-generated images in a machine-readable way (EU AI Act art. 50 transparency):
 * an XMP packet with IPTC DigitalSourceType = trainedAlgorithmicMedia (the standard "made by AI" flag
 * that Google, Adobe and social networks read), plus a plain "AI-generated with Flex" comment.
 * PNG → iTXt + tEXt chunks after IHDR. JPEG → APP1 (XMP) + COM segments after SOI. Other formats unchanged.
 * Gemini images and Veo videos also carry Google's invisible SynthID watermark.
 */
const SOURCE_TYPE = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";
const NOTE = "AI-generated with Flex (flexmind.app)";

const XMP = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" Iptc4xmpExt:DigitalSourceType="${SOURCE_TYPE}" xmp:CreatorTool="Flex (flexmind.app)"><dc:description><rdf:Alt><rdf:li xml:lang="x-default">${NOTE}</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="r"?>`;

let crcTable: Uint32Array | null = null;
function crc32(buf: Buffer): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function markPng(buf: Buffer): Buffer {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG) || buf.toString("latin1", 12, 16) !== "IHDR") return buf;
  const ihdrEnd = 8 + 12 + buf.readUInt32BE(8); // signature + length/type/crc + data
  // iTXt: keyword \0 compression-flag(0) method(0) language \0 translated-keyword \0 text
  const itxt = Buffer.concat([Buffer.from("XML:com.adobe.xmp\0\0\0\0\0", "latin1"), Buffer.from(XMP, "utf8")]);
  const text = Buffer.from(`Comment\0${NOTE}`, "latin1");
  return Buffer.concat([buf.subarray(0, ihdrEnd), pngChunk("iTXt", itxt), pngChunk("tEXt", text), buf.subarray(ihdrEnd)]);
}

function jpegSegment(marker: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

function markJpeg(buf: Buffer): Buffer {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return buf;
  const xmp = Buffer.concat([Buffer.from("http://ns.adobe.com/xap/1.0/\0", "latin1"), Buffer.from(XMP, "utf8")]);
  if (xmp.length > 65000) return buf;
  // Keep APP0 (JFIF) first if present, then our segments.
  let at = 2;
  if (buf[2] === 0xff && buf[3] === 0xe0) at = 4 + buf.readUInt16BE(4);
  return Buffer.concat([buf.subarray(0, at), jpegSegment(0xe1, xmp), jpegSegment(0xfe, Buffer.from(NOTE, "latin1")), buf.subarray(at)]);
}

/** Returns base64 of the marked image (or the input unchanged for formats we don't mark). */
export function markAiGenerated(mimeType: string, base64: string): string {
  try {
    const buf = Buffer.from(base64, "base64");
    const out = mimeType === "image/png" ? markPng(buf) : mimeType === "image/jpeg" ? markJpeg(buf) : buf;
    return out === buf ? base64 : out.toString("base64");
  } catch {
    return base64; // never block a result because of metadata
  }
}
