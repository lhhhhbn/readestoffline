import { FontStyle } from '@/styles/fonts';
import { getUserLang } from './misc';

function parseUnicodeString(dataView: DataView, offset: number, length: number): string {
  const chars: string[] = [];
  for (let i = 0; i < length; i += 2) {
    const charCode = dataView.getUint16(offset + i, false);
    if (charCode !== 0) {
      chars.push(String.fromCharCode(charCode));
    }
  }
  return chars.join('');
}

function parseMacintoshString(dataView: DataView, offset: number, length: number): string {
  const chars: string[] = [];
  for (let i = 0; i < length; i++) {
    const charCode = dataView.getUint8(offset + i);
    chars.push(String.fromCharCode(charCode));
  }
  return chars.join('');
}

const NO_STYLE_LANGUAGE_IDS = new Set([0x0404, 0x0804, 0x0c04, 0x1004, 19, 33]);

function getLanguagePriority(platformID: number, languageID: number, userLanguage: string): number {
  let priority = 0;

  // Base priority by platform (Unicode/Microsoft preferred)
  if (platformID === 0)
    priority += 100; // Unicode
  else if (platformID === 3)
    priority += 90; // Microsoft
  else if (platformID === 1) priority += 50; // Macintosh

  // Language-specific priorities
  const userLang = userLanguage.toLowerCase();

  if (platformID === 0 || platformID === 3) {
    if (userLang.startsWith('zh')) {
      if (languageID === 0x0804)
        priority += 50; // Simplified Chinese
      else if (languageID === 0x0404)
        priority += 45; // Traditional Chinese
      else if (languageID === 0x0c04)
        priority += 40; // Traditional Chinese
      else if (languageID === 0x1004) priority += 35; // Simplified Chinese
    } else if (userLang.startsWith('ja')) {
      if (languageID === 0x0411) priority += 50; // Japanese
    } else if (userLang.startsWith('ko')) {
      if (languageID === 0x0412) priority += 50; // Korean
    } else if (userLang.startsWith('en')) {
      if (languageID === 0x0409)
        priority += 50; // English (US)
      else if (languageID === 0x0809) priority += 45; // English (UK)
    }

    // Fallback: English
    if (languageID === 0x0409) priority += 10; // English fallback
  } else if (platformID === 1) {
    // Macintosh platform language codes
    if (userLang.startsWith('zh')) {
      if (languageID === 33)
        priority += 50; // Chinese (Simplified)
      else if (languageID === 19) priority += 45; // Chinese (Traditional)
    } else if (userLang.startsWith('ja')) {
      if (languageID === 11) priority += 50; // Japanese
    } else if (userLang.startsWith('ko')) {
      if (languageID === 23) priority += 50; // Korean
    } else if (userLang.startsWith('en')) {
      if (languageID === 0) priority += 50; // English
    }

    // Fallback: English
    if (languageID === 0) priority += 10; // English fallback
  }

  return priority;
}

function parseOS2Weight(dataView: DataView, os2TableOffset: number): number {
  // OS/2 table usWeightClass is at offset 4
  return dataView.getUint16(os2TableOffset + 4, false);
}

function parseOS2Selection(dataView: DataView, os2TableOffset: number): number {
  // OS/2 table fsSelection is at offset 62
  return dataView.getUint16(os2TableOffset + 62, false);
}

interface VariableFontAxis {
  tag: string;
  minValue: number;
  defaultValue: number;
  maxValue: number;
  name?: string;
}

function parseVariableFontAxes(dataView: DataView, fvarTableOffset: number): VariableFontAxis[] {
  try {
    // fvar table structure:
    // version (4 bytes) + axisCount (2 bytes) + axisSize (2 bytes) + instanceCount (2 bytes) + instanceSize (2 bytes)
    const axisCount = dataView.getUint16(fvarTableOffset + 4, false);
    const axisSize = dataView.getUint16(fvarTableOffset + 6, false);

    const axes: VariableFontAxis[] = [];

    // Each axis record starts at offset 16 from table start
    let axisOffset = fvarTableOffset + 16;

    for (let i = 0; i < axisCount; i++) {
      // Axis record structure:
      // axisTag (4 bytes) + minValue (4 bytes) + defaultValue (4 bytes) + maxValue (4 bytes) + flags (2 bytes) + axisNameID (2 bytes)

      const tag = String.fromCharCode(
        dataView.getUint8(axisOffset),
        dataView.getUint8(axisOffset + 1),
        dataView.getUint8(axisOffset + 2),
        dataView.getUint8(axisOffset + 3),
      );

      // Fixed-point values (16.16 format)
      const minValue = dataView.getInt32(axisOffset + 4, false) / 65536;
      const defaultValue = dataView.getInt32(axisOffset + 8, false) / 65536;
      const maxValue = dataView.getInt32(axisOffset + 12, false) / 65536;

      axes.push({
        tag,
        minValue,
        defaultValue,
        maxValue,
      });

      axisOffset += axisSize;
    }

    return axes;
  } catch (error) {
    console.warn('Failed to parse fvar table:', error);
    return [];
  }
}

function weightClassToCSSWeight(weightClass: number): number {
  // Map OpenType weight class to CSS weight
  if (weightClass >= 1 && weightClass <= 100) return 100;
  if (weightClass >= 101 && weightClass <= 200) return 200;
  if (weightClass >= 201 && weightClass <= 300) return 300;
  if (weightClass >= 301 && weightClass <= 400) return 400;
  if (weightClass >= 401 && weightClass <= 500) return 500;
  if (weightClass >= 501 && weightClass <= 600) return 600;
  if (weightClass >= 601 && weightClass <= 700) return 700;
  if (weightClass >= 701 && weightClass <= 800) return 800;
  if (weightClass >= 801 && weightClass <= 900) return 900;
  return 400; // Default to normal weight
}

