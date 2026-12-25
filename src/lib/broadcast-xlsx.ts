import { inflateRawSync } from "node:zlib";

const MAX_UNCOMPRESSED_FILE_BYTES = 16 * 1024 * 1024;

function xmlText(value: string) {
    return value
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (_match, number: string) => String.fromCodePoint(Number(number)))
        .replace(/&#x([\da-f]+);/gi, (_match, number: string) => String.fromCodePoint(parseInt(number, 16)));
}

function attribute(attrs: string, name: string) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = attrs.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
    return match ? xmlText(match[1] ?? match[2] ?? "") : "";
}

function extractZipEntries(buffer: Buffer) {
    let eocd = -1;
    const lowerBound = Math.max(0, buffer.length - 65_557);
    for (let i = buffer.length - 22; i >= lowerBound; i--) {
        if (buffer.readUInt32LE(i) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) throw new Error("The uploaded file is not a valid .xlsx workbook.");

    const entryCount = buffer.readUInt16LE(eocd + 10);
    let cursor = buffer.readUInt32LE(eocd + 16);
    const files = new Map<string, Buffer>();
    let totalUncompressed = 0;

    for (let i = 0; i < entryCount; i++) {
        if (buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error("The workbook ZIP directory is damaged.");
        const flags = buffer.readUInt16LE(cursor + 8);
        const method = buffer.readUInt16LE(cursor + 10);
        const compressedSize = buffer.readUInt32LE(cursor + 20);
        const uncompressedSize = buffer.readUInt32LE(cursor + 24);
        const fileNameLength = buffer.readUInt16LE(cursor + 28);
        const extraLength = buffer.readUInt16LE(cursor + 30);
        const commentLength = buffer.readUInt16LE(cursor + 32);
        const localOffset = buffer.readUInt32LE(cursor + 42);
        const name = buffer.subarray(cursor + 46, cursor + 46 + fileNameLength).toString("utf8");

        if (flags & 1) throw new Error("Password-protected Excel files are not supported.");
        totalUncompressed += uncompressedSize;
        if (totalUncompressed > MAX_UNCOMPRESSED_FILE_BYTES) throw new Error("The uncompressed workbook is too large.");

        if (name && !name.endsWith("/")) {
            if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("The workbook contains a damaged file entry.");
            const localNameLength = buffer.readUInt16LE(localOffset + 26);
            const localExtraLength = buffer.readUInt16LE(localOffset + 28);
            const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
            const compressed = buffer.subarray(dataOffset, dataOffset + compressedSize);
            let content: Buffer;
            if (method === 0) content = Buffer.from(compressed);
            else if (method === 8) content = inflateRawSync(compressed, { maxOutputLength: MAX_UNCOMPRESSED_FILE_BYTES });
            else throw new Error("This Excel compression method is not supported.");
            files.set(name.replace(/^\//, ""), content);
        }

        cursor += 46 + fileNameLength + extraLength + commentLength;
    }
    return files;
}

function textRuns(xml: string) {
    return [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((match) => xmlText(match[1])).join("");
}

function firstWorksheetPath(files: Map<string, Buffer>) {
    const workbook = files.get("xl/workbook.xml")?.toString("utf8");
    const relations = files.get("xl/_rels/workbook.xml.rels")?.toString("utf8");
    if (!workbook || !relations) return "xl/worksheets/sheet1.xml";

    const sheet = workbook.match(/<sheet\b([^>]*?)(?:\/>|>)/i)?.[1];
    const relationId = sheet ? attribute(sheet, "r:id") : "";
    if (!relationId) return "xl/worksheets/sheet1.xml";
    for (const match of relations.matchAll(/<Relationship\b([^>]*?)(?:\/>|>)/gi)) {
        const attrs = match[1];
        if (attribute(attrs, "Id") !== relationId) continue;
        const target = attribute(attrs, "Target").replace(/\\/g, "/");
        if (target.startsWith("/")) return target.slice(1);
        return target.startsWith("xl/") ? target : `xl/${target}`;
    }
    return "xl/worksheets/sheet1.xml";
}

function columnIndex(reference: string, fallback: number) {
    const letters = reference.match(/^[A-Z]+/i)?.[0];
    if (!letters) return fallback;
    let result = 0;
    for (const letter of letters.toUpperCase()) result = result * 26 + letter.charCodeAt(0) - 64;
    return result - 1;
}

function normalizeCell(value: string, type: string) {
    const text = xmlText(value).trim();
    if (type === "s" || type === "str" || type === "inlineStr") return text;
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) {
        const numeric = Number(text);
        if (Number.isFinite(numeric) && Number.isInteger(numeric)) return numeric.toFixed(0);
    }
    return text;
}

export function readBroadcastRows(buffer: Buffer) {
    const files = extractZipEntries(buffer);
    const sharedXml = files.get("xl/sharedStrings.xml")?.toString("utf8") || "";
    const sharedStrings = [...sharedXml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map((match) => textRuns(match[1]));
    const sheetPath = firstWorksheetPath(files);
    const sheetXml = files.get(sheetPath)?.toString("utf8");
    if (!sheetXml) throw new Error("Could not find the first worksheet in the Excel file.");

    const rows: string[][] = [];
    for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi)) {
        const row: string[] = [];
        for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi)) {
            const attrs = cellMatch[1];
            const body = cellMatch[2] || "";
            const type = attribute(attrs, "t");
            const ref = attribute(attrs, "r");
            const index = columnIndex(ref, row.length);
            let value = "";
            if (type === "inlineStr") value = textRuns(body);
            else {
                const rawValue = body.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/i)?.[1] ?? "";
                if (type === "s") value = sharedStrings[Number(rawValue)] ?? "";
                else value = normalizeCell(rawValue, type);
            }
            row[index] = value;
        }
        rows.push(row.map((value) => value || ""));
    }

    const headerRowIndex = rows.findIndex((row) => row.some((value) => value.trim()));
    if (headerRowIndex < 0) throw new Error("The first worksheet is empty.");
    const headers = rows[headerRowIndex].map((value) => value.trim().toLowerCase());
    const numberColumn = headers.indexOf("number");
    const nameColumn = headers.indexOf("name");
    if (numberColumn < 0) throw new Error("Excel must include a column with the header number. The name column is optional.");

    return rows.slice(headerRowIndex + 1).map((row) => ({
        number: row[numberColumn] ?? "",
        name: nameColumn >= 0 ? row[nameColumn] ?? "" : "",
    }));
}
