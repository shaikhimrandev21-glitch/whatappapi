import { prisma } from "@/lib/prisma";

export const BROADCAST_DAILY_LIMIT = 50;
export const BROADCAST_MAX_RECIPIENTS = 10_000;

export interface BroadcastRecipientInput {
    number: string;
    name: string;
}

export function normalizeBroadcastNumber(value: unknown): string | null {
    const raw = String(value ?? "").trim();
    if (!raw || !/^[+\d\s().-]+$/.test(raw)) return null;
    let digits = raw.replace(/\D/g, "");

    if (digits.length === 10 && /^[6-9]/.test(digits)) digits = `91${digits}`;
    if (digits.length !== 12 || !digits.startsWith("91") || !/^[6-9]/.test(digits.slice(2))) {
        return null;
    }
    return digits;
}

export function cleanBroadcastRecipients(rows: Array<{ number: unknown; name?: unknown }>) {
    const recipients: BroadcastRecipientInput[] = [];
    const seen = new Set<string>();
    let duplicateCount = 0;
    let invalidCount = 0;

    for (const row of rows) {
        const number = normalizeBroadcastNumber(row.number);
        if (!number) {
            invalidCount++;
            continue;
        }
        if (seen.has(number)) {
            duplicateCount++;
            continue;
        }
        seen.add(number);
        recipients.push({ number, name: String(row.name ?? "").trim().slice(0, 120) });
    }

    return { recipients, duplicateCount, invalidCount };
}

export function renderBroadcastMessage(template: string, name: string) {
    return template.replace(/\{name\}/gi, name.trim() || "there");
}

export function indiaDayStart(now = new Date()) {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).formatToParts(now);
    const part = (type: string) => parts.find((item) => item.type === type)?.value || "0";
    return new Date(Date.UTC(Number(part("year")), Number(part("month")) - 1, Number(part("day"))) - 330 * 60_000);
}

export async function getDailyBroadcastUsage(sessionId: string) {
    const start = indiaDayStart();
    const [sentRecipients, testSends] = await Promise.all([
        prisma.broadcastRecipient.count({
            where: { status: "sent", sentAt: { gte: start }, campaign: { sessionId } },
        }),
        prisma.broadcastTestSend.count({ where: { sessionId, sentAt: { gte: start } } }),
    ]);
    return sentRecipients + testSends;
}

export function csvCell(value: unknown) {
    const text = value == null ? "" : String(value);
    return `"${text.replace(/"/g, '""')}"`;
}