function inferWeightFromStyleName(styleName: string): number {
  const lowerStyle = styleName.toLowerCase();

  // Check for specific weight keywords
  if (lowerStyle.includes('thin') || lowerStyle.includes('hairline')) return 100;
  if (lowerStyle.includes('extralight') || lowerStyle.includes('ultralight')) return 200;
  if (
    lowerStyle.includes('light') &&
    !lowerStyle.includes('extralight') &&
    !lowerStyle.includes('ultralight')
  )
    return 300;
  if (lowerStyle.includes('medium')) return 500;
  if (lowerStyle.includes('semibold') || lowerStyle.includes('demibold')) return 600;
  if (lowerStyle.includes('extrabold') || lowerStyle.includes('ultrabold')) return 800;
  if (lowerStyle.includes('black') || lowerStyle.includes('heavy')) return 900;
  if (
    lowerStyle.includes('bold') &&
    !lowerStyle.includes('semibold') &&
    !lowerStyle.includes('extrabold') &&
    !lowerStyle.includes('ultrabold')
  )
    return 700;

  return 400; // Default to normal weight
}

function inferStyleFromName(
  styleName: string,
  fsSelection: number,
): 'normal' | 'italic' | 'oblique' {
  const lowerStyle = styleName.toLowerCase();

  // Check fsSelection flags first (bit 0 = italic, bit 9 = oblique)
  if (fsSelection & 0x200) return 'oblique'; // Bit 9
  if (fsSelection & 0x1) return 'italic'; // Bit 0

  // Fallback to style name analysis
  if (lowerStyle.includes('oblique')) return 'oblique';
  if (lowerStyle.includes('italic') || lowerStyle.includes('slant')) return 'italic';

  return 'normal';
}

type FontNameType = {
  name: string;
  platformID: number;
  languageID: number;
  priority: number;
};

const SFNT_SIG_TRUETYPE = 0x00010000;
const SFNT_SIG_APPLE = 0x74727565; // 'true'
const SFNT_SIG_CFF = 0x4f54544f; // 'OTTO'
const TTC_SIGNATURE = 0x74746366; // 'ttcf'
const MZ_SIGNATURE = 0x5a4d; // 'MZ' (little-endian)
const NE_SIGNATURE = 0x454e; // 'NE' (little-endian)
const PE_SIGNATURE = 0x00004550; // 'PE\0\0' (little-endian)
const RT_FONT_NE = 0x8008;
const RT_FONT_PE = 8;

const CP1252_HIGH: Record<number, number> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
};

const isSfntSignature = (sig: number): boolean =>
  sig === SFNT_SIG_TRUETYPE || sig === SFNT_SIG_APPLE || sig === SFNT_SIG_CFF;

const readAsciiCString = (dataView: DataView, offset: number, maxEnd: number): string => {
  const chars: string[] = [];
  for (let i = offset; i < maxEnd; i++) {
    const ch = dataView.getUint8(i);
    if (ch === 0) break;
    if (ch >= 0x20 && ch <= 0x7e) chars.push(String.fromCharCode(ch));
  }
  return chars.join('').trim();
};

interface ParsedFntResource {
  offset: number;
  length: number;
  version: number;
  isRaster: boolean;
  ascent: number;
  italic: boolean;
  weight: number;
  pixWidth: number;
  pixHeight: number;
  firstChar: number;
  lastChar: number;
  defaultChar: number;
  faceName: string;
}

const extractFonResources = (dataView: DataView): Array<{ offset: number; length: number }> => {
  const byteLength = dataView.byteLength;
  if (byteLength < 0x40 || dataView.getUint16(0, true) !== MZ_SIGNATURE) return [];
  const lfanew = dataView.getUint32(0x3c, true);
  if (lfanew === 0 || lfanew + 4 > byteLength) return [];

  const resources: Array<{ offset: number; length: number }> = [];

  // 16-bit NE executable (.fon classic format)
  if (dataView.getUint16(lfanew, true) === NE_SIGNATURE && lfanew + 0x26 <= byteLength) {
    const resTableRel = dataView.getUint16(lfanew + 0x24, true);
    const resTableOff = lfanew + resTableRel;
    if (resTableRel === 0 || resTableOff + 4 > byteLength) return [];
    const alignShift = dataView.getUint16(resTableOff, true);
    let pos = resTableOff + 2;
    while (pos + 2 <= byteLength) {
      const typeId = dataView.getUint16(pos, true);
      if (typeId === 0) break;
      if (pos + 8 > byteLength) break;
      const count = dataView.getUint16(pos + 2, true);
      pos += 8;
      for (let i = 0; i < count && pos + 12 <= byteLength; i++) {
        const resOff = dataView.getUint16(pos, true) << alignShift;
        const resLen = dataView.getUint16(pos + 2, true) << alignShift;
        if (typeId === RT_FONT_NE && resLen > 0 && resOff + resLen <= byteLength) {
          resources.push({ offset: resOff, length: resLen });
        }
        pos += 12;
      }
    }
    return resources;
  }

  // 32-bit PE executable (.fon PE format)
  if (dataView.getUint32(lfanew, true) === PE_SIGNATURE && lfanew + 24 <= byteLength) {
    const numSections = dataView.getUint16(lfanew + 6, true);
    const optHeaderSize = dataView.getUint16(lfanew + 20, true);
    const sectionStart = lfanew + 24 + optHeaderSize;

    const sections: Array<{
      name: string;
      virtualAddress: number;
      virtualSize: number;
      rawOffset: number;
      rawSize: number;
    }> = [];
    for (let i = 0; i < numSections; i++) {
      const sOff = sectionStart + i * 40;
      if (sOff + 40 > byteLength) break;
      const name = readAsciiCString(dataView, sOff, sOff + 8);
      sections.push({
        name,
        virtualSize: dataView.getUint32(sOff + 8, true),
        virtualAddress: dataView.getUint32(sOff + 12, true),
        rawSize: dataView.getUint32(sOff + 16, true),
        rawOffset: dataView.getUint32(sOff + 20, true),
      });
    }

    const rsrcSection = sections.find((s) => s.name === '.rsrc');
    if (!rsrcSection) return [];

    const rvaToFileOffset = (rva: number): number => {
      for (const s of sections) {
        const size = Math.max(s.virtualSize, s.rawSize);
        if (rva >= s.virtualAddress && rva < s.virtualAddress + size) {
          return s.rawOffset + (rva - s.virtualAddress);
        }
      }
      return -1;
    };

    const rsrcBase = rsrcSection.rawOffset;
    const readDirEntries = (dirOffset: number) => {
      if (dirOffset < 0 || dirOffset + 16 > byteLength) return [];
      const named = dataView.getUint16(dirOffset + 12, true);
      const idEntries = dataView.getUint16(dirOffset + 14, true);
      const total = named + idEntries;
      const entries: Array<{ id: number; dataOrSubdir: number }> = [];
      for (let i = 0; i < total; i++) {
        const eOff = dirOffset + 16 + i * 8;
        if (eOff + 8 > byteLength) break;
        entries.push({
          id: dataView.getUint32(eOff, true),
          dataOrSubdir: dataView.getUint32(eOff + 4, true),
        });
      }
      return entries;
    };

    for (const typeEntry of readDirEntries(rsrcBase)) {
      if (typeEntry.id !== RT_FONT_PE || (typeEntry.dataOrSubdir & 0x80000000) === 0) continue;
      const nameDirOff = rsrcBase + (typeEntry.dataOrSubdir & 0x7fffffff);
      for (const nameEntry of readDirEntries(nameDirOff)) {
        if ((nameEntry.dataOrSubdir & 0x80000000) === 0) continue;
        const langDirOff = rsrcBase + (nameEntry.dataOrSubdir & 0x7fffffff);
        for (const langEntry of readDirEntries(langDirOff)) {
          if ((langEntry.dataOrSubdir & 0x80000000) !== 0) continue;
          const dataEntryOff = rsrcBase + langEntry.dataOrSubdir;
          if (dataEntryOff + 16 > byteLength) continue;
          const dataRva = dataView.getUint32(dataEntryOff, true);
          const dataSize = dataView.getUint32(dataEntryOff + 4, true);
          const fileOff = rvaToFileOffset(dataRva);
          if (fileOff >= 0 && dataSize > 0 && fileOff + dataSize <= byteLength) {
            resources.push({ offset: fileOff, length: dataSize });
          }
        }
      }
    }
  }

  return resources;
};

const parseFntResource = (
  dataView: DataView,
  offset: number,
  length: number,
): ParsedFntResource | null => {
  if (length < 118 || offset + length > dataView.byteLength) return null;
  const version = dataView.getUint16(offset, true);
  if (version !== 0x0200 && version !== 0x0300) return null;
  const dfType = dataView.getUint16(offset + 66, true);
  const ascent = dataView.getUint16(offset + 74, true);
  const italic = dataView.getUint8(offset + 80) !== 0;
  const rawWeight = dataView.getUint16(offset + 83, true);
  const weight = rawWeight > 0 ? weightClassToCSSWeight(rawWeight) : 400;
  const pixWidth = dataView.getUint16(offset + 86, true);
  const pixHeight = dataView.getUint16(offset + 88, true);
  const firstChar = dataView.getUint8(offset + 95);
  const lastChar = dataView.getUint8(offset + 96);
  const defaultChar = dataView.getUint8(offset + 97);
  const dfFace = dataView.getUint32(offset + 105, true);
  const faceName =
    dfFace > 0 && dfFace < length ? readAsciiCString(dataView, offset + dfFace, offset + length) : '';

  if (pixHeight === 0 || lastChar < firstChar) return null;

  return {
    offset,
    length,
    version,
    isRaster: (dfType & 1) === 0,
    ascent: ascent > 0 ? ascent : pixHeight,
    italic,
    weight,
    pixWidth,
    pixHeight,
    firstChar,
    lastChar,
    defaultChar,
    faceName,
  };
};

const pickBestFntResource = (dataView: DataView): ParsedFntResource | null => {
  const resources = extractFonResources(dataView);
  const parsed = resources
    .map((r) => parseFntResource(dataView, r.offset, r.length))
    .filter((r): r is ParsedFntResource => r !== null);
  if (parsed.length === 0) return null;
  // Prefer raster fonts with the highest pixel height for sharpest glyph outlines.
  parsed.sort((a, b) => {
    if (a.isRaster !== b.isRaster) return a.isRaster ? -1 : 1;
    return b.pixHeight - a.pixHeight;
  });
  return parsed[0]!;
};

const computeSfntChecksum = (bytes: Uint8Array): number => {
  let sum = 0;
  const len = bytes.length;
  for (let i = 0; i < len; i += 4) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const b3 = bytes[i + 3] ?? 0;
    sum = (sum + (((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0)) >>> 0;
  }
  return sum;
};

const assembleSfnt = (tables: Array<{ tag: string; data: Uint8Array }>): ArrayBuffer => {
  const sorted = [...tables].sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  const numTables = sorted.length;
  let entrySelector = 0;
  let searchRange = 16;
  while (searchRange * 2 <= numTables * 16) {
    searchRange *= 2;
    entrySelector++;
  }
  const rangeShift = numTables * 16 - searchRange;

  const headerSize = 12 + numTables * 16;
  let totalSize = headerSize;
  const offsets: number[] = [];
  for (const t of sorted) {
    offsets.push(totalSize);
    totalSize += (t.data.length + 3) & ~3;
  }

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  view.setUint32(0, SFNT_SIG_TRUETYPE, false);
  view.setUint16(4, numTables, false);
  view.setUint16(6, searchRange, false);
  view.setUint16(8, entrySelector, false);
  view.setUint16(10, rangeShift, false);

  let headOffset = -1;
  for (let i = 0; i < numTables; i++) {
    const t = sorted[i]!;
    const recOff = 12 + i * 16;
    for (let c = 0; c < 4; c++) out[recOff + c] = t.tag.charCodeAt(c);
    view.setUint32(recOff + 4, computeSfntChecksum(t.data), false);
    view.setUint32(recOff + 8, offsets[i]!, false);
    view.setUint32(recOff + 12, t.data.length, false);
    out.set(t.data, offsets[i]!);
    if (t.tag === 'head') headOffset = offsets[i]!;
  }

  if (headOffset >= 0 && headOffset + 12 <= totalSize) {
    view.setUint32(headOffset + 8, 0, false);
    const totalSum = computeSfntChecksum(out);
    view.setUint32(headOffset + 8, (0xb1b0afba - totalSum) >>> 0, false);
  }

  return out.buffer;
};

/**
 * Extract a single standalone `.ttf` / `.otf` SFNT binary from a `.ttc`
 * (TrueType Collection) container so browsers / WebViews (whose OTS sanitizer
 * rejects `ttcf` collections in `@font-face`) can render it.
 */
export const extractTtcFace = (
  ttcData: ArrayBuffer,
  faceIndex = 0,
): { buffer: ArrayBuffer; format: 'ttf' | 'otf' } | null => {
  if (ttcData.byteLength < 16) return null;
  const view = new DataView(ttcData);
  if (view.getUint32(0, false) !== TTC_SIGNATURE) return null;
  const numFonts = view.getUint32(8, false);
  if (faceIndex < 0 || faceIndex >= numFonts) return null;
  if (12 + (faceIndex + 1) * 4 > ttcData.byteLength) return null;

  const faceOffset = view.getUint32(12 + faceIndex * 4, false);
  if (faceOffset + 12 > ttcData.byteLength) return null;
  const sfntVersion = view.getUint32(faceOffset, false);
  if (!isSfntSignature(sfntVersion)) return null;

  const numTables = view.getUint16(faceOffset + 4, false);
  if (faceOffset + 12 + numTables * 16 > ttcData.byteLength) return null;

  const src = new Uint8Array(ttcData);
  const records: Array<{ tag: Uint8Array; checkSum: number; offset: number; length: number }> = [];
  let totalSize = 12 + numTables * 16;

  for (let i = 0; i < numTables; i++) {
    const recOff = faceOffset + 12 + i * 16;
    const offset = view.getUint32(recOff + 8, false);
    const length = view.getUint32(recOff + 12, false);
    if (offset + length > ttcData.byteLength) return null;
    records.push({
      tag: src.subarray(recOff, recOff + 4),
      checkSum: view.getUint32(recOff + 4, false),
      offset,
      length,
    });
    totalSize += (length + 3) & ~3;
  }

  const out = new Uint8Array(totalSize);
  const outView = new DataView(out.buffer);
  out.set(src.subarray(faceOffset, faceOffset + 12), 0);

  let writeOffset = 12 + numTables * 16;
  let headOffset = -1;
  for (let i = 0; i < numTables; i++) {
    const rec = records[i]!;
    const outRecOff = 12 + i * 16;
    out.set(rec.tag, outRecOff);
    outView.setUint32(outRecOff + 4, rec.checkSum, false);
    outView.setUint32(outRecOff + 8, writeOffset, false);
    outView.setUint32(outRecOff + 12, rec.length, false);
    out.set(src.subarray(rec.offset, rec.offset + rec.length), writeOffset);

    if (
      rec.tag[0] === 0x68 &&
      rec.tag[1] === 0x65 &&
      rec.tag[2] === 0x61 &&
      rec.tag[3] === 0x64
    ) {
      headOffset = writeOffset;
    }
    writeOffset += (rec.length + 3) & ~3;
  }

  if (headOffset >= 0 && headOffset + 12 <= totalSize) {
    outView.setUint32(headOffset + 8, 0, false);
    const totalSum = computeSfntChecksum(out);
    outView.setUint32(headOffset + 8, (0xb1b0afba - totalSum) >>> 0, false);
  }

  return {
    buffer: out.buffer,
    format: sfntVersion === SFNT_SIG_CFF ? 'otf' : 'ttf',
  };
};

/**
 * Convert a Windows `.fon` (NE/PE `RT_FONT` FNT v2.0/v3.0 raster font) into a
 * standalone TrueType `.ttf` by vectorizing bitmap pixel runs into `glyf`
 * contours, enabling rendering in Chromium / WebView2 / Android WebView.
 */
export const convertFonToTtf = (fonData: ArrayBuffer, fallbackName = 'BitmapFont'): ArrayBuffer | null => {
  const dataView = new DataView(fonData);
  const fnt = pickBestFntResource(dataView);
  if (!fnt || !fnt.isRaster) return null;

  const unitsPerEm = 1024;
  const pixelSize = Math.max(1, Math.round(unitsPerEm / fnt.pixHeight));
  const ascent = fnt.ascent * pixelSize;
  const descent = -Math.max(0, fnt.pixHeight - fnt.ascent) * pixelSize;
  const charTableStart = fnt.offset + (fnt.version === 0x0300 ? 148 : 118);
  const charEntrySize = fnt.version === 0x0300 ? 6 : 4;
  const charCount = fnt.lastChar - fnt.firstChar + 1;

  interface BuiltGlyph {
    advanceWidth: number;
    lsb: number;
    bytes: Uint8Array;
    xMin: number;
    yMin: number;
    xMax: number;
    yMax: number;
    numPoints: number;
    numContours: number;
  }

  const buildRectanglesGlyph = (
    rects: Array<[number, number, number, number]>,
    advanceWidth: number,
  ): BuiltGlyph => {
    if (rects.length === 0) {
      return {
        advanceWidth,
        lsb: 0,
        bytes: new Uint8Array(0),
        xMin: 0,
        yMin: 0,
        xMax: 0,
        yMax: 0,
        numPoints: 0,
        numContours: 0,
      };
    }

    let xMin = Infinity;
    let yMin = Infinity;
    let xMax = -Infinity;
    let yMax = -Infinity;
    const xs: number[] = [];
    const ys: number[] = [];
    const endPts: number[] = [];

    for (const [x1, yBottom, x2, yTop] of rects) {
      xMin = Math.min(xMin, x1);
      xMax = Math.max(xMax, x2);
      yMin = Math.min(yMin, yBottom);
      yMax = Math.max(yMax, yTop);
      // Clockwise contour in TrueType (outer boundary)
      xs.push(x1, x1, x2, x2);
      ys.push(yBottom, yTop, yTop, yBottom);
      endPts.push(xs.length - 1);
    }

    const numContours = endPts.length;
    const numPoints = xs.length;
    // Header (10) + endPts (numContours * 2) + instructionLength (2) + flags (numPoints) + xCoords (numPoints * 2) + yCoords (numPoints * 2)
    const rawLen = 10 + numContours * 2 + 2 + numPoints + numPoints * 2 + numPoints * 2;
    const paddedLen = (rawLen + 3) & ~3;
    const buf = new Uint8Array(paddedLen);
    const v = new DataView(buf.buffer);
    let pos = 0;

    v.setInt16(pos, numContours, false);
    pos += 2;
    v.setInt16(pos, xMin, false);
    pos += 2;
    v.setInt16(pos, yMin, false);
    pos += 2;
    v.setInt16(pos, xMax, false);
    pos += 2;
    v.setInt16(pos, yMax, false);
    pos += 2;

    for (const ep of endPts) {
      v.setUint16(pos, ep, false);
      pos += 2;
    }
    v.setUint16(pos, 0, false); // instructionLength = 0
    pos += 2;

    for (let i = 0; i < numPoints; i++) {
      buf[pos++] = 0x01; // ON_CURVE, 16-bit signed dx & dy
    }

    let prevX = 0;
    for (let i = 0; i < numPoints; i++) {
      const dx = xs[i]! - prevX;
      v.setInt16(pos, dx, false);
      pos += 2;
      prevX = xs[i]!;
    }

    let prevY = 0;
    for (let i = 0; i < numPoints; i++) {
      const dy = ys[i]! - prevY;
      v.setInt16(pos, dy, false);
      pos += 2;
      prevY = ys[i]!;
    }

    return {
      advanceWidth,
      lsb: xMin,
      bytes: buf,
      xMin,
      yMin,
      xMax,
      yMax,
      numPoints,
      numContours,
    };
  };

  // Glyph 0: .notdef
  const defaultAdvance = Math.max(pixelSize * 4, (fnt.pixWidth || Math.round(fnt.pixHeight / 2)) * pixelSize);
  const glyphs: BuiltGlyph[] = [
    buildRectanglesGlyph(
      [
        [pixelSize, 0, defaultAdvance - pixelSize, ascent],
      ],
      defaultAdvance,
    ),
  ];

  const unicodeToGlyph = new Map<number, number>();
  let globalXMin = 0;
  let globalYMin = descent;
  let globalXMax = defaultAdvance;
  let globalYMax = ascent;
  let maxPoints = glyphs[0]!.numPoints;
  let maxContours = glyphs[0]!.numContours;
  let maxAdvanceWidth = defaultAdvance;

  for (let i = 0; i < charCount; i++) {
    const entryOff = charTableStart + i * charEntrySize;
    if (entryOff + charEntrySize > fnt.offset + fnt.length) break;
    const charWidth = dataView.getUint16(entryOff, true);
    const bmpRelOff =
      fnt.version === 0x0300
        ? dataView.getUint32(entryOff + 2, true)
        : dataView.getUint16(entryOff + 2, true);
    if (charWidth === 0) continue;

    const charCode = fnt.firstChar + i;
    const unicode = CP1252_HIGH[charCode] ?? charCode;
    const rects: Array<[number, number, number, number]> = [];
    const strips = Math.ceil(charWidth / 8);

    if (bmpRelOff > 0 && bmpRelOff < fnt.length) {
      for (let y = 0; y < fnt.pixHeight; y++) {
        let runStart = -1;
        for (let x = 0; x <= charWidth; x++) {
          let on = false;
          if (x < charWidth) {
            const strip = x >> 3;
            const byteOff = fnt.offset + bmpRelOff + strip * fnt.pixHeight + y;
            if (strip < strips && byteOff < fnt.offset + fnt.length) {
              const byte = dataView.getUint8(byteOff);
              on = (byte & (0x80 >> (x & 7))) !== 0;
            }
          }
          if (on && runStart === -1) {
            runStart = x;
          } else if (!on && runStart !== -1) {
            const yTop = (fnt.ascent - y) * pixelSize;
            const yBottom = (fnt.ascent - y - 1) * pixelSize;
            rects.push([runStart * pixelSize, yBottom, x * pixelSize, yTop]);
            runStart = -1;
          }
        }
      }
    }

    const advanceWidth = charWidth * pixelSize;
    const built = buildRectanglesGlyph(rects, advanceWidth);
    const glyphId = glyphs.length;
    glyphs.push(built);
    unicodeToGlyph.set(unicode, glyphId);

    if (built.bytes.length > 0) {
      globalXMin = Math.min(globalXMin, built.xMin);
      globalYMin = Math.min(globalYMin, built.yMin);
      globalXMax = Math.max(globalXMax, built.xMax);
      globalYMax = Math.max(globalYMax, built.yMax);
      maxPoints = Math.max(maxPoints, built.numPoints);
      maxContours = Math.max(maxContours, built.numContours);
    }
    maxAdvanceWidth = Math.max(maxAdvanceWidth, advanceWidth);
  }

  if (glyphs.length <= 1) return null;

  // Build glyf + long loca tables
  let glyfTotal = 0;
  for (const g of glyphs) glyfTotal += g.bytes.length;
  const glyf = new Uint8Array(Math.max(4, glyfTotal));
  const loca = new Uint8Array((glyphs.length + 1) * 4);
  const locaView = new DataView(loca.buffer);
  let glyfOff = 0;
  for (let i = 0; i < glyphs.length; i++) {
    locaView.setUint32(i * 4, glyfOff, false);
    const g = glyphs[i]!;
    if (g.bytes.length > 0) {
      glyf.set(g.bytes, glyfOff);
      glyfOff += g.bytes.length;
    }
  }
  locaView.setUint32(glyphs.length * 4, glyfOff, false);

  // Build hmtx table
  const hmtx = new Uint8Array(glyphs.length * 4);
  const hmtxView = new DataView(hmtx.buffer);
  for (let i = 0; i < glyphs.length; i++) {
    hmtxView.setUint16(i * 4, glyphs[i]!.advanceWidth, false);
    hmtxView.setInt16(i * 4 + 2, glyphs[i]!.lsb, false);
  }

  // Build head table (54 bytes)
  const head = new Uint8Array(54);
  const headView = new DataView(head.buffer);
  headView.setUint32(0, 0x00010000, false); // version 1.0
  headView.setUint32(4, 0x00010000, false); // fontRevision
  headView.setUint32(12, 0x5f0f3cf5, false); // magicNumber
  headView.setUint16(16, 0x000b, false); // flags
  headView.setUint16(18, unitsPerEm, false);
  headView.setInt16(36, globalXMin, false);
  headView.setInt16(38, globalYMin, false);
  headView.setInt16(40, globalXMax, false);
  headView.setInt16(42, globalYMax, false);
  headView.setUint16(44, (fnt.weight >= 700 ? 1 : 0) | (fnt.italic ? 2 : 0), false); // macStyle
  headView.setUint16(46, 8, false); // lowestRecPPEM
  headView.setInt16(48, 2, false); // fontDirectionHint
  headView.setInt16(50, 1, false); // indexToLocFormat = 1 (long)

  // Build hhea table (36 bytes)
  const hhea = new Uint8Array(36);
  const hheaView = new DataView(hhea.buffer);
  hheaView.setUint32(0, 0x00010000, false);
  hheaView.setInt16(4, ascent, false);
  hheaView.setInt16(6, descent, false);
  hheaView.setInt16(8, 0, false); // lineGap
  hheaView.setUint16(10, maxAdvanceWidth, false);
  hheaView.setInt16(16, globalXMax, false);
  hheaView.setInt16(18, 1, false); // caretSlopeRise
  hheaView.setUint16(34, glyphs.length, false); // numberOfHMetrics

  // Build maxp table (v1.0, 32 bytes)
  const maxp = new Uint8Array(32);
  const maxpView = new DataView(maxp.buffer);
  maxpView.setUint32(0, 0x00010000, false);
  maxpView.setUint16(4, glyphs.length, false);
  maxpView.setUint16(6, maxPoints, false);
  maxpView.setUint16(8, maxContours, false);

  // Build OS/2 table (v3, 96 bytes)
  const os2 = new Uint8Array(96);
  const os2View = new DataView(os2.buffer);
  os2View.setUint16(0, 3, false); // version 3
  os2View.setInt16(2, defaultAdvance, false); // xAvgCharWidth
  os2View.setUint16(4, fnt.weight, false); // usWeightClass
  os2View.setUint16(6, 5, false); // usWidthClass (normal)
  os2View.setInt16(62, (fnt.italic ? 0x01 : 0) | (fnt.weight >= 700 ? 0x20 : 0x40), false); // fsSelection
  const sortedCodes = Array.from(unicodeToGlyph.keys()).sort((a, b) => a - b);
  os2View.setUint16(64, sortedCodes[0] ?? 0x20, false);
  os2View.setUint16(66, Math.min(0xffff, sortedCodes[sortedCodes.length - 1] ?? 0x7e), false);
  os2View.setInt16(68, ascent, false); // sTypoAscender
  os2View.setInt16(70, descent, false); // sTypoDescender
  os2View.setUint16(74, Math.max(0, ascent), false); // usWinAscent
  os2View.setUint16(76, Math.max(0, -descent), false); // usWinDescent
  os2View.setUint32(78, 1, false); // ulCodePageRange1 (Latin 1)
  os2View.setInt16(86, Math.round(ascent * 0.5), false); // sxHeight
  os2View.setInt16(88, Math.round(ascent * 0.7), false); // sCapHeight

  // Build post table (v3.0, 32 bytes)
  const post = new Uint8Array(32);
  const postView = new DataView(post.buffer);
  postView.setUint32(0, 0x00030000, false); // version 3.0 (no glyph names)

  // Build cmap table (Format 4, platform 3 encoding 1)
  const segments: Array<{ start: number; end: number; idDelta: number }> = [];
  for (const code of sortedCodes) {
    if (code > 0xffff) continue;
    const gid = unicodeToGlyph.get(code)!;
    const idDelta = (gid - code) & 0xffff;
    const last = segments[segments.length - 1];
    if (last && last.end + 1 === code && last.idDelta === idDelta) {
      last.end = code;
    } else {
      segments.push({ start: code, end: code, idDelta });
    }
  }
  segments.push({ start: 0xffff, end: 0xffff, idDelta: 1 });
  const segCount = segments.length;
  const segCountX2 = segCount * 2;
  let cmapSearchRange = 2;
  let cmapEntrySelector = 0;
  while (cmapSearchRange * 2 <= segCountX2) {
    cmapSearchRange *= 2;
    cmapEntrySelector++;
  }
  const cmapRangeShift = segCountX2 - cmapSearchRange;
  const subtableLen = 16 + segCount * 8;
  const cmap = new Uint8Array(12 + subtableLen);
  const cmapView = new DataView(cmap.buffer);
  cmapView.setUint16(0, 0, false); // version
  cmapView.setUint16(2, 1, false); // numTables = 1
  cmapView.setUint16(4, 3, false); // platformID = Windows
  cmapView.setUint16(6, 1, false); // encodingID = Unicode BMP
  cmapView.setUint32(8, 12, false); // offset
  let cPos = 12;
  cmapView.setUint16(cPos, 4, false); // format 4
  cmapView.setUint16(cPos + 2, subtableLen, false);
  cmapView.setUint16(cPos + 4, 0, false); // language
  cmapView.setUint16(cPos + 6, segCountX2, false);
  cmapView.setUint16(cPos + 8, cmapSearchRange, false);
  cmapView.setUint16(cPos + 10, cmapEntrySelector, false);
  cmapView.setUint16(cPos + 12, cmapRangeShift, false);
  cPos += 14;
  for (const s of segments) {
    cmapView.setUint16(cPos, s.end, false);
    cPos += 2;
  }
  cmapView.setUint16(cPos, 0, false); // reservedPad
  cPos += 2;
  for (const s of segments) {
    cmapView.setUint16(cPos, s.start, false);
    cPos += 2;
  }
  for (const s of segments) {
    cmapView.setUint16(cPos, s.idDelta, false);
    cPos += 2;
  }
  for (let i = 0; i < segCount; i++) {
    cmapView.setUint16(cPos, 0, false); // idRangeOffset = 0
    cPos += 2;
  }

  // Build name table
  const familyName = fnt.faceName || fallbackName;
  const subfamilyName =
    fnt.weight >= 700 && fnt.italic
      ? 'Bold Italic'
      : fnt.weight >= 700
        ? 'Bold'
        : fnt.italic
          ? 'Italic'
          : 'Regular';
  const fullName = `${familyName} ${subfamilyName}`;
  const psName = fullName.replace(/[^A-Za-z0-9-]/g, '');
  const nameEntries: Array<[number, string]> = [
    [1, familyName],
    [2, subfamilyName],
    [4, fullName],
    [6, psName || 'BitmapFont'],
  ];
  const encodedStrings = nameEntries.map(([, str]) => {
    const buf = new Uint8Array(str.length * 2);
    const v = new DataView(buf.buffer);
    for (let i = 0; i < str.length; i++) v.setUint16(i * 2, str.charCodeAt(i), false);
    return buf;
  });
  const stringStorageOffset = 6 + nameEntries.length * 12;
  const totalStringBytes = encodedStrings.reduce((acc, s) => acc + s.length, 0);
  const nameTable = new Uint8Array(stringStorageOffset + totalStringBytes);
  const nameView = new DataView(nameTable.buffer);
  nameView.setUint16(0, 0, false);
  nameView.setUint16(2, nameEntries.length, false);
  nameView.setUint16(4, stringStorageOffset, false);
  let strOff = 0;
  for (let i = 0; i < nameEntries.length; i++) {
    const recOff = 6 + i * 12;
    const bytes = encodedStrings[i]!;
    nameView.setUint16(recOff, 3, false); // Windows
    nameView.setUint16(recOff + 2, 1, false); // Unicode BMP
    nameView.setUint16(recOff + 4, 0x0409, false); // en-US
    nameView.setUint16(recOff + 6, nameEntries[i]![0], false);
    nameView.setUint16(recOff + 8, bytes.length, false);
    nameView.setUint16(recOff + 10, strOff, false);
    nameTable.set(bytes, stringStorageOffset + strOff);
    strOff += bytes.length;
  }

  return assembleSfnt([
    { tag: 'OS/2', data: os2 },
    { tag: 'cmap', data: cmap },
    { tag: 'glyf', data: glyf },
    { tag: 'head', data: head },
    { tag: 'hhea', data: hhea },
    { tag: 'hmtx', data: hmtx },
    { tag: 'loca', data: loca },
    { tag: 'maxp', data: maxp },
    { tag: 'name', data: nameTable },
    { tag: 'post', data: post },
  ]);
};

/**
 * Prepare a font file buffer for browser `@font-face` rendering:
 * - `.ttc` (`ttcf`) collections are unpacked to a standalone SFNT (`.ttf`/`.otf`) face.
 * - `.fon` (`MZ` NE/PE bitmap fonts) are converted to a standalone `.ttf`.
 * - Standard `.ttf`, `.otf`, `.woff`, `.woff2` buffers pass through unchanged.
 */
export const prepareFontDataForBrowser = (
  fontData: ArrayBuffer,
  filename: string,
): { buffer: ArrayBuffer; formatOverride?: 'ttf' | 'otf' } => {
  if (fontData.byteLength >= 4) {
    const view = new DataView(fontData);
    const sig = view.getUint32(0, false);

    if (sig === TTC_SIGNATURE) {
      const extracted = extractTtcFace(fontData, 0);
      if (extracted) {
        return { buffer: extracted.buffer, formatOverride: extracted.format };
      }
    } else if (view.getUint16(0, true) === MZ_SIGNATURE) {
      const fallbackName = filename.replace(/\.[^/.]+$/, '');
      const converted = convertFonToTtf(fontData, fallbackName);
      if (converted) {
        return { buffer: converted, formatOverride: 'ttf' };
      }
    } else if (isSfntSignature(sig)) {
      return {
        buffer: fontData,
        formatOverride: sig === SFNT_SIG_CFF ? 'otf' : 'ttf',
      };
    }
  }
  return { buffer: fontData };
};

const parseSfntFontInfoAt = (dataView: DataView, sfntOffset: number) => {
  const signature = dataView.getUint32(sfntOffset, false);
  if (!isSfntSignature(signature)) {
    throw new Error('Unsupported font format');
  }
  const numTables = dataView.getUint16(sfntOffset + 4, false);
  let nameTableOffset = 0;
  let os2TableOffset = 0;
  let fvarTableOffset = 0;
  for (let i = 0; i < numTables; i++) {
    const tableOffset = sfntOffset + 12 + i * 16;
    const tag = String.fromCharCode(
      dataView.getUint8(tableOffset),
      dataView.getUint8(tableOffset + 1),
      dataView.getUint8(tableOffset + 2),
      dataView.getUint8(tableOffset + 3),
    );

    if (tag === 'name') {
      nameTableOffset = dataView.getUint32(tableOffset + 8, false);
    } else if (tag === 'OS/2') {
      os2TableOffset = dataView.getUint32(tableOffset + 8, false);
    } else if (tag === 'fvar') {
      fvarTableOffset = dataView.getUint32(tableOffset + 8, false);
    }
  }

  if (nameTableOffset === 0) {
    throw new Error('Name table not found');
  }

  const count = dataView.getUint16(nameTableOffset + 2, false);
  const stringOffset = dataView.getUint16(nameTableOffset + 4, false);

  const userLanguage = getUserLang();
  const fontFamilyNames: Array<FontNameType> = [];
  const fontStyleNames: Array<FontNameType> = [];
  const preferredFamilyNames: Array<FontNameType> = [];
  const preferredStyleNames: Array<FontNameType> = [];
  for (let i = 0; i < count; i++) {
    const recordOffset = nameTableOffset + 6 + i * 12;
    const platformID = dataView.getUint16(recordOffset, false);
    const languageID = dataView.getUint16(recordOffset + 4, false);
    const nameID = dataView.getUint16(recordOffset + 6, false);
    const nameLength = dataView.getUint16(recordOffset + 8, false);
    const nameOffsetInTable = dataView.getUint16(recordOffset + 10, false);

    // nameID 1 = Font Family name, nameID 2 = Font Subfamily name (style)
    // nameID 16 = Typographic Family name, nameID 17 = Typographic Subfamily name
    if (nameID === 1 || nameID === 2 || nameID === 16 || nameID === 17) {
      const stringStart = nameTableOffset + stringOffset + nameOffsetInTable;
      let fontName = '';

      if (platformID === 0 || platformID === 3) {
        // Unicode/Microsoft platform
        fontName = parseUnicodeString(dataView, stringStart, nameLength);
      } else if (platformID === 1) {
        // Macintosh platform
        fontName = parseMacintoshString(dataView, stringStart, nameLength);
      }

      if (fontName && fontName.trim()) {
        const priority = getLanguagePriority(platformID, languageID, userLanguage);
        const nameEntry = {
          name: fontName.trim(),
          platformID,
          languageID,
          priority,
        };

        if (nameID === 1) {
          fontFamilyNames.push(nameEntry);
        } else if (nameID === 2) {
          fontStyleNames.push(nameEntry);
        } else if (nameID === 16) {
          preferredFamilyNames.push(nameEntry);
        } else if (nameID === 17) {
          preferredStyleNames.push(nameEntry);
        }
      }
    }
  }
  if (fontFamilyNames.length === 0) {
    throw new Error('Font family name not found');
  }
  fontFamilyNames.sort((a, b) => b.priority - a.priority);
  fontStyleNames.sort((a, b) => b.priority - a.priority);
  preferredFamilyNames.sort((a, b) => b.priority - a.priority);
  preferredStyleNames.sort((a, b) => b.priority - a.priority);

  // Prefer typographic names if available
  const familyName = (preferredFamilyNames[0] || fontFamilyNames[0])!.name;
  const fontStyleName = preferredStyleNames[0] || fontStyleNames[0];
  const styleName = fontStyleName?.name || '';

  // Parse weight and style information
  let fontWeight = 400;
  let fontStyle: FontStyle = 'normal';
  let fsSelection = 0;

  if (os2TableOffset > 0) {
    try {
      const weightClass = parseOS2Weight(dataView, os2TableOffset);
      fontWeight = weightClassToCSSWeight(weightClass);
      fsSelection = parseOS2Selection(dataView, os2TableOffset);
    } catch {
      console.warn('Failed to parse OS/2 table, falling back to style name analysis');
    }
  }

  let isVariable = false;
  if (fvarTableOffset > 0) {
    const axes = parseVariableFontAxes(dataView, fvarTableOffset);
    if (axes && axes.length > 0) {
      isVariable = true;
    }
  }

  // If OS/2 table weight is default (400) or unavailable, try to infer from style name
  if (fontWeight === 400 && styleName) {
    const inferredWeight = inferWeightFromStyleName(styleName);
    if (inferredWeight !== 400) {
      fontWeight = inferredWeight;
    }
  }

  fontStyle = inferStyleFromName(styleName, fsSelection);

  return {
    name:
      fontStyleName && !NO_STYLE_LANGUAGE_IDS.has(fontStyleName.languageID)
        ? `${familyName} ${styleName}`
        : familyName,
    family: familyName,
    weight: fontWeight,
    style: fontStyle,
    variable: isVariable,
  };
};

export const parseFontInfo = (fontData: ArrayBuffer, filename: string) => {
  const fallbackName = filename.replace(/\.[^/.]+$/, '');
  try {
    const dataView = new DataView(fontData);
    const signature = dataView.getUint32(0, false);

    // TrueType / OpenType Collection (.ttc): parse the first face's offset table
    if (signature === TTC_SIGNATURE) {
      const numFonts = dataView.getUint32(8, false);
      if (numFonts === 0) throw new Error('Empty TTC font collection');
      const firstFaceOffset = dataView.getUint32(12, false);
      return parseSfntFontInfoAt(dataView, firstFaceOffset);
    }

    // Windows .fon (NE/PE RT_FONT FNT v2.0/v3.0)
    if (dataView.getUint16(0, true) === MZ_SIGNATURE) {
      const fnt = pickBestFntResource(dataView);
      if (fnt) {
        const family = fnt.faceName || fallbackName;
        const style: FontStyle = fnt.italic ? 'italic' : 'normal';
        const styleLabel =
          fnt.weight >= 700 && fnt.italic
            ? 'Bold Italic'
            : fnt.weight >= 700
              ? 'Bold'
              : fnt.italic
                ? 'Italic'
                : '';
        return {
          name: styleLabel ? `${family} ${styleLabel}` : family,
          family,
          weight: fnt.weight,
          style,
          variable: false,
        };
      }
    }

    return parseSfntFontInfoAt(dataView, 0);
  } catch (error) {
    console.warn(`Failed to parse font: ${error}`);
    return {
      name: fallbackName,
      family: fallbackName,
      weight: 400,
      style: 'normal' as FontStyle,
      variable: false,
    };
  }
};

export const isFontType = (mimeType: string) => {
  const fontMimeTypes = [
    'font/woff',
    'font/woff2',
    'font/ttf',
    'font/otf',
    'font/collection',
    'application/font-woff',
    'application/font-woff2',
    'application/x-font-woff',
    'application/x-font-woff2',
    'application/x-font-ttf',
    'application/x-font-otf',
    'application/x-font-ttc',
    'application/x-font-fon',
    'application/x-font-dos',
  ];
  return fontMimeTypes.includes(mimeType);
};
